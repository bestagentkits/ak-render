/**
 * A record must belong where it lies, an id two documents claim names neither,
 * a replay describes one revision, and a patch does not re-read history.
 */

import {
  cpSync,
  existsSync,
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
import { writeIndexText } from '../../src/document/record-index.js';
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
  ])('with %s is damaged and recoverable', async (_, meta) => {
    await create('a');
    await create('b');
    rewrite('a', meta);
    writeFileSync(join(root, 'a.yaml'), text('a.yaml').replace('title: a', 'title: moved on'));
    expect(await statusOf('a.yaml')).toBe('damaged');
    const refused = await call({ action: 'get', documentId: 'a' });
    expect(refused.next).toMatchObject({ action: 'recover' });
    // Followed as named it only asks; the person's yes is added to it.
    const asked = await call(refused.next);
    expect(asked).toMatchObject({ code: 'DOC_FORBIDDEN' });
    expect(await call({ ...(refused.next as object), confirm: true })).toMatchObject({ ok: true });
  });

  it('never takes a write meant for the document it names', async () => {
    await create('a');
    await create('b');
    await call(retext('a', 1, 'second'));
    rewrite('a', { documentId: 'b' });
    const before = text('a.yaml');
    expect(await call(retext('b', 1, 'for b'))).toMatchObject({ ok: true });
    expect(text('a.yaml')).toBe(before);
    expect(text('b.yaml')).toContain('for b');
    expect(await call({ action: 'get', documentId: 'a' })).toMatchObject({ ok: true });
    expect(existsSync(at('a.yaml/damaged'))).toBe(false);
  });

  it('takes no write through an id its only record shares with another', async () => {
    await create('a');
    await create('b');
    rewrite('a', { documentId: 'b' });
    const before = [text('a.yaml'), text('b.yaml')];
    const reply = await call(retext('b', 1, 'whose?'));
    expect(reply).toMatchObject({ ok: false, code: 'DOC_NOT_FOUND' });
    expect(reply.message).toContain('a.yaml and b.yaml');
    expect([text('a.yaml'), text('b.yaml')]).toEqual(before);
    expect(await call(retext('a.yaml', 1, 'for a'))).toMatchObject({ ok: true });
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

const addBlock = (documentId: string, baseRevision: number, value: string, more = {}) => ({
  action: 'patch',
  documentId,
  baseRevision,
  ops: [{ op: 'add', path: '/blocks/-', value: { type: 'text', text: value } }],
  ...more,
});
const keys = async (documentId: string): Promise<string[]> =>
  (await call({ action: 'get', documentId })).outline.map((block: Reply) => block.key);

describe.each([
  ['null', 'null'],
  ['a number', '5'],
  ['a truncated id', 'ma'],
  ["another document's id", 'b'],
  ['an unknown id', 'doc-elsewhere'],
  ['nothing', ''],
  ['garbage', 'Not an id!'],
])('an id file holding %s', (_, wrong) => {
  it('yields to the records, and nothing is lost', async () => {
    await create('made');
    await create('b');
    const added = addBlock('made', 1, 'Added.', { idempotencyKey: 'add' });
    await call(added);
    const gone = (await keys('made')).at(-1) as string;
    const remove = [{ op: 'remove', path: `/blocks/@${gone}` }];
    await call({ action: 'patch', documentId: 'made', baseRevision: 2, ops: remove });
    writeFileSync(at('made.yaml/id'), `${wrong}\n`);

    expect(await call({ action: 'get', documentId: 'made' })).toMatchObject({
      ok: true,
      document: { documentId: 'made', headRevision: 3 },
    });
    expect(await call({ action: 'get', documentId: 'b' })).toMatchObject({ ok: true });
    expect(readFileSync(at('made.yaml/id'), 'utf8')).toBe('made\n');
    const aside = readdirSync(at('made.yaml/damaged'));
    expect(aside.map((name) => readFileSync(at('made.yaml/damaged', name), 'utf8'))).toEqual([
      `${wrong}\n`,
    ]);
    expect(await call(added)).toMatchObject({ replay: true, revision: { revision: 2 } });
    expect(await call(addBlock('made', 3, 'Next.'))).toMatchObject({ ok: true });
    expect(await keys('made')).not.toContain(gone);
    const restore = { action: 'restore', revision: 1, baseRevision: 4, confirm: true };
    expect(await call({ ...restore, documentId: 'made' })).toMatchObject({ ok: true });
    const recovered = await call({ action: 'recover', documentId: 'made', confirm: true });
    expect(recovered.message).toContain('needs no recovery');
    expect(readdirSync(at('made.yaml/revisions'))).toHaveLength(5);
  });
});

/** A record as another history would have written it, chained onto this one. */
const foreign = (name: string, documentId: string) => {
  const good = record(name);
  const id = 'r-zzforeign';
  const meta = { ...good.meta, id, documentId, parent: good.meta.id };
  const next = String(readdirSync(at(`${name}.yaml/revisions`)).length + 1).padStart(8, '0');
  writeFileSync(
    at(`${name}.yaml/revisions`, `${next}-${id}.json`),
    JSON.stringify({ ...good, meta }),
  );
};

describe('a history whose records name two documents', () => {
  /** A copied folder written on: old records carry the first id, later ones its own. */
  async function copied() {
    await create('a');
    cpSync(join(root, 'a.yaml'), join(root, 'b.yaml'));
    cpSync(at('a.yaml'), at('b.yaml'), { recursive: true });
    foreign('b', 'copy');
    writeFileSync(at('b.yaml/id'), 'copy\n');
  }

  it('opens under the id its id file names, the other keeping its own', async () => {
    await copied();
    for (const [id, path] of [
      ['a', 'a.yaml'],
      ['copy', 'b.yaml'],
    ]) {
      const got = await call({ action: 'get', documentId: id });
      expect(got).toMatchObject({ ok: true, document: { documentId: id } });
      const base = got.document.headRevision;
      expect(await call(retext(id as string, base, `for ${path}`))).toMatchObject({ ok: true });
      expect(text(path as string)).toContain(`for ${path}`);
    }
  });

  it('is named by path when the id file settles nothing, and keeps every record', async () => {
    await create('a');
    await call(retext('a', 1, 'second'));
    foreign('a', 'other');
    writeFileSync(at('a.yaml/id'), '5\n');
    const refused = await call({ action: 'get', documentId: 'a' });
    expect(refused).toMatchObject({ ok: false, code: 'DOC_NOT_FOUND' });
    expect(refused.message).toContain('a.yaml');
    expect(refused.message).toMatch(/path/u);
    const { documents } = await call({ action: 'list' });
    expect(documents).toMatchObject([{ path: 'a.yaml', status: 'clean', headRevision: 3 }]);
    expect(await call(retext('a.yaml', 3, 'on'))).toMatchObject({ ok: true });
    const again = await call({ action: 'get', documentId: 'a.yaml' });
    expect(again.document.documentId).toBe(documents[0].documentId);
    expect(readdirSync(at('a.yaml/revisions'))).toHaveLength(4);
    // Only the unusable id file was set aside, no record.
    expect(readdirSync(at('a.yaml/damaged'))).toEqual([expect.stringMatching(/^id\./u)]);
  });
});

describe('a key used before the document was addressed another way', () => {
  it('says to read and to use a new key', async () => {
    await create('a');
    const edit = retext('a', 1, 'mine', { idempotencyKey: 'once' });
    await call(edit);
    const reply = await call({ ...edit, documentId: 'a.yaml' });
    expect(reply).toMatchObject({
      code: 'DOC_BAD_REQUEST',
      next: { action: 'get', documentId: 'a.yaml' },
    });
    expect(reply.message).toMatch(/read .*new idempotencyKey/iu);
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
    // Forty saves take 3 s and more on a slow disk; the cost checked is the count above.
  }, 30_000);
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

describe('the record index', () => {
  it('is not written when it could not be read back', () => {
    const records = { a: ['sha', { meta: {}, blocks: ['b'.repeat(100)] }] } as never;
    expect(writeIndexText(records, 100)).toBeUndefined();
    expect(writeIndexText(records, 1000)).toContain('ak-doc-index/1');
  });
});
