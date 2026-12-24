import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { diffOperations, fileText } from '../../src/document/file-text.js';
import { createFileDocumentStore } from '../../src/index.js';
import type { JsonValue } from '../../src/json.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { asLf, ENDINGS, withEnding } from './line-endings.js';

const SOURCE = `# Quarterly report: keep this comment
version: 1
meta:
  title: "Quarterly report"   # double quoted
  locale: en
blocks:
  # the opening
  - type: hero
    id: top
    title: 'Quarterly report'
  - id: intro
    type: text
    text: Revenue grew.
  # keep the risks last
  - type: text
    id: risks
    text: "Supply is tight."
`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function opened(eol: string) {
  const root = mkdtempSync(join(tmpdir(), 'ak-docs-text-'));
  roots.push(root);
  writeFileSync(join(root, 'report.yaml'), withEnding(SOURCE, eol));
  const store = createFileDocumentStore({ root });
  const [info] = await store.list();
  const loaded = await store.load(info?.id ?? '');
  if (!loaded.ok) throw new Error(loaded.message);
  const read = () => asLf(readFileSync(join(root, 'report.yaml'), 'utf8'), eol);
  return { root, store, loaded, read };
}

type Spec = { meta: { title: string }; blocks: Record<string, JsonValue>[] };

const expectAuthored = (text: string) => {
  for (const kept of [
    '# Quarterly report: keep this comment',
    '# double quoted',
    '# the opening',
    '# keep the risks last',
    "title: 'Quarterly report'",
    '  - id: intro\n    type: text',
  ]) {
    expect(text).toContain(kept);
  }
};

describe.each(ENDINGS)('saving into the file as written, with %s', (_, eol) => {
  it('keeps comments, key order and quoting through a save and a restore', async () => {
    const { store, loaded, read } = await opened(eol);
    const id = loaded.document.id;
    const next = structuredClone(loaded.document.spec) as unknown as Spec;
    (next.blocks[2] as Record<string, JsonValue>).text = 'Supply has eased.';
    next.blocks.splice(2, 0, { type: 'text', id: 'new', text: 'Added.' });
    const saved = await store.save({
      id,
      spec: next,
      baseRevision: loaded.document.revision.id,
      actor: { kind: 'person' },
    });
    expect(saved.ok && saved.preserved).toBe(true);
    if (!saved.ok) return;
    expectAuthored(read());
    expect(read()).toContain('text: "Supply has eased."');
    expect(parse(read())).toEqual(next);

    const restored = await store.save({
      id,
      spec: loaded.document.spec,
      baseRevision: saved.document.revision.id,
      actor: { kind: 'person' },
    });
    expect(restored.ok && restored.preserved).toBe(true);
    expectAuthored(read());
    expect(parse(read())).toEqual(loaded.document.spec);
  });

  it('keeps them through a Studio save', async () => {
    const { root, loaded, read } = await opened(eol);
    const studio = await startDocsStudio({ root });
    try {
      const next = structuredClone(loaded.document.spec) as unknown as Spec;
      next.meta.title = 'Q3 report';
      const session = new URL(studio.url).pathname.split('/')[2] as string;
      const response = await fetch(`${studio.url}api/save`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ak-docs': session },
        body: JSON.stringify({
          id: loaded.document.id,
          opened: 'report.yaml',
          spec: next,
          base: loaded.document.revision.id,
        }),
      });
      expect(await response.json()).toMatchObject({ status: 'saved', preserved: true });
      expectAuthored(read());
      expect(read()).toContain('title: "Q3 report" # double quoted');
    } finally {
      await studio.close();
    }
  });

  it('moves a block with its comment', () => {
    const before = parse(SOURCE) as Spec;
    const next = structuredClone(before);
    next.blocks.reverse();
    const written = fileText('report.yaml', next as unknown as JsonValue, withEnding(SOURCE, eol));
    expect(written.preserved).toBe(true);
    expect(parse(written.text)).toEqual(next);
    expect(asLf(written.text, eol)).toMatch(
      /# keep the risks last\n\s+- type: text\n\s+id: risks/u,
    );
  });

  it('keeps JSON indentation and key order, and reports a layout it cannot keep', () => {
    const json = '{\n    "version": 1,\n    "meta": { "title": "a" },\n    "blocks": []\n}\n';
    const written = fileText('a.json', { blocks: [], meta: { title: 'b' }, version: 1 }, json);
    expect(written.text).toMatch(/^\{\n {4}"version": 1,\n {4}"meta"/u);
    const aliased = 'version: 1\nmeta: &m { title: a }\nblocks: []\ncopy: *m\n';
    const broken = fileText(
      'a.yaml',
      { version: 1, meta: { title: 'b' }, blocks: [], copy: { title: 'a' } },
      aliased,
    );
    expect(broken.preserved).toBe(false);
    expect(parse(broken.text)).toMatchObject({ meta: { title: 'b' }, copy: { title: 'a' } });
  });

  it('produces nothing to do for reordered keys', () => {
    expect(diffOperations({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toEqual([]);
  });
});

describe.each(ENDINGS)('anchors and reported rewrites, with %s', (_, eol) => {
  it('keeps comments when the edit stays clear of aliased values', async () => {
    const source = `# kept
version: 1
meta: { title: a }
datasets:
  one: &rows
    - { x: 1 } # shared
  two: *rows
blocks:
  - { type: text, id: intro, text: old }
`;
    const written = fileText(
      'a.yaml',
      JSON.parse(
        JSON.stringify({
          version: 1,
          meta: { title: 'a' },
          datasets: { one: [{ x: 1 }], two: [{ x: 1 }] },
          blocks: [{ type: 'text', id: 'intro', text: 'new' }],
        }),
      ),
      withEnding(source, eol),
    );
    expect(written.preserved).toBe(true);
    expect(asLf(written.text, eol)).toContain('# shared');
    expect(written.text).toContain('*rows');
  });

  it('says where the earlier text went when it could not', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ak-docs-alias-'));
    roots.push(root);
    const source = withEnding(
      '# why\nversion: 1\nmeta: &m { title: a }\nblocks:\n  - { type: text, id: t, text: x }\ncopy: *m\n',
      eol,
    );
    writeFileSync(join(root, 'a.yaml'), source);
    const store = createFileDocumentStore({ root });
    const id = (await store.list())[0]?.id as string;
    const loaded = await store.load(id);
    if (!loaded.ok) return;
    const next = structuredClone(loaded.document.spec) as unknown as Spec;
    next.meta.title = 'b';
    const saved = await store.save({
      id,
      spec: next,
      baseRevision: loaded.document.revision.id,
      actor: { kind: 'person' },
    });
    expect(saved.ok && saved.preserved).toBe(false);
    const backup = saved.ok ? (saved.backup as string) : '';
    expect(backup).toMatch(/^\.ak-docs\/a\.yaml\/backup\/[0-9a-f]{16}\.yaml$/u);
    expect(readFileSync(join(root, backup), 'utf8')).toBe(source);
  });
});
