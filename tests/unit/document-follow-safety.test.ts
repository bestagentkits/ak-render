/** When a missing document's history may move, and what a failed or narrow write leaves. */

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** Runs ahead of the next durable write of this path. */
const fault = vi.hoisted(() => ({ path: '', run: undefined as undefined | (() => void) }));
vi.mock('../../src/document/file-store-fs.js', async (original) => {
  const real = await original<typeof import('../../src/document/file-store-fs.js')>();
  return {
    ...real,
    atomicWrite: (...args: Parameters<typeof real.atomicWrite>) => {
      if (args[0] === fault.path && fault.run !== undefined) {
        const run = fault.run;
        fault.run = undefined;
        run();
      }
      return real.atomicWrite(...args);
    },
  };
});

const { createDocumentWorkspace } = await import('../../src/document/document-workspace.js');
const { createFileDocumentStore } = await import('../../src/document/file-store.js');
const { restoreRevision } = await import('../../src/studio/docs/docs-actions.js');

// The store works on real paths, and macOS puts its temporary folder behind a link.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ak-render-follow-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
  fault.run = undefined;
});

const actor = { kind: 'person' } as const;
const spec = (text: string) => ({
  version: 1,
  meta: { title: 'T' },
  blocks: [{ type: 'text', id: 'body', text }],
});
const file = (name: string) => join(root, name);
const bytes = (name: string) => readFileSync(file(name), 'utf8');
const store = (only?: string[]) =>
  createFileDocumentStore({ root, ...(only === undefined ? {} : { only }) });
const entry = async (path: string, from = store()) =>
  (await from.list()).find((info) => info.path === path);

async function make(name: string, text = 'Words.'): Promise<string> {
  mkdirSync(dirname(file(name)), { recursive: true });
  const made = await store().create({ path: name, spec: spec(text), actor });
  if (!made.ok) throw new Error(made.message);
  return made.document.id;
}
async function edit(id: string, text: string): Promise<void> {
  const loaded = await store().load(id);
  if (!loaded.ok) throw new Error(loaded.message);
  const saved = await store().save({
    id,
    spec: spec(text),
    baseRevision: loaded.document.revision.id,
    actor,
  });
  if (!saved.ok) throw new Error(saved.message);
}
async function missingStill(path: string, id: string): Promise<void> {
  const info = await entry(path);
  expect([info?.id, info?.status]).toEqual([id, 'missing']);
}

describe('a file that holds what a missing document held', () => {
  it('with a history of its own, leaves no later copy to be taken for it', async () => {
    const id = await make('alice.yaml');
    writeFileSync(file('bob.yaml'), bytes('alice.yaml'));
    expect(await store().load('bob.yaml')).toMatchObject({ ok: true });
    rmSync(file('alice.yaml'));
    await missingStill('alice.yaml', id);
    writeFileSync(file('carol.yaml'), bytes('bob.yaml'));
    expect((await entry('carol.yaml'))?.id).not.toBe(id);
    await missingStill('alice.yaml', id);
  });

  it('seen beside it and never recorded, is not what it was renamed to', async () => {
    const id = await make('alice.yaml');
    writeFileSync(file('bob.yaml'), bytes('alice.yaml'));
    const open = store();
    await open.list();
    rmSync(file('alice.yaml'));
    expect((await entry('bob.yaml', open))?.id).not.toBe(id);
    await missingStill('alice.yaml', id);
  });

  it('that was gone before the rename does not stop it', async () => {
    const id = await make('alice.yaml');
    writeFileSync(file('bob.yaml'), bytes('alice.yaml'));
    const open = store();
    await open.list();
    rmSync(file('bob.yaml'));
    await open.list();
    renameSync(file('alice.yaml'), file('bob.yaml'));
    expect((await entry('bob.yaml', open))?.id).toBe(id);
  });

  it('is followed when renamed with nothing else holding it', async () => {
    const id = await make('alice.yaml');
    await make('other.yaml', 'Else.');
    const open = store();
    await open.list();
    renameSync(file('alice.yaml'), file('bob.yaml'));
    expect((await entry('bob.yaml', open))?.id).toBe(id);
  });
});

describe('a write that fails', () => {
  it('leaves an ambiguous document following neither twin', async () => {
    const id = await make('sub/alice.yaml');
    await edit(id, 'Second.');
    const text = bytes('sub/alice.yaml');
    rmSync(file('sub/alice.yaml'));
    writeFileSync(file('sub/bob.yaml'), text);
    writeFileSync(file('sub/carol.yaml'), text);
    await store().list();
    expect(await store().load('sub/carol.yaml')).toMatchObject({ ok: true });
    const revisions = await store().revisions(id, { limit: 10 });
    const loaded = await store().load(id);
    if (!revisions.ok || !loaded.ok) throw new Error('unreadable');
    const first = revisions.revisions.at(-1)?.id as string;
    fault.path = file('sub/alice.yaml');
    fault.run = () => {
      throw new Error('permission denied');
    };
    await expect(
      restoreRevision(store(), id, first, {
        baseRevision: loaded.document.revision.id,
        actor,
        overwriteExternal: true,
      }),
    ).rejects.toThrow('permission denied');
    await missingStill('sub/alice.yaml', id);
    expect((await entry('sub/bob.yaml'))?.id).not.toBe(id);
  });

  it('leaves a gone export copy free for whoever took its name meanwhile', async () => {
    await make('report.yaml');
    const open = store();
    await open.writeExport('copy.yaml', spec('Exported.'), actor, false);
    const id = (await entry('copy.yaml'))?.id;
    rmSync(file('copy.yaml'));
    await store().list();
    fault.path = file('copy.yaml');
    fault.run = () => writeFileSync(file('copy.yaml'), JSON.stringify(spec('Somebody else.')));
    await expect(open.writeExport('copy.yaml', spec('Again.'), actor, false)).rejects.toThrow(
      'changed during the export',
    );
    expect((await entry('copy.yaml'))?.id).not.toBe(id);
  });
});

describe('a session that sees one file', () => {
  it('does not write into an export history another document moved onto', async () => {
    const report = await make('report.yaml');
    expect(
      await createDocumentWorkspace({ root, actor }).run({
        action: 'export',
        documentId: report,
        out: 'final.yaml',
      }),
    ).toMatchObject({ ok: true });
    const copy = (await entry('final.yaml'))?.id;
    await edit(report, 'Second.');
    rmSync(file('final.yaml'));
    await store().list();
    renameSync(file('report.yaml'), file('final.yaml'));
    const one = store(['final.yaml']);
    const seen = await one.list({ record: { from: 0, count: 10 } });
    expect(seen.map((info) => info.path)).toEqual(['final.yaml']);
    expect(await one.load('final.yaml')).toMatchObject({ ok: true });
    expect((await entry('final.yaml'))?.id).not.toBe(copy);
    await missingStill('report.yaml', report);
  });

  it('marks a missing neighbour before recording a file that could be its own', async () => {
    const id = await make('alice.yaml');
    const text = bytes('alice.yaml');
    rmSync(file('alice.yaml'));
    writeFileSync(file('bob.yaml'), text);
    writeFileSync(file('carol.yaml'), text);
    const one = store(['bob.yaml']);
    expect(await one.load('bob.yaml')).toMatchObject({ ok: true });
    expect((await one.list()).map((info) => info.path)).toEqual(['bob.yaml']);
    expect((await entry('carol.yaml'))?.id).not.toBe(id);
    await missingStill('alice.yaml', id);
  });
});

describe('renaming a missing export copy onto its own name', () => {
  it('is refused and keeps its history', async () => {
    const open = store();
    await open.writeExport('copy.yaml', spec('Exported.'), actor, false);
    const id = (await entry('copy.yaml'))?.id as string;
    rmSync(file('copy.yaml'));
    await expect(store().rename(id, 'copy.yaml')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });
    await missingStill('copy.yaml', id);
  });
});
