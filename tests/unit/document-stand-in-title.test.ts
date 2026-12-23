/** A file with no title is called by its file name everywhere, and nothing is made up for it. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prepareDocumentSpec } from '../../src/document/document-spec.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { compile, createFileDocumentStore, parseSpec, validate } from '../../src/index.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-title-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(scratch, 'case-'));
  writeFileSync(join(root, 'notes.yaml'), 'blocks:\n  - { type: text, id: a, text: Hi }\n');
});

const run = async (args: Record<string, unknown>) =>
  (await createDocumentWorkspace({ root, actor: { kind: 'person' } }).run(
    args,
  )) as unknown as Record<string, never>;
const made = (name: string) => readFileSync(join(root, name), 'utf8');

describe('a file with no title', () => {
  it('answers to its file name in every reply', async () => {
    const documentId = 'notes.yaml';
    const listed = await run({ action: 'list' });
    expect(listed.documents).toMatchObject([{ title: 'notes' }]);
    for (const args of [{}, { blocks: ['a'] }, { includeSpec: true }]) {
      const got = await run({ action: 'get', documentId, ...args });
      expect(got.document).toMatchObject({ title: 'notes' });
      expect(JSON.stringify(got)).not.toContain('Untitled page');
    }
    const patched = await run({
      action: 'patch',
      documentId,
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/0/text', value: 'Bye' }],
    });
    expect(patched.document).toMatchObject({ title: 'notes' });
    expect(made('notes.yaml')).not.toMatch(/title|meta/);
    expect((await run({ action: 'list', query: 'untitled' })).documents).toEqual([]);
  });

  it('adds no title when the spec it was given is written back', async () => {
    const got = await run({ action: 'get', documentId: 'notes.yaml', includeSpec: true });
    const spec = got.spec as unknown as { blocks: Array<{ text: string }> };
    (spec.blocks[0] as { text: string }).text = 'Bye';
    const updated = await run({
      action: 'patch',
      documentId: 'notes.yaml',
      baseRevision: 1,
      spec,
      confirm: true,
    });
    expect(updated.document).toMatchObject({ title: 'notes' });
    expect(made('notes.yaml')).toContain('Bye');
    expect(made('notes.yaml')).not.toMatch(/title|meta/);
  });

  it('is exported under its file name, as a spec and as a page', async () => {
    const copy = await run({ action: 'export', documentId: 'notes.yaml', out: 'n2.yaml' });
    expect(copy).toMatchObject({ ok: true });
    expect(made('n2.yaml')).not.toContain('Untitled page');
    const page = await run({
      action: 'export',
      documentId: 'notes.yaml',
      out: 'notes.html',
      confirm: true,
    });
    expect(page).toMatchObject({ ok: true });
    expect(made('notes.html')).toContain('<title>notes</title>');
    expect(made('notes.html')).not.toContain('Untitled page');
  });

  for (const route of ['operations', 'replacement'] as const) {
    it(`gains only the meta field set by ${route}`, async () => {
      const documentId = 'notes.yaml';
      const got = await run({ action: 'get', documentId, includeSpec: true });
      const spec = got.spec as unknown as { meta: Record<string, unknown> };
      spec.meta.description = 'About';
      const edit =
        route === 'operations'
          ? { ops: [{ op: 'add', path: '/meta/description', value: 'About' }] }
          : { spec, confirm: true };
      const patched = await run({ action: 'patch', documentId, baseRevision: 1, ...edit });
      expect(patched.document).toMatchObject({ title: 'notes' });
      const written = made('notes.yaml');
      expect(written).toContain('About');
      expect(written).not.toContain('title');
      // It still compiles, as it did before the edit.
      expect(() => compile(parseSpec(written))).not.toThrow();
      // Read again by a session that did not write it.
      expect((await run({ action: 'list' })).documents).toMatchObject([{ title: 'notes' }]);
      const again = await run({ action: 'get', documentId, includeSpec: true });
      expect(again).toMatchObject({ ok: true, document: { headRevision: 2 } });
      expect(made('notes.yaml')).toBe(written);
    });
  }

  it('still compiles after store.save sets a meta field', async () => {
    const store = createFileDocumentStore({ root });
    await run({ action: 'get', documentId: 'notes.yaml' });
    const [found] = await store.list();
    const { id, revision } = found as { id: string; revision: { id: string } };
    const head = await store.load(id);
    const spec = structuredClone((head as { document: { spec: unknown } }).document.spec) as {
      meta: Record<string, unknown>;
    };
    spec.meta.description = 'About';
    const saved = await store.save({
      id,
      spec: spec as never,
      baseRevision: revision.id,
      actor: { kind: 'person' },
    });
    expect(saved).toMatchObject({ ok: true });
    expect(made('notes.yaml')).toContain('About');
    expect(made('notes.yaml')).not.toContain('title');
    expect(() => compile(parseSpec(made('notes.yaml')))).not.toThrow();
  });

  for (const back of ['undo', 'restore'] as const) {
    it(`gets its own text back after ${back} takes the only meta field away`, async () => {
      const documentId = 'notes.yaml';
      const first = made(documentId);
      await run({ action: 'list' });
      await run({
        action: 'patch',
        documentId,
        baseRevision: 1,
        ops: [{ op: 'add', path: '/meta/description', value: 'About' }],
      });
      const returned = await run({
        action: back,
        documentId,
        baseRevision: 2,
        confirm: true,
        ...(back === 'restore' ? { revision: 1 } : {}),
      });
      expect(returned).toMatchObject({ ok: true });
      expect(made(documentId)).not.toContain('meta');
      expect(made(documentId)).toBe(first);
      expect(() => compile(parseSpec(made(documentId)))).not.toThrow();
    });
  }

  it('keeps an empty meta that the author wrote', async () => {
    writeFileSync(
      join(root, 'notes.yaml'),
      'meta: {}\nblocks:\n  - { type: text, id: a, text: Hi }\n',
    );
    const documentId = 'notes.yaml';
    await run({ action: 'list' });
    await run({
      action: 'patch',
      documentId,
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/0/text', value: 'Bye' }],
    });
    expect(made(documentId)).toContain('meta: {}');
    // Accepted: a revision cannot tell `meta: {}` from no meta, so undoing the
    // only field added to it takes the empty object too.
    await run({
      action: 'patch',
      documentId,
      baseRevision: 2,
      ops: [{ op: 'add', path: '/meta/description', value: 'About' }],
    });
    await run({ action: 'undo', documentId, baseRevision: 3, confirm: true });
    expect(made(documentId)).toContain('Bye');
    expect(made(documentId)).not.toContain('meta');
  });
});

describe('a whole spec sent over a file with no title', () => {
  it('has its misspelled title named', async () => {
    const answer = await run({
      action: 'patch',
      documentId: 'notes.yaml',
      baseRevision: 1,
      spec: { version: 1, meta: { titel: 'Q3' }, blocks: [{ type: 'text', id: 'a', text: 'Hi' }] },
      confirm: true,
    });
    expect(answer.ok).toBe(false);
    expect(JSON.stringify(answer)).toContain('closest: title');
    expect(made('notes.yaml')).not.toContain('titel');
  });
});

describe('the migration of a spec without a version', () => {
  const blocks = [{ type: 'text', text: 'Hi' }];

  it('keeps the default title beside a meta field the author set', () => {
    expect(compile({ meta: { description: 'About' }, blocks }).html).toContain(
      '<title>Untitled page</title>',
    );
  });

  it.each(['titel', 'Title'])('still offers to rename %s to title', (key) => {
    const { diagnostics } = validate({ meta: { [key]: 'Q3' }, blocks }, { suggest: true });
    const unknown = diagnostics.find((each) => each.path === `$.meta.${key}`);
    expect(unknown?.message).toContain('closest: title');
    expect(unknown?.fixes?.[0]?.patch.at(-1)).toEqual({
      op: 'move',
      from: `/meta/${key}`,
      path: '/meta/title',
    });
  });

  it('names a misspelled title in a document too', () => {
    const { ok, diagnostics } = prepareDocumentSpec({ meta: { titel: 'Q3' }, blocks });
    expect(ok).toBe(false);
    expect(diagnostics.find((each) => each.path === '$.meta.titel')?.message).toContain(
      'closest: title',
    );
  });

  it('still refuses a versioned spec without a title', () => {
    expect(() => compile({ version: 1, meta: { description: 'About' }, blocks })).toThrow(
      /required/u,
    );
  });
});
