import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileDocumentStore } from '../../src/document/file-store.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'ak-docs-odd-'));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}

const person = { kind: 'person' } as const;
const good =
  'version: 1\nmeta:\n  title: Good\nblocks:\n  - type: text\n    id: a\n    text: Body\n';
const listed = async (root: string) =>
  (await createFileDocumentStore({ root }).list()).map((info) => [info.path, info.status]);

describe('files that are unusual', () => {
  it('flags an oversized file and lists the rest', async () => {
    const root = folder({ 'good.yaml': good, 'huge.yaml': good });
    truncateSync(join(root, 'huge.yaml'), 33 * 1024 * 1024);
    const all = await createFileDocumentStore({ root }).list({ query: '' });
    expect(all.map((info) => [info.path, info.status])).toEqual([
      ['good.yaml', 'untracked'],
      ['huge.yaml', 'unreadable'],
    ]);
    expect(all[1]?.reason).toMatch(/too large/u);
    expect(await createFileDocumentStore({ root }).list({ query: 'body' })).toHaveLength(1);
  });

  it('lists a broken spec with a reason and ignores other files', async () => {
    const root = folder({
      'two.yaml': `${good}---\n${good}`,
      'broken.json': '{"version": 1, "blocks": [',
      'other.yaml': 'services:\n  web: {}\n---\nservices: {}\n',
    });
    const all = await createFileDocumentStore({ root }).list();
    expect(all.map((info) => [info.path, info.status])).toEqual([
      ['broken.json', 'unreadable'],
      ['two.yaml', 'unreadable'],
    ]);
    expect(all[1]?.reason).toMatch(/document/iu);
  });

  it('opens a file with a byte order mark and keeps the mark', async () => {
    const json = `\uFEFF${JSON.stringify({ version: 1, meta: { title: 'J' }, blocks: [{ type: 'text', id: 'a', text: 'x' }] }, null, 2)}\n`;
    const root = folder({ 'a.yaml': `\uFEFF${good}`, 'b.json': json });
    expect(await listed(root)).toEqual([
      ['a.yaml', 'untracked'],
      ['b.json', 'untracked'],
    ]);
    const store = createFileDocumentStore({ root });
    for (const info of await store.list()) {
      const loaded = await store.load(info.id);
      if (!loaded.ok) throw new Error(loaded.message);
      const next = structuredClone(loaded.document.spec) as { meta: { title: string } };
      next.meta.title = 'Changed';
      const saved = await store.save({
        id: info.id,
        spec: next,
        baseRevision: loaded.document.revision.id,
        actor: person,
      });
      expect(saved.ok && saved.preserved).toBe(true);
      const text = readFileSync(join(root, info.path), 'utf8');
      expect(text.startsWith('\uFEFF')).toBe(true);
      expect(text.slice(1)).toContain('Changed');
      expect(text.slice(1).includes('\uFEFF')).toBe(false);
    }
  });
});
