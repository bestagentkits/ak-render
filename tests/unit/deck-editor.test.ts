import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDeckEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { run } from '../../src/cli.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { pasteObjects, pasteSlides, removeObject } from '../../src/deck/operations.js';
import type { DeckDocument } from '../../src/deck/types.js';

const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+P+/HgAFhAJ/wlseKgAAAABJRU5ErkJggg==';

function deck(): DeckDocument {
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Editor', lang: 'en' },
    assets: { dot: { type: 'image/png', data: PIXEL } },
    slides: [
      {
        id: 'one',
        layout: 'title-content',
        notes: 'SENTINEL-NOTES',
        objects: [
          { id: 'title', type: 'text', slot: 'title', text: 'Hello', locks: ['content'] },
          { id: 'body', type: 'text', slot: 'body', text: 'Words of the body' },
          { id: 'ghost', type: 'text', text: 'SENTINEL-HIDDEN-OBJECT', hidden: true },
        ],
        groups: [{ id: 'pair', members: ['title', 'body'] }],
      },
      {
        id: 'secret',
        layout: 'title-content',
        hidden: true,
        objects: [
          { id: 'secret-title', type: 'text', slot: 'title', text: 'SENTINEL-HIDDEN-SLIDE' },
        ],
      },
    ],
  };
}

describe('pasting into a deck', () => {
  it('gives pasted objects fresh ids, keeps their locks and brings their files', () => {
    const source = deck();
    const image = { id: 'body', type: 'image' as const, slot: 'body', src: 'asset:other' };
    const result = pasteObjects(source, 'one', [source.slides[0]!.objects![0]!, image], {
      other: { type: 'image/png', data: PIXEL },
    });
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.created).toHaveLength(2);
    expect(new Set(result.created).size).toBe(2);
    expect(result.created).not.toContain('title');
    const objects = result.deck.slides[0]!.objects!;
    expect(objects).toHaveLength(5);
    expect(objects.find((o) => o.id === result.created[0])?.locks).toEqual(['content']);
    expect(Object.keys(result.deck.assets ?? {})).toContain('other');
  });

  it('never replaces a file the deck already holds under the same name', () => {
    const source = deck();
    const different = `${PIXEL.slice(0, -12)}AAAAAElFTkSuQmCC`;
    const result = pasteObjects(
      source,
      'one',
      [{ id: 'x', type: 'image', slot: 'body', src: 'asset:dot' }],
      { dot: { type: 'image/png', data: different } },
    );
    expect(result.ok).toBe(true);
    const assets = result.deck.assets as Record<string, { data: string }>;
    expect(assets.dot!.data).toBe(PIXEL);
    const pasted = result.deck.slides[0]!.objects!.find((o) => o.id === result.created[0]);
    expect(pasted).toMatchObject({ type: 'image' });
    const name = (pasted as { src: string }).src.slice('asset:'.length);
    expect(assets[name]!.data).toBe(different);
  });

  it('pastes a whole slide after another, with fresh ids and its groups', () => {
    const source = deck();
    const result = pasteSlides(source, [source.slides[0]!], 1);
    expect(result.ok).toBe(true);
    const copy = result.deck.slides[1]!;
    expect(copy.id).not.toBe('one');
    expect(copy.notes).toBe('SENTINEL-NOTES');
    expect(copy.groups?.[0]?.members).toEqual(copy.objects!.slice(0, 2).map((o) => o.id));
    expect(result.deck.slides).toHaveLength(3);
  });
});

describe('deleting an object', () => {
  it.each(['content', 'geometry', 'motion'] as const)('is refused under a %s lock', (lock) => {
    const source = deck();
    source.slides[0]!.objects![1]!.locks = [lock];
    const result = removeObject(source, 'body');
    expect(result.ok).toBe(false);
    expect(result.deck.slides[0]!.objects).toHaveLength(3);
  });
});

describe('an editable deck', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-editor-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let bundle: string;
  beforeAll(async () => {
    bundle = await buildDeckEditorCompiler();
  });

  const editable = () =>
    compileDeck(deck(), {
      editable: true,
      editorRuntime: '/*! Tiptap test */void 0',
      editorCompiler: bundle,
    }).html;

  const sourceOf = (html: string): DeckDocument =>
    JSON.parse(/id="ak-edit-source">([\s\S]*?)<\/script>/u.exec(html)![1]!);

  it('carries the whole source for editing, and a static view with nothing private', () => {
    const html = editable();
    expect(sourceOf(html).slides).toHaveLength(2);
    expect(sourceOf(html).slides[0]!.notes).toBe('SENTINEL-NOTES');
    const view = /<main[\s\S]*?<\/main>/u.exec(html)![0];
    expect(view).toContain('Words of the body');
    for (const word of ['SENTINEL-NOTES', 'SENTINEL-HIDDEN-OBJECT', 'SENTINEL-HIDDEN-SLIDE']) {
      expect(view).not.toContain(word);
    }
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain('id="ak-edit-document"');
    expect(html).toContain('id="ak-edit-compiler"');
    expect(
      compileDeck(deck(), {
        editable: true,
        editorRuntime: '/*! Tiptap test */void 0',
        editorCompiler: bundle,
      }).html,
    ).toBe(html);
  });

  it('publishes from the compiler it carries: the same bytes as the command line', () => {
    const scope: { akRenderCompiler?: { compile: (s: unknown, o?: object) => { html: string } } } =
      {};
    new Function('globalThis', bundle)(scope);
    const published = scope.akRenderCompiler!.compile(sourceOf(editable())).html;
    expect(published).toBe(compileDeck(deck()).html);
    for (const word of [
      'SENTINEL-NOTES',
      'SENTINEL-HIDDEN-OBJECT',
      'SENTINEL-HIDDEN-SLIDE',
      'ak-edit-',
      'akRenderCompiler',
      '"locks"',
    ]) {
      expect(published).not.toContain(word);
    }
  });

  const carried = () => {
    const scope: { akRenderCompiler?: { compile: (s: unknown) => { html: string } } } = {};
    new Function('globalThis', bundle)(scope);
    return scope.akRenderCompiler!;
  };
  const build = (input: unknown) =>
    compileDeck(input, {
      editable: true,
      editorRuntime: '/*! Tiptap test */void 0',
      editorCompiler: bundle,
    }).html;
  const mainOf = (html: string) => /<main[\s\S]*?<\/main>/u.exec(html)![0];

  it.each(['keynote-en', 'keynote-vi'])(
    'keeps the editor out of the widgets of %s and publishes what the command line writes',
    (name) => {
      const file = join(import.meta.dirname, `../../fixtures/decks/${name}.yaml`);
      const text = readFileSync(file, 'utf8');
      const plain = compileDeck(text).html;
      const html = build(text);
      expect(mainOf(html)).toBe(mainOf(plain));
      // One history stylesheet: the widgets were not compiled as an editable page.
      const style = /<style nonce="[^"]*">([\s\S]*?)<\/style>/u.exec(html)![1]!;
      expect(style.split('.ak-ed-status[data-state="warning"]{').length).toBe(2);
      expect(carried().compile(sourceOf(html)).html).toBe(plain);
    },
  );

  it('refuses to be built around a model it could not rebuild offline', () => {
    const dir3d = join(import.meta.dirname, '../../fixtures/3d');
    const withModel = deck();
    // On a hidden slide too: the editor draws every slide.
    withModel.slides[1]!.objects!.push({
      id: 'crate',
      type: 'block',
      frame: { x: 80, y: 200, w: 640, h: 400 },
      block: { type: 'model-3d', summary: 'A crate', src: 'models/crate.glb' },
    });
    const modelResolver = createModelResolver(dir3d);
    expect(() =>
      compileDeck(withModel, {
        modelResolver,
        editable: true,
        editorRuntime: '/*! Tiptap test */void 0',
        editorCompiler: bundle,
      }),
    ).toThrow(/editable deck.*models\/crate\.glb|models\/crate\.glb.*editable deck/su);
  });

  it('is written by --editable', async () => {
    const file = join(dir, 'deck.json');
    const out = join(dir, 'edit.html');
    writeFileSync(file, JSON.stringify(deck()));
    let err = '';
    const code = await run([file, '--editable', '--out', out], {
      stdout: () => {},
      stderr: (text) => {
        err += text;
      },
    });
    expect(err).not.toContain('cannot');
    expect(code).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(readFileSync(out, 'utf8')).toContain('id="ak-edit-source"');
  });
});
