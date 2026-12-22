/** A file with no title is called by its file name everywhere, and nothing is made up for it. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';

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
      // Read again by a session that did not write it.
      expect((await run({ action: 'list' })).documents).toMatchObject([{ title: 'notes' }]);
      const again = await run({ action: 'get', documentId, includeSpec: true });
      expect(again).toMatchObject({ ok: true, document: { headRevision: 2 } });
      expect(made('notes.yaml')).toBe(written);
    });
  }
});
