/** What an exported copy may replace, and what its history may stand in the way of. */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';

/** What another program does at a chosen moment of the next write. */
const outside = vi.hoisted(() => ({
  beforeLocked: undefined as (() => void) | undefined,
  beforeWrite: undefined as ((path: string) => void) | undefined,
}));
vi.mock('../../src/document/file-store-fs.js', async (load) => {
  const actual = await load<typeof import('../../src/document/file-store-fs.js')>();
  return {
    ...actual,
    withLock: ((path, options, task) =>
      actual.withLock(path, options, () => {
        outside.beforeLocked?.();
        return task();
      })) as typeof actual.withLock,
    atomicWrite: ((path, data, check, label) => {
      outside.beforeWrite?.(path);
      return actual.atomicWrite(path, data, check, label);
    }) as typeof actual.atomicWrite,
  };
});

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-exports-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
  outside.beforeLocked = undefined;
  outside.beforeWrite = undefined;
});

const actor = { kind: 'person' } as const;
const spec = (text: string) => ({
  version: 1,
  meta: { title: 'T' },
  blocks: [{ type: 'text', id: 'body', text }],
});
const workspace = () => createDocumentWorkspace({ root, actor });
const read = (name: string) => readFileSync(join(root, name), 'utf8');
const store = () => createFileDocumentStore({ root });
const list = async () =>
  (await store().list()).map((info) => [info.path, info.status, info.id] as const);

async function report(): Promise<string> {
  const made = await store().create({ path: 'report.yaml', spec: spec('Report.'), actor });
  if (!made.ok) throw new Error(made.message);
  return made.document.id;
}
const exportTo = (documentId: string, out: string, confirm?: boolean) =>
  workspace().run({ action: 'export', documentId, out, ...(confirm ? { confirm } : {}) });

describe('an export while another program writes', () => {
  it('does not replace a file that appeared while it waited', async () => {
    const id = await report();
    // Once the check before the lock is past.
    let armed = false;
    outside.beforeLocked = () => {
      if (armed) writeFileSync(join(root, 'copy.yaml'), 'mine: PRECIOUS\n');
    };
    const writing = store();
    armed = true;
    await expect(writing.writeExport('copy.yaml', spec('Report.'), actor, false)).rejects.toThrow(
      /exists/,
    );
    expect(read('copy.yaml')).toBe('mine: PRECIOUS\n');
    expect(id).toBeTruthy();
  });

  it('says nothing was written when the file changes during the write', async () => {
    const id = await report();
    outside.beforeWrite = (path) => {
      if (basename(path) === 'copy.yaml') writeFileSync(path, 'other: program\n');
    };
    const answer = await exportTo(id, 'copy.yaml');
    expect(answer).toMatchObject({ ok: false });
    expect(JSON.stringify(answer)).toMatch(/nothing was written/);
    expect(read('copy.yaml')).toBe('other: program\n');
  });
});

describe('an exported copy that is gone', () => {
  it('does not keep the original from being followed to a new name', async () => {
    const id = await report();
    expect(await exportTo(id, 'for-bob.yaml')).toMatchObject({ ok: true });
    rmSync(join(root, 'for-bob.yaml'));
    renameSync(join(root, 'report.yaml'), join(root, 'report-q3.yaml'));
    expect(await list()).toContainEqual(['report-q3.yaml', 'clean', id]);
  });

  it('is not taken for a new file that holds the same', async () => {
    const id = await report();
    await exportTo(id, 'for-bob.yaml');
    const text = read('for-bob.yaml');
    rmSync(join(root, 'for-bob.yaml'));
    writeFileSync(join(root, 'later.yaml'), text);
    const found = await list();
    expect(found.find(([path]) => path === 'for-bob.yaml')?.[1]).toBe('missing');
    expect(found.find(([path]) => path === 'later.yaml')?.[1]).toBe('untracked');
  });

  it('can be exported to again, more than once', async () => {
    const id = await report();
    for (let turn = 0; turn < 3; turn += 1) {
      expect(await exportTo(id, 'share.yaml')).toMatchObject({ ok: true });
      expect(read('share.yaml')).toContain('Report.');
      rmSync(join(root, 'share.yaml'));
      await list();
    }
  });

  it('but a deleted document is not written over, and says what to do', async () => {
    const id = await report();
    await store().create({ path: 'real.yaml', spec: spec('Real.'), actor });
    rmSync(join(root, 'real.yaml'));
    const answer = await exportTo(id, 'real.yaml', true);
    expect(answer).toMatchObject({ ok: false });
    expect(JSON.stringify(answer)).toMatch(/history of the deleted file.*docs restore/);
    expect(existsSync(join(root, 'real.yaml'))).toBe(false);
  });
});

describe('a view of single files', () => {
  it('leaves a linked history folder alone', async () => {
    const elsewhere = join(scratch, `elsewhere-${count}`);
    mkdirSync(join(elsewhere, 'sub'), { recursive: true });
    const away = createFileDocumentStore({ root: elsewhere });
    await away.create({ path: 'sub/x.yaml', spec: spec('Away.'), actor });
    const history = join(elsewhere, 'sub/.ak-docs/x.yaml');
    rmSync(join(history, 'index.json'), { force: true });
    const before = readdirSync(history).sort();
    mkdirSync(join(root, 'sub'));
    symlinkSync(join(elsewhere, 'sub/.ak-docs'), join(root, 'sub/.ak-docs'));
    writeFileSync(join(root, 'sub/x.yaml'), 'version: 1\nmeta:\n  title: Here\nblocks: []\n');
    const only = createFileDocumentStore({ root, only: ['sub/x.yaml'] });
    expect((await only.list()).map((info) => [info.status, info.revisions])).toEqual([
      ['untracked', 0],
    ]);
    expect(readdirSync(history).sort()).toEqual(before);
  });
});
