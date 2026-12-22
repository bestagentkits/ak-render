/**
 * A record must belong where it lies, an id two documents claim names neither,
 * a replay describes one revision, and a patch does not re-read history.
 */

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { LOCAL_DOCUMENT_TOOL } from '../../src/mcp/mcp-document-tool.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-claims-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;

const spec = (title: string) => ({
  version: 1,
  meta: { title },
  blocks: [{ type: 'text', id: 'body', text: title }],
});
const call = (args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(args);
const retext = (documentId: string, baseRevision: number, value: string, more = {}) => ({
  action: 'patch',
  documentId,
  baseRevision,
  ops: [{ op: 'replace', path: '/blocks/@body/text', value }],
  ...more,
});

let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
});

const create = (documentId: string) =>
  call({ action: 'create', documentId, spec: spec(documentId) });
const at = (...parts: string[]) => join(root, '.ak-docs', ...parts);
const newest = (name: string) => {
  const folder = at(`${name}.yaml/revisions`);
  return join(folder, readdirSync(folder).sort().at(-1) as string);
};
const record = (name: string) => JSON.parse(readFileSync(newest(name), 'utf8'));
const rewrite = (name: string, meta: Record<string, unknown>) => {
  const good = record(name);
  writeFileSync(newest(name), JSON.stringify({ ...good, meta: { ...good.meta, ...meta } }));
};
const statusOf = async (path: string) =>
  (await createFileDocumentStore({ root }).list()).find((item) => item.path === path)?.status;
const text = (path: string) => readFileSync(join(root, path), 'utf8');

describe('a record that does not belong where it lies', () => {
  it.each([
    ['a document id that is no id', { documentId: '../x y' }],
    ['a revision id other than its file name', { id: 'r-0000000' }],
    ["another document's id", { documentId: 'b' }],
  ])('with %s is damaged and recoverable', async (_, meta) => {
    await create('a');
    await create('b');
    rewrite('a', meta);
    writeFileSync(join(root, 'a.yaml'), text('a.yaml').replace('title: a', 'title: moved on'));
    expect(await statusOf('a.yaml')).toBe('damaged');
    const refused = await call({ action: 'get', documentId: 'a' });
    expect(refused.next).toMatchObject({ action: 'recover' });
    expect(await call(refused.next)).toMatchObject({ ok: true });
  });

  it('never takes a write meant for the document it names', async () => {
    await create('a');
    await create('b');
    rewrite('a', { documentId: 'b' });
    const before = text('a.yaml');
    expect(await call(retext('b', 1, 'for b'))).toMatchObject({ ok: true });
    expect(text('a.yaml')).toBe(before);
    expect(text('b.yaml')).toContain('for b');
  });
});

describe('two documents claiming one id', () => {
  /** b's history is a copy of a's, id and all, as a copied folder would be. */
  async function twins() {
    await create('a');
    cpSync(join(root, 'a.yaml'), join(root, 'b.yaml'));
    cpSync(at('a.yaml'), at('b.yaml'), { recursive: true });
  }

  it('is reached by neither through that id', async () => {
    await twins();
    const before = [text('a.yaml'), text('b.yaml')];
    for (const args of [{ action: 'get', documentId: 'a' }, retext('a', 1, 'whose?')]) {
      const reply = await call(args);
      expect(reply).toMatchObject({ ok: false, code: 'DOC_NOT_FOUND' });
      expect(reply.message).toContain('a.yaml');
      expect(reply.message).toContain('b.yaml');
    }
    const made = await createFileDocumentStore({ root }).save({
      id: 'a',
      spec: spec('new'),
      baseRevision: null,
      actor: { kind: 'agent' },
    });
    expect(made).toMatchObject({ ok: false });
    expect([text('a.yaml'), text('b.yaml')]).toEqual(before);
  });

  it('leaves each usable by its path and by the id it is listed under', async () => {
    await twins();
    const { documents } = await call({ action: 'list' });
    const ids = documents.map((item: Reply) => item.documentId);
    expect(new Set([...ids, 'a']).size).toBe(3);
    expect(await call(retext('b.yaml', 1, 'for b'))).toMatchObject({ ok: true });
    expect(await call(retext(ids[0], 1, 'for a'))).toMatchObject({ ok: true });
    expect(text('a.yaml')).toContain('for a');
    expect(text('b.yaml')).toContain('for b');
    for (const item of (await call({ action: 'list' })).documents) {
      expect(item).toMatchObject({ status: 'clean', headRevision: 2 });
    }
  });
});

describe('an id file that holds no id', () => {
  it('is kept aside, not overwritten', async () => {
    await create('a');
    writeFileSync(at('a.yaml/id'), 'Not an id!\n');
    await call(retext('a.yaml', 1, 'on'));
    expect(readFileSync(at('a.yaml/id'), 'utf8')).toBe('a\n');
    const aside = readdirSync(at('a.yaml/damaged'));
    expect(aside.map((name) => readFileSync(at('a.yaml/damaged', name), 'utf8'))).toEqual([
      'Not an id!\n',
    ]);
  });
});

describe('a file where the revisions folder was', () => {
  it('makes only that document unreadable', async () => {
    await create('a');
    await create('b');
    rmSync(at('a.yaml/revisions'), { recursive: true });
    writeFileSync(at('a.yaml/revisions'), 'x');
    const listed = await call({ action: 'list' });
    expect(listed.documents).toMatchObject([
      { path: 'a.yaml', status: 'unreadable' },
      { path: 'b.yaml', status: 'clean', headRevision: 1 },
    ]);
    expect((await call({ action: 'get', documentId: 'a.yaml' })).ok).toBe(false);
    expect(await call(retext('b', 1, 'fine'))).toMatchObject({ ok: true });
  });
});

describe('a replay after the head moved', () => {
  it('describes the saved revision and says to read before writing', async () => {
    await create('a');
    const edit = retext('a', 1, 'mine', { idempotencyKey: 'once' });
    await call(edit);
    expect(await call(edit)).toMatchObject({ replay: true, document: { headRevision: 2 } });
    await call({
      action: 'patch',
      documentId: 'a',
      baseRevision: 2,
      ops: [{ op: 'replace', path: '/meta/title', value: 'Renamed' }],
    });
    const reply = await call(edit);
    expect(reply).toMatchObject({
      ok: true,
      replay: true,
      headMoved: true,
      currentRevision: 3,
      document: { title: 'a', revision: 2 },
      revision: { revision: 2 },
      next: { action: 'get', documentId: 'a' },
    });
    expect(reply.document).not.toHaveProperty('headRevision');
    expect(reply.message).toMatch(/read .*before writing/iu);
  });
});

describe('a long history', () => {
  it('is not parsed again for each patch, and damage and keys are still found', async () => {
    await create('a');
    const first = retext('a', 1, 'v1', { idempotencyKey: 'first' });
    await call(first);
    for (let head = 2; head <= 39; head += 1) await call(retext('a', head, `v${head}`));
    const parse = vi.spyOn(JSON, 'parse');
    expect(await call(retext('a', 40, 'measured', { idempotencyKey: 'm' }))).toMatchObject({
      ok: true,
    });
    const records = parse.mock.calls.filter(([given]) =>
      String(given).startsWith('{"format":"ak-doc-revision/1"'),
    ).length;
    parse.mockRestore();
    // The head, a few times over; never a multiple of the history.
    expect(records).toBeLessThan(25);
    expect(await call(first)).toMatchObject({ replay: true, revision: { revision: 2 } });
    const third = join(at('a.yaml/revisions'), readdirSync(at('a.yaml/revisions')).sort()[2] ?? '');
    writeFileSync(third, readFileSync(third, 'utf8').replace('"spec"', '"spex"'));
    const history = await call({ action: 'history', documentId: 'a', limit: 100 });
    expect(history.revisions.map((item: Reply) => item.revision)).not.toContain(3);
    writeFileSync(at('a.yaml/index.json'), '{"records":');
    expect(await call(first)).toMatchObject({ replay: true, revision: { revision: 2 } });
  });
});

describe('a history folder that was deleted', () => {
  it('forgets the keys, so a retried append is applied again', async () => {
    await create('a');
    const append = {
      action: 'patch',
      documentId: 'a.yaml',
      baseRevision: 1,
      idempotencyKey: 'append',
      ops: [{ op: 'add', path: '/blocks/-', value: { type: 'text', text: 'Added.' } }],
    };
    await call(append);
    rmSync(join(root, '.ak-docs'), { recursive: true });
    await call(append);
    expect(text('a.yaml').match(/Added\./gu)).toHaveLength(2);
  });
});

describe('the document tool', () => {
  it('explains what a key does on a retry', () => {
    expect(LOCAL_DOCUMENT_TOOL.description).toMatch(/idempotencyKey.*replay/u);
    expect(LOCAL_DOCUMENT_TOOL.description).toMatch(/diagnostics/u);
  });
});
