/**
 * Which file a new or moved document may take, and what the document surfaces
 * say when a file cannot be written: every refusal names a call that works.
 */

import type * as NodeFs from 'node:fs';
import {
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
import { join, relative } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDocumentCommand } from '../../src/cli-document.js';
import {
  createDocumentWorkspace,
  DOCUMENT_ARGUMENTS,
} from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { LOCAL_DOCUMENT_TOOL } from '../../src/mcp/mcp-document-tool.js';

const faults = vi.hoisted(() => ({ onRead: undefined as undefined | ((path: string) => void) }));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      if (typeof args[0] === 'string') faults.onRead?.(args[0]);
      return fs.readFileSync(...args);
    },
  };
});

// The store works on real paths, and macOS puts its temporary folder behind a link.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ak-render answers-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  faults.onRead = undefined;
});

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;
let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
});

const spec = (title: string, text = title) => ({
  version: 1,
  meta: { title },
  blocks: [{ type: 'text', id: 'body', text }],
});
const yaml = (text: string) =>
  `version: 1\nmeta:\n  title: T\nblocks:\n  - type: text\n    id: body\n    text: ${text}\n`;
const INVALID = 'version: 1\nblocks:\n  - type: nope\n';
const call = (args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(args);
const create = (documentId: string, value = spec(documentId)) =>
  call({ action: 'create', documentId, spec: value });
const retext = (documentId: string, baseRevision: number, value: string) => ({
  action: 'patch',
  documentId,
  baseRevision,
  ops: [{ op: 'replace', path: '/blocks/@body/text', value }],
});
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const listed = async () => (await call({ action: 'list', limit: 100 })).documents as Reply[];
const tool = async (args: Record<string, unknown>): Promise<Reply> => {
  const documents = { workspace: createDocumentWorkspace({ root, actor: { kind: 'agent' } }) };
  const answer = (await LOCAL_DOCUMENT_TOOL.run(args, { documents } as never)) as Reply;
  return JSON.parse(answer.content[0].text);
};
const cli = async (...argv: string[]) => {
  let out = '';
  let err = '';
  const code = await runDocumentCommand(argv, {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
  });
  return { code, out, err };
};
/** The command after `next:` on standard error, as the words to run. */
const nextWords = (err: string) => {
  const prefix = 'next: ak-render document ';
  const line = err.split('\n').find((candidate) => candidate.startsWith(prefix));
  // Quoted as a shell takes it: single quotes on POSIX, double on Windows,
  // where a backslash stays itself.
  const words = (line as string).slice(prefix.length).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu);
  return [...words].map((word) => word[1] ?? word[2] ?? (word[3] as string));
};

/** A path with `/`, whichever the platform's separator is. */
const slashed = (path: string) => path.replaceAll('\\', '/');

/** Every file of a history, by path. */
const history = (folder: string) => {
  const found = new Map<string, string>();
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      // The index is a cache of the records, rebuilt by any look at the folder.
      else if (entry.name !== 'index.json')
        found.set(slashed(relative(root, path)), readFileSync(path, 'utf8'));
    }
  };
  visit(join(root, folder));
  return found;
};
const records = (name: string) =>
  [...history(`.ak-docs/${name}`)].filter(([path]) => path.includes('/revisions/'));

describe('a new document and a history that is already there', () => {
  it('takes another file when its id is free', async () => {
    await create('alpha');
    await call(retext('alpha', 1, 'kept'));
    renameSync(join(root, 'alpha.yaml'), join(root, 'notes.yaml'));
    await listed();
    rmSync(join(root, 'notes.yaml'));
    const before = history('.ak-docs/notes.yaml');
    expect(await create('notes')).toMatchObject({ ok: true, document: { headRevision: 1 } });
    expect(history('.ak-docs/notes.yaml')).toEqual(before);
    expect(await call({ action: 'get', documentId: 'alpha' })).toMatchObject({
      ok: true,
      document: { headRevision: 2 },
    });
    expect(await call({ action: 'get', documentId: 'notes' })).toMatchObject({
      ok: true,
      document: { title: 'notes', headRevision: 1 },
    });
    expect(await call(retext('notes', 1, 'mine'))).toMatchObject({ ok: true });
    expect(read('notes-2.yaml')).toContain('mine');
  });

  it('does the same after a hand-made file was adopted and deleted', async () => {
    writeFileSync(join(root, 'report.yaml'), yaml('by hand'));
    const [adopted] = await listed();
    rmSync(join(root, 'report.yaml'));
    const before = history('.ak-docs/report.yaml');
    expect(await create('report')).toMatchObject({ ok: true });
    expect(history('.ak-docs/report.yaml')).toEqual(before);
    expect(await call({ action: 'get', documentId: adopted?.documentId })).toMatchObject({
      ok: true,
    });
  });

  it('is refused for the id of a deleted document, naming the next call', async () => {
    await create('a');
    rmSync(join(root, 'a.yaml'));
    const before = history('.ak-docs/a.yaml');
    const refused = await create('a', spec('other'));
    expect(refused).toMatchObject({ ok: false, next: { action: 'get', documentId: 'a' } });
    expect(refused.message).toContain('ALREADY_EXISTS');
    expect(history('.ak-docs/a.yaml')).toEqual(before);
    expect(await call(refused.next)).toMatchObject({ ok: true });
  });

  it('never writes into a history the folder walk does not show', async () => {
    const store = createFileDocumentStore({ root });
    // Deeper than the walk goes.
    const deep = 'd/d/d/d/d/d/d/d/d/d';
    mkdirSync(join(root, deep), { recursive: true });
    const request = {
      path: `${deep}/x.yaml`,
      spec: spec('x'),
      actor: { kind: 'agent' },
    } as const;
    expect(await store.create(request)).toMatchObject({ ok: true });
    rmSync(join(root, deep, 'x.yaml'));
    const before = history(`${deep}/.ak-docs/x.yaml`);
    expect(before.size).toBeGreaterThan(0);
    await expect(store.create(request)).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });
    expect(history(`${deep}/.ak-docs/x.yaml`)).toEqual(before);
  });
});

describe('a rename that more than one history or file could explain', () => {
  it('follows nothing when two histories hold what the new file holds', async () => {
    await create('alpha', spec('same'));
    await create('beta', spec('same'));
    rmSync(join(root, 'alpha.yaml'));
    renameSync(join(root, 'beta.yaml'), join(root, 'gamma.yaml'));
    const got = await call({ action: 'get', documentId: 'gamma.yaml' });
    expect(got).toMatchObject({ ok: true });
    expect(['alpha', 'beta']).not.toContain(got.document.documentId);
    expect(got.note).toContain('alpha.yaml and beta.yaml');
    const before = read('gamma.yaml');
    for (const id of ['alpha', 'beta']) {
      expect(await call(retext(id, 1, 'stray'))).toMatchObject({ code: 'DOC_FILE_MISSING' });
    }
    expect(read('gamma.yaml')).toBe(before);
  });

  it('follows nothing when two new files hold what one history last saw', async () => {
    await create('alpha');
    const text = read('alpha.yaml');
    rmSync(join(root, 'alpha.yaml'));
    writeFileSync(join(root, 'one.yaml'), text);
    writeFileSync(join(root, 'two.yaml'), text);
    const items = await listed();
    expect(items.find((item) => item.documentId === 'alpha')).toMatchObject({ status: 'missing' });
    for (const path of ['one.yaml', 'two.yaml']) {
      const item = items.find((found) => found.path === path);
      expect(item?.documentId).not.toBe('alpha');
      expect(item?.note).toContain('alpha.yaml');
    }
  });
});

describe('an edit made between the check and the write', () => {
  it.each([
    ['one that validates', yaml('by hand'), true],
    ['one that does not', INVALID, false],
  ])('%s is a conflict and stays', async (_, outside, recorded) => {
    await create('a');
    const store = createFileDocumentStore({ root });
    const head = await store.load('a');
    if (!head.ok) throw new Error(head.message);
    let reads = 0;
    faults.onRead = (path) => {
      // The id file is read by the scan, then again just before the file is.
      if (path !== join(root, '.ak-docs/a.yaml/id')) return;
      reads += 1;
      if (reads === 2) writeFileSync(join(root, 'a.yaml'), outside);
    };
    const result = await store.save({
      id: 'a',
      spec: spec('a', 'mine'),
      baseRevision: head.document.revision.id,
      actor: { kind: 'agent' },
    });
    faults.onRead = undefined;
    expect(result).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    expect(read('a.yaml')).toBe(outside);
    expect(records('a.yaml').some(([, text]) => text.includes('by hand'))).toBe(recorded);
    expect(records('a.yaml').some(([, text]) => text.includes('mine'))).toBe(false);
  });
});

describe.each([
  ['invalid', 'DOC_FILE_INVALID', 'does not validate'],
  ['missing', 'DOC_FILE_MISSING', 'deleted'],
])('a file that is %s', (state, code, why) => {
  beforeEach(async () => {
    await create('a');
    await call(retext('a', 1, 'second'));
    if (state === 'invalid') writeFileSync(join(root, 'a.yaml'), INVALID);
    else rmSync(join(root, 'a.yaml'));
  });

  it('is named by get, and refuses a write with a call that works', async () => {
    const got = await tool({ action: 'get', documentId: 'a' });
    expect(got).toMatchObject({ ok: true, file: state, document: { headRevision: 2 } });
    expect(got.warning).toContain(why);
    for (const request of [
      retext('a', 2, 'third'),
      { action: 'undo', documentId: 'a', baseRevision: 2, confirm: true },
    ]) {
      const refused = await tool(request);
      expect(refused).toMatchObject({ ok: false, code, next: { action: 'restore', revision: 2 } });
      expect(refused.message).not.toContain('overwriteExternal');
    }
    const offered = (await tool(retext('a', 2, 'third'))).next;
    const asked = await tool(offered);
    expect(asked).toMatchObject({ code: 'DOC_FORBIDDEN', next: { action: 'history' } });
    const done = await tool({ ...offered, confirm: true });
    expect(done).toMatchObject({ ok: true });
    if (state === 'invalid') expect(read(done.replaced.backup)).toBe(INVALID);
    expect(read('a.yaml')).toContain('second');
    expect(await tool(retext('a', done.document.headRevision, 'third'))).toMatchObject({
      ok: true,
    });
  });

  it('is named on the command line, and its next commands run', async () => {
    const at = ['--root', root];
    expect((await cli('outline', 'a', ...at)).err).toContain(why);
    const ops = JSON.stringify(retext('a', 2, 'x').ops);
    let result = await cli('patch', 'a', ops, '--base', '2', ...at);
    expect(result.err).toContain(code);
    const offered = nextWords(result.err);
    result = await cli(...offered);
    expect(result.err).toContain('--confirm');
    result = await cli(...offered, '--confirm');
    expect(result.code).toBe(0);
    expect(read('a.yaml')).toContain('second');
  });

  it('is never refused with a word no surface has', async () => {
    const store = createFileDocumentStore({ root });
    const head = await store.load('a');
    const result = await store.save({
      id: 'a',
      spec: spec('a', 'x'),
      baseRevision: head.ok ? head.document.revision.id : null,
      actor: { kind: 'agent' },
    });
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? '' : result.message).not.toContain('overwriteExternal');
  });
});

describe('what the other refusals say', () => {
  it('asks for the person before a history is recovered', async () => {
    await create('a');
    await call(retext('a', 1, 'second'));
    const revisions = join(root, '.ak-docs/a.yaml/revisions');
    writeFileSync(join(revisions, readdirSync(revisions).sort().at(-1) as string), 'x');
    writeFileSync(join(root, 'a.yaml'), yaml('newer'));
    const refused = await call({ action: 'get', documentId: 'a' });
    expect(refused.message).toContain('ask the person');
    expect(refused.next).toEqual({ action: 'recover', documentId: 'a' });
  });

  it('refuses an argument no action has, and writes nothing', async () => {
    await create('a');
    const before = read('a.yaml');
    const schema = LOCAL_DOCUMENT_TOOL.inputSchema.properties as Reply;
    for (const action of schema.action.enum as string[]) {
      const refused = await tool({ ...retext('a', 1, 'x'), action, dryRun: true });
      expect(refused).toMatchObject({ ok: false, code: 'DOC_BAD_REQUEST' });
      expect(refused.message).toContain('dryRun');
    }
    expect(read('a.yaml')).toBe(before);
    expect(Object.keys(schema).sort()).toEqual([...DOCUMENT_ARGUMENTS].sort());
  });

  it('names what is wrong and where to look', async () => {
    await create('a');
    await create('b');
    expect(await call({ action: 'get', documentId: 'nope' })).toMatchObject({
      code: 'DOC_NOT_FOUND',
      next: { action: 'list' },
    });
    writeFileSync(join(root, 'a.yaml'), 'x'.repeat(33 * 1024 * 1024));
    const item = (await listed()).find((found) => found.path === 'a.yaml');
    expect(item).toMatchObject({ status: 'unreadable' });
    expect(item?.reason).toContain('32 MB');
    const refused = await call({ action: 'get', documentId: 'a' });
    expect(refused).toMatchObject({ code: 'DOC_REJECTED', next: { action: 'list' } });
    expect(refused.message).toContain('32 MB');
    mkdirSync(join(root, 'dir.yaml'));
    const folder = await call({ action: 'export', documentId: 'b', out: 'dir.yaml' });
    expect(folder).toMatchObject({ code: 'DOC_BAD_REQUEST' });
    expect(folder.message).toContain('folder');
  });

  it('records on a list what it recorded before', async () => {
    await create('a');
    writeFileSync(join(root, 'a.yaml'), yaml('by hand'));
    writeFileSync(join(root, 'made.yaml'), yaml('made'));
    const items = await listed();
    expect(items.map((item) => [item.path, item.status, item.headRevision])).toEqual([
      ['a.yaml', 'changed', 2],
      ['made.yaml', 'untracked', 1],
    ]);
    expect(records('a.yaml')).toHaveLength(2);
    expect(records('made.yaml')).toHaveLength(1);
  });

  it('lists a page from one look at the folder', async () => {
    const size = 30;
    for (let n = 0; n < size; n += 1) await create(`d${n}`);
    let reads = 0;
    faults.onRead = (path) => {
      if (slashed(path).includes('/revisions/')) reads += 1;
    };
    const items = await listed();
    faults.onRead = undefined;
    expect(items.map((item) => item.headRevision)).toEqual(Array(size).fill(1));
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(3 * size);
  });
});
