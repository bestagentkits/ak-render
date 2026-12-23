/** A file with no `version` is still a Page Spec: listed, and never rewritten into one. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-unversioned-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
});

const SOURCE = '# KEEP\nblocks:\n  - type: text\n    id: body\n    text: x # why\n';
const workspace = () => createDocumentWorkspace({ root, actor: { kind: 'person' } });
const read = (name: string) => readFileSync(join(root, name), 'utf8');
/** The id the listing gives the one document, which records it. */
async function listed(): Promise<string> {
  const [info] = await createFileDocumentStore({ root }).list({ record: { from: 0, count: 1 } });
  return info?.id as string;
}

describe('a spec with no version or meta', () => {
  it('gains nothing but the edit when it is patched', async () => {
    writeFileSync(join(root, 'placed.yaml'), SOURCE);
    const documentId = await listed();
    const loaded = await createFileDocumentStore({ root }).load(documentId);
    if (!loaded.ok) throw new Error(loaded.message);
    // No language the author did not choose, so Studio uses its own.
    expect(loaded.document.spec).not.toHaveProperty('meta.locale');
    const answer = await workspace().run({
      action: 'patch',
      documentId,
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@body/text', value: 'y' }],
    });
    expect(answer).toMatchObject({ ok: true });
    expect(read('placed.yaml')).toBe(SOURCE.replace('text: x', 'text: y'));
    const [info] = await createFileDocumentStore({ root }).list();
    expect(info?.status).toBe('clean');
  });

  it('writes a title only when the edit sets one', async () => {
    writeFileSync(join(root, 'placed.yaml'), SOURCE);
    const answer = await workspace().run({
      action: 'patch',
      documentId: await listed(),
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/meta/title', value: 'Named' }],
    });
    expect(answer).toMatchObject({ ok: true });
    expect(read('placed.yaml')).toContain('title: Named');
    expect(read('placed.yaml')).not.toMatch(/locale|theme|policy|version/);
  });

  it('is copied as written by create', async () => {
    const answer = await createFileDocumentStore({ root }).create({
      path: 'copy.yaml',
      spec: SOURCE,
      actor: { kind: 'person' },
    });
    expect(answer).toMatchObject({ ok: true });
    expect(read('copy.yaml')).toBe(SOURCE);
  });

  it('is listed with what to add, and other YAML stays out', async () => {
    writeFileSync(join(root, 'bare.yaml'), SOURCE);
    writeFileSync(join(root, 'config.yaml'), 'blocks:\n  - name: not a page\n');
    writeFileSync(join(root, 'ci.yaml'), 'jobs: {}\n');
    for (let visit = 0; visit < 2; visit += 1) {
      const answer = await workspace().run({ action: 'list' });
      expect(answer).toMatchObject({
        documents: [{ path: 'bare.yaml', note: expect.stringMatching(/version: 1.*meta\.title/) }],
      });
      expect((answer as unknown as { documents: unknown[] }).documents).toHaveLength(1);
    }
  });
});
