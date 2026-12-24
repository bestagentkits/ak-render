/**
 * What a folder that cannot be written answers beyond a single read: one
 * history's refusal stays its own, a refused read is not blamed on the folder,
 * asking records nothing, and a save against bytes nobody changed goes through.
 */

import type * as NodeFs from 'node:fs';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDocsCommand } from '../../src/cli-docs.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

const denied = vi.hoisted(() => ({
  folders: [] as string[],
  reads: [] as string[],
  /** Folders whose mode says they cannot be written, while the lock still can. */
  modes: [] as string[],
  refusals: 0,
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  const { refuseEntries } = await import('./read-only-folder.js');
  const refusing = refuseEntries(fs, () => denied.folders) as Record<string, unknown>;
  const counted = Object.fromEntries(
    Object.entries(refusing).map(([name, call]) => [
      name,
      (...args: unknown[]) => {
        try {
          return (call as (...given: unknown[]) => unknown)(...args);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EACCES') denied.refusals += 1;
          throw error;
        }
      },
    ]),
  );
  return {
    ...fs,
    ...counted,
    accessSync: (...args: Parameters<typeof fs.accessSync>) => {
      if (denied.modes.includes(String(args[0]))) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      }
      return fs.accessSync(...args);
    },
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      if (denied.reads.includes(String(args[0]))) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      }
      return fs.readFileSync(...args);
    },
  };
});

const roots: string[] = [];
afterEach(() => {
  Object.assign(denied, { folders: [], reads: [], modes: [], refusals: 0 });
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-docs-answers-')));
  roots.push(root);
  return root;
}

const source = (body: string, eol = '\n') =>
  [
    'version: 1',
    'meta:',
    '  title: Page',
    'blocks:',
    '  - type: text',
    '    id: intro',
    `    text: ${body}`,
    '',
  ].join(eol);

const actor = { kind: 'agent' } as const;
const run = (root: string, args: Record<string, unknown>) =>
  createDocumentWorkspace({ root, actor }).run(args) as Promise<Record<string, any>>;

const edit = [{ op: 'replace', path: '/blocks/@intro/text', value: 'Changed' }];
const spec = {
  version: 1,
  meta: { title: 'Page' },
  blocks: [{ type: 'text', id: 'intro', text: 'Typed' }],
};

/** Every folder of one recorded file, and the folder itself. */
const all = (root: string, name = 'page.yaml') => [
  root,
  join(root, '.ak-docs'),
  join(root, '.ak-docs', name),
  join(root, '.ak-docs', name, 'revisions'),
];

const records = (root: string) =>
  existsSync(join(root, '.ak-docs'))
    ? (readdirSync(join(root, '.ak-docs'), { recursive: true }) as string[]).filter((name) =>
        name.endsWith('.json'),
      )
    : [];

it('keeps the refusal of one history to that document', async () => {
  const root = folder();
  for (const name of ['a', 'b', 'c']) writeFileSync(join(root, `${name}.yaml`), source(name));
  mkdirSync(join(root, '.ak-docs', 'a.yaml'), { recursive: true });
  denied.folders = [join(root, '.ak-docs', 'a.yaml')];
  const { documents } = await run(root, { action: 'list' });
  expect(documents.map((item: any) => [item.path, item.headRevision])).toEqual([
    ['a.yaml', 0],
    ['b.yaml', 1],
    ['c.yaml', 1],
  ]);
  expect(documents[0].note).toContain('cannot be written');
  expect(documents[1].note).toBeUndefined();
  expect(documents[2].note).toBeUndefined();
});

it('does not blame the folder for a file that cannot be read', async () => {
  const root = folder();
  writeFileSync(join(root, 'page.yaml'), source('Body'));
  await run(root, { action: 'get', documentId: 'page.yaml' });
  denied.reads = [join(root, 'page.yaml')];
  const answer = await run(root, {
    action: 'patch',
    documentId: 'page.yaml',
    ops: edit,
    baseRevision: 1,
  });
  expect(answer.ok).toBe(false);
  expect(answer.message).not.toMatch(/Make the folder writable/u);
});

describe('waiting out a refusal that does not pass', () => {
  /** The milliseconds the process was stopped for, and the writes refused. */
  async function cost(root: string, args: Record<string, unknown>) {
    const waits = vi.spyOn(Atomics, 'wait');
    denied.refusals = 0;
    await run(root, args);
    const stopped = waits.mock.calls.reduce((sum, call) => sum + (call[3] ?? 0), 0);
    waits.mockRestore();
    return { stopped, refusals: denied.refusals };
  }

  it('does not stop the process for a folder with no history yet', async () => {
    const root = folder();
    writeFileSync(join(root, 'page.yaml'), source('Body'));
    denied.folders = [root];
    for (const action of ['get', 'diff', 'history', 'list']) {
      const { stopped, refusals } = await cost(root, { action, documentId: 'page.yaml' });
      expect(stopped, action).toBe(0);
      expect(refusals, action).toBeGreaterThan(0);
    }
  });

  it('pays once per operation where only the histories refuse', async () => {
    const root = folder();
    for (const name of ['a', 'b', 'c', 'd']) {
      writeFileSync(join(root, `${name}.yaml`), source(name));
      mkdirSync(join(root, '.ak-docs', `${name}.yaml`), { recursive: true });
    }
    denied.folders = ['a', 'b', 'c', 'd'].map((name) => join(root, '.ak-docs', `${name}.yaml`));
    // 150 ms is one round of retries, however many writes an operation makes.
    for (const action of ['get', 'diff', 'export']) {
      const args = { action, documentId: 'a.yaml', out: `${action}.yaml` };
      expect((await cost(root, args)).stopped, action).toBeLessThanOrEqual(150);
    }
    // Four documents share one.
    expect((await cost(root, { action: 'list' })).stopped).toBeLessThanOrEqual(150);
    expect((await cost(root, { action: 'list' })).refusals).toBeLessThanOrEqual(8);
  });
});

describe.each([
  ['LF', '\n'],
  ['CRLF', '\r\n'],
])('a file renamed outside, where nothing can be written (%s)', (_name, eol) => {
  async function renamed() {
    const root = folder();
    writeFileSync(join(root, 'page.yaml'), source('Body', eol));
    await run(root, { action: 'get', documentId: 'page.yaml' });
    await run(root, { action: 'patch', documentId: 'page.yaml', ops: edit, baseRevision: 1 });
    renameSync(join(root, 'page.yaml'), join(root, 'moved.yaml'));
    return root;
  }
  const attached = /page\.yaml renamed; its history is attached once the folder can be written/u;

  it('says where its history is', async () => {
    const root = await renamed();
    denied.folders = all(root);
    const got = await run(root, { action: 'get', documentId: 'moved.yaml' });
    expect(got.note).toMatch(attached);
    expect(got.revision.summary).toMatch(attached);
    const history = await run(root, { action: 'history', documentId: 'moved.yaml' });
    expect(history.revisions[0].summary).toMatch(attached);
    const { documents } = await run(root, { action: 'list' });
    expect(documents.find((item: any) => item.path === 'moved.yaml').note).toMatch(attached);
    denied.folders = [];
    const after = await run(root, { action: 'history', documentId: 'moved.yaml' });
    expect(after.revisions.map((item: any) => item.revision)).toEqual([2, 1]);
  });

  it('names nothing where two files could be the renamed one', async () => {
    const root = await renamed();
    writeFileSync(join(root, 'copy.yaml'), readFileSync(join(root, 'moved.yaml')));
    denied.folders = all(root);
    for (const documentId of ['moved.yaml', 'copy.yaml']) {
      const got = await run(root, { action: 'get', documentId });
      expect(got.note).not.toContain('page.yaml');
    }
  });
});

const destructive = [
  { action: 'restore', revision: 1 },
  { action: 'undo' },
  { action: 'patch', spec },
];

it.each(destructive)('records nothing to ask for confirmation of $action', async (change) => {
  const root = folder();
  writeFileSync(join(root, 'page.yaml'), source('Body'));
  const answer = await run(root, { documentId: 'page.yaml', ...change });
  expect(answer).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
  expect(records(root)).toEqual([]);
});

it.each(destructive)('does not ask to confirm $action that cannot be written', async (change) => {
  const root = folder();
  writeFileSync(join(root, 'page.yaml'), source('Body'));
  await run(root, { action: 'get', documentId: 'page.yaml' });
  denied.folders = all(root);
  const answer = await run(root, { documentId: 'page.yaml', ...change });
  expect(answer).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
  expect(answer.message).toContain('Make the folder writable');
});

describe.each([
  ['LF', '\n'],
  ['CRLF', '\r\n'],
])('a save based on an unrecorded view (%s)', (_name, eol) => {
  async function viewed(prepare?: (root: string) => Promise<void>) {
    const root = folder();
    const file = join(root, 'page.yaml');
    writeFileSync(file, source('Body', eol));
    await prepare?.(root);
    denied.folders = all(root);
    const view = await run(root, { action: 'get', documentId: 'page.yaml' });
    const store = createFileDocumentStore({ root });
    const loaded = await store.load(view.document.documentId);
    if (!loaded.ok) throw new Error(loaded.message);
    denied.folders = [];
    const save = () =>
      store.save({
        id: view.document.documentId,
        spec,
        baseRevision: loaded.document.revision.id,
        actor,
      });
    return { root, file, store, save };
  }

  const changedOutside = async (root: string) => {
    await run(root, { action: 'get', documentId: 'page.yaml' });
    writeFileSync(join(root, 'page.yaml'), source('Outside', eol));
  };

  it('passes once the folder is writable and the file is as it was', async () => {
    for (const prepare of [undefined, changedOutside]) {
      const { file, save } = await viewed(prepare);
      expect(await save()).toMatchObject({ ok: true });
      expect(readFileSync(file, 'utf8')).toContain(`text: Typed${eol}`);
    }
  });

  it('passes after somebody else only read the file', async () => {
    const { root, save } = await viewed();
    await run(root, { action: 'get', documentId: 'page.yaml' });
    expect(await save()).toMatchObject({ ok: true });
  });

  it('is refused when the bytes changed, also back to another recorded head', async () => {
    const { root, file, save } = await viewed();
    writeFileSync(file, source('Elsewhere', eol));
    expect(await save()).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    await run(root, { action: 'get', documentId: 'page.yaml' });
    expect(await save()).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
  });

  it('is refused after somebody else saved', async () => {
    const { root, save } = await viewed();
    await run(root, { action: 'patch', documentId: 'page.yaml', ops: edit, baseRevision: 0 });
    await run(root, { action: 'patch', documentId: 'page.yaml', ops: edit, baseRevision: 1 });
    expect(await save()).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
  });
});

it('tells the Studio a file cannot be read, not that the folder cannot be written', async () => {
  const root = folder();
  writeFileSync(join(root, 'page.yaml'), source('Body'));
  const studio = await startDocsStudio({ root, editorCompiler: 'globalThis.compile=0' });
  try {
    const { documents } = (await (await fetch(`${studio.url}api/documents`)).json()) as any;
    const id = documents[0].id as string;
    const loaded = (await (await fetch(`${studio.url}api/document?id=${id}`)).json()) as any;
    denied.reads = [join(root, 'page.yaml')];
    const response = await fetch(`${studio.url}api/save`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ak-docs': studio.url.split('/').at(-2) as string,
      },
      body: JSON.stringify({ id, opened: 'page.yaml', base: loaded.revision?.id ?? 'r', spec }),
    });
    expect(await response.json()).toMatchObject({ code: 'READ_DENIED' });
  } finally {
    await studio.close();
  }
});

describe('what else is wrong with a file, in a folder that cannot be written', () => {
  const first = /make the folder writable/iu;

  /** `page.yaml`, recorded, with what `spoil` did to it, then refused. */
  async function spoiled(spoil: (root: string) => void) {
    const root = folder();
    writeFileSync(join(root, 'page.yaml'), source('Body'));
    await run(root, { action: 'get', documentId: 'page.yaml' });
    spoil(root);
    denied.folders = all(root);
    return root;
  }
  const blocked = (root: string) => {
    rmSync(join(root, 'page.yaml'));
    mkdirSync(join(root, 'page.yaml'));
  };
  const lost = (root: string) => {
    const revisions = join(root, '.ak-docs', 'page.yaml', 'revisions');
    for (const name of readdirSync(revisions)) writeFileSync(join(revisions, name), '{');
    writeFileSync(join(root, 'page.yaml'), source('Newer'));
  };

  it('names the folder first for a folder standing in the file’s place', async () => {
    const root = await spoiled(blocked);
    const read = await run(root, { action: 'get', documentId: 'page.yaml' });
    expect(read).toMatchObject({ ok: true, file: 'missing' });
    expect(read.warning).toMatch(first);
    const writes = [
      { action: 'patch', ops: edit },
      { action: 'restore', revision: 1 },
      { action: 'restore', revision: 1, confirm: true },
      { action: 'undo', confirm: true },
    ];
    for (const write of writes) {
      const answer = await run(root, { documentId: 'page.yaml', baseRevision: 1, ...write });
      expect(answer).toMatchObject({ ok: false, code: 'DOC_FILE_MISSING' });
      expect(answer.message).toMatch(first);
      expect(answer.next?.action).not.toBe('restore');
    }
    // The store asks for the folder before anything else, so nothing moves.
    const store = createFileDocumentStore({ root });
    const [{ documentId: id }] = (await run(root, { action: 'list' })).documents;
    const tries = [
      () => store.save({ id, spec, baseRevision: null, actor }),
      () => store.rename(id, 'other.yaml'),
      () => store.recoverHistory(id, { actor }),
    ];
    for (const attempt of tries) {
      await expect(attempt()).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
        message: expect.stringMatching(first),
      });
    }
    expect(existsSync(join(root, 'other.yaml'))).toBe(false);
  });

  it('names the folder first where only the blocked file’s folder refuses', async () => {
    const root = folder();
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'page.yaml'), source('Body'));
    const store = createFileDocumentStore({ root });
    const id = (await store.list())[0]?.id as string;
    expect((await store.load(id)).ok).toBe(true);
    rmSync(join(root, 'sub', 'page.yaml'));
    mkdirSync(join(root, 'sub', 'page.yaml'));
    denied.modes = [join(root, 'sub')];
    await expect(store.rename(id, 'other.yaml')).rejects.toMatchObject({
      code: 'FILE_BLOCKED',
      message: expect.stringContaining('Make the folder writable, then remove'),
    });
    expect(existsSync(join(root, 'other.yaml'))).toBe(false);
    expect((await store.find(id))?.unwritable).toBe(true);
  });

  it('suggests no restore over a deleted file', async () => {
    const root = await spoiled((at) => rmSync(join(at, 'page.yaml')));
    const answer = await run(root, {
      action: 'patch',
      documentId: 'page.yaml',
      baseRevision: 1,
      ops: edit,
    });
    expect(answer).toMatchObject({ ok: false, code: 'DOC_FILE_MISSING' });
    expect(answer.message).toMatch(first);
    expect(answer.next?.action).not.toBe('restore');
  });

  it('says both what is damaged and that nothing can be recovered yet', async () => {
    const root = await spoiled(lost);
    const read = await run(root, { action: 'get', documentId: 'page.yaml' });
    const answer = await run(root, { action: 'recover', documentId: 'page.yaml', confirm: true });
    expect(read).toMatchObject({ ok: false, message: expect.stringContaining('damaged') });
    expect(read.message).toMatch(first);
    expect(read.next?.action).not.toBe('recover');
    expect(answer).toMatchObject({ ok: false });
    expect(answer.message).toMatch(first);
    // Nothing is asked of the person for what cannot be done yet.
    const asked = await run(root, { action: 'recover', documentId: 'page.yaml' });
    expect(asked.message).toMatch(first);
    expect(asked.code).not.toBe('DOC_FORBIDDEN');
  });

  it('answers the Studio over a folder in the file’s place without a Replace step', async () => {
    const root = await spoiled(blocked);
    const studio = await startDocsStudio({ root, editorCompiler: 'globalThis.compile=0' });
    try {
      const { documents } = (await (await fetch(`${studio.url}api/documents`)).json()) as Record<
        string,
        any
      >;
      const id = documents[0].id as string;
      const at = `${studio.url}api/document?id=${id}`;
      const shown = (await (await fetch(at)).json()) as Record<string, any>;
      expect(shown).toMatchObject({ blocked: 'a folder', unwritable: true });
      const response = await fetch(`${studio.url}api/save`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ak-docs': studio.url.split('/').at(-2) as string,
        },
        body: JSON.stringify({ id, opened: 'page.yaml', base: 'r', spec }),
      });
      expect(await response.json()).toMatchObject({ code: 'FILE_BLOCKED', file: 'sealed' });
    } finally {
      await studio.close();
    }
  });
});

describe('advice to recover a damaged history, in a folder that cannot be written', () => {
  it.each([false, true])('names the folder first, file deleted too: %s', async (deleted) => {
    const root = folder();
    const file = join(root, 'page.yaml');
    writeFileSync(file, source('Body'));
    await run(root, { action: 'get', documentId: 'page.yaml' });
    const revisions = join(root, '.ak-docs', 'page.yaml', 'revisions');
    for (const name of readdirSync(revisions)) writeFileSync(join(revisions, name), '{');
    if (deleted) rmSync(file);
    else writeFileSync(file, source('Newer'));
    denied.folders = all(root);
    let out = '';
    const write = (text: string) => {
      out += text;
    };
    const argv = ['restore', 'page.yaml', 'r1', '--root', root, '--json'];
    expect(await runDocsCommand(argv, { stdout: write, stderr: write })).not.toBe(0);
    expect(out).toContain(
      deleted
        ? 'First make the folder writable, then recreate page.yaml. Then, once'
        : 'First make the folder writable. Then, once',
    );
  });
});

describe('copying the file elsewhere', () => {
  const copy = 'copy the file to a folder you can write in';

  async function recorded() {
    const root = folder();
    writeFileSync(join(root, 'page.yaml'), source('Body'));
    await run(root, { action: 'get', documentId: 'page.yaml' });
    await run(root, { action: 'patch', documentId: 'page.yaml', ops: edit, baseRevision: 1 });
    return root;
  }
  const answered = async (root: string, args: Record<string, unknown>) => {
    const answer = await run(root, { documentId: 'page.yaml', ...args });
    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/make the folder writable/iu);
    return answer.message as string;
  };

  it('is offered for a patch of a file that is there', async () => {
    const root = await recorded();
    denied.folders = all(root);
    expect(await answered(root, { action: 'patch', ops: edit, baseRevision: 2 })).toContain(copy);
    expect(await answered(root, { action: 'patch', spec })).toContain(copy);
  });

  it('is offered for a patch of a file never recorded', async () => {
    const root = folder();
    writeFileSync(join(root, 'page.yaml'), source('Body'));
    denied.folders = [root];
    expect(await answered(root, { action: 'patch', ops: edit, baseRevision: 1 })).toContain(copy);
  });

  it('is not offered where a copy would lose the history', async () => {
    const root = await recorded();
    denied.folders = all(root);
    for (const args of [
      { action: 'restore', revision: 1, baseRevision: 2 },
      { action: 'undo', baseRevision: 2 },
      { action: 'recover' },
    ]) {
      expect(await answered(root, args)).not.toContain(copy);
    }
    const store = createFileDocumentStore({ root });
    const id = (await store.list())[0]?.id as string;
    await expect(store.rename(id, 'other.yaml')).rejects.toMatchObject({
      message: expect.not.stringContaining(copy),
    });
  });

  it('is not offered where there is nothing to copy', async () => {
    const root = await recorded();
    rmSync(join(root, 'page.yaml'));
    denied.folders = all(root);
    expect(await answered(root, { action: 'patch', ops: edit, baseRevision: 2 })).not.toContain(
      copy,
    );
    denied.folders = [];
    mkdirSync(join(root, 'page.yaml'));
    denied.folders = all(root);
    expect(await answered(root, { action: 'patch', ops: edit, baseRevision: 2 })).not.toContain(
      copy,
    );
    const made = await run(root, { action: 'create', spec });
    expect(made.message).toContain('Make the folder writable');
    expect(made.message).not.toContain(copy);
  });
});
