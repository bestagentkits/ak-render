/**
 * What a refusal says and offers: the thing in the way by name, a next call
 * that changes nothing and carries no approval, and no older content passed off
 * as the file.
 */

import type * as NodeFs from 'node:fs';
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
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDocsCommand } from '../../src/cli-docs.js';
import { runDocumentCommand } from '../../src/cli-document.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { DOCUMENT_INSTRUCTIONS } from '../../src/mcp/mcp-document-tool.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

const faults = vi.hoisted(() => ({ unreadable: undefined as string | undefined }));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      if (faults.unreadable !== undefined && String(args[0]).endsWith(faults.unreadable)) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      }
      return fs.readFileSync(...args);
    },
  };
});

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-refusals-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  faults.unreadable = undefined;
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

const spec = (text: string) => ({
  version: 1,
  meta: { title: 'T' },
  blocks: [{ type: 'text', id: 'body', text }],
});
const INVALID = 'version: 1\nblocks:\n  - type: nope\n';
const at = (path: string) => join(root, path);
const read = (path: string) => readFileSync(at(path), 'utf8');
const call = (args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(args);
const create = (documentId: string, text: string = documentId) =>
  call({ action: 'create', documentId, spec: spec(text) });
const retext = (documentId: string, baseRevision: number, value: string) => ({
  action: 'patch',
  documentId,
  baseRevision,
  ops: [{ op: 'replace', path: '/blocks/@body/text', value }],
});
const listed = async () => (await call({ action: 'list', limit: 100 })).documents as Reply[];
const output = () => {
  const io = { out: '', err: '' };
  return {
    io,
    stdout: (text: string) => {
      io.out += text;
    },
    stderr: (text: string) => {
      io.err += text;
    },
  };
};
const cli = async (run: typeof runDocumentCommand, ...argv: string[]) => {
  const to = output();
  const code = await run([...argv, '--root', root], to as never);
  return { code, ...to.io };
};
/** `a` with two revisions, the second reading `second`. */
const twice = async () => {
  await create('a', 'first');
  await call(retext('a', 1, 'second'));
};
const spoil = (state: string) =>
  state === 'invalid' ? writeFileSync(at('a.yaml'), INVALID) : rmSync(at('a.yaml'));

describe('an approval is never written into the next call', () => {
  it('for restore, undo, recover, replacing and overwriting', async () => {
    await twice();
    writeFileSync(at('note.txt'), 'x');
    await call({ action: 'export', documentId: 'a', out: 'copy.yaml' });
    for (const request of [
      { action: 'restore', documentId: 'a', revision: 1, baseRevision: 2 },
      { action: 'undo', documentId: 'a', baseRevision: 2 },
      { action: 'recover', documentId: 'a' },
      {
        action: 'patch',
        documentId: 'a',
        baseRevision: 2,
        ops: [{ op: 'replace', path: '/blocks', value: [] }],
      },
      { action: 'export', documentId: 'a', out: 'page.html' },
    ]) {
      const refused = await call(request);
      expect(refused).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
      expect(refused.message).toContain('confirm');
      expect(refused.next).not.toHaveProperty('confirm');
      expect(['get', 'history', 'list']).toContain(refused.next.action);
      const shown = await cli(runDocumentCommand, 'restore', 'a', '--revision', '1', '--base', '2');
      expect(shown.err).not.toMatch(/^next: .*--confirm/mu);
    }
    expect(read('a.yaml')).toContain('second');
  });

  it('for a docs restore over outside edits', async () => {
    await twice();
    const first = createFileDocumentStore({ root });
    const revisions = await first.revisions('a');
    const old = revisions.ok ? (revisions.revisions.at(-1)?.id as string) : '';
    writeFileSync(at('a.yaml'), INVALID);
    const refused = await cli(runDocsCommand, 'restore', 'a.yaml', old, '--json');
    const answer = JSON.parse(refused.out);
    expect(answer.message).toContain('a.yaml');
    expect(answer.message).toContain('--overwrite');
    expect(answer.message).toContain('.ak-docs/a.yaml/backup');
    expect(answer.remediation.command).toMatch(/^ak-render docs history a\.yaml --root /u);
    expect(read('a.yaml')).toBe(INVALID);
    const done = await cli(runDocsCommand, 'restore', 'a.yaml', old, '--overwrite');
    expect(done.code).toBe(0);
  });
});

describe.each([
  ['invalid', 'DOC_FILE_INVALID'],
  ['missing', 'DOC_FILE_MISSING'],
])('exporting a file that is %s', (state, code) => {
  beforeEach(async () => {
    await twice();
    spoil(state);
  });

  it('is refused, and a named revision is exported knowingly', async () => {
    for (const out of ['page.html', 'copy.yaml']) {
      for (const confirm of [false, true]) {
        const refused = await call({ action: 'export', documentId: 'a', out, confirm });
        expect(refused).toMatchObject({ ok: false, code, next: { action: 'history' } });
        expect(refused.message).toContain('revision 2');
      }
      expect(existsSync(at(out))).toBe(false);
    }
    const named = { action: 'export', documentId: 'a', out: 'copy.yaml', revision: 2 };
    expect(await call(named)).toMatchObject({ ok: true, revision: 2, file: state });
    expect(read('copy.yaml')).toContain('second');
  });

  it('is refused by docs export until a revision is named', async () => {
    const out = at('page.html');
    const refused = await cli(runDocsCommand, 'export', 'a.yaml', '--out', out, '--json');
    const answer = JSON.parse(refused.out);
    expect(answer.code).toBe(code);
    expect(existsSync(out)).toBe(false);
    const good = /r-[a-z0-9]+/u.exec(answer.message)?.[0] as string;
    const done = await cli(runDocsCommand, 'export', 'a.yaml', '--out', out, '--revision', good);
    expect(done.code).toBe(0);
    expect(done.err).toContain('a.yaml');
    expect(readFileSync(out, 'utf8')).toContain('second');
  });

  it('is refused by Docs Studio until a revision is named', async () => {
    const studio = await startDocsStudio({ root });
    try {
      const get = (query: string) =>
        fetch(`${studio.url}api/export?id=a&path=a.yaml&kind=published${query}`);
      const refused = await get('');
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code });
      const revisions = await (await fetch(`${studio.url}api/history?id=a`)).json();
      const done = await get(`&revision=${(revisions as Reply).revisions[0].id}`);
      expect(done.status).toBe(200);
      expect(await done.text()).toContain('second');
    } finally {
      await studio.close();
    }
  });
});

describe('a create that is refused', () => {
  it.each([
    ['config', 'key: value\n'],
    ['report', 'version: 1\nblocks:\n  - { type: text, text: x }\n'],
  ])('names the file %s.yaml that is in the way', async (id, text) => {
    writeFileSync(at(`${id}.yaml`), text);
    const refused = await create(id);
    expect(refused).toMatchObject({ ok: false, code: 'DOC_BAD_REQUEST', next: { action: 'list' } });
    expect(refused.message).toContain(`${id}.yaml`);
    expect(refused.message).not.toContain('ALREADY_EXISTS');
    expect(read(`${id}.yaml`)).toBe(text);
  });

  it('says a document exists only when one does', async () => {
    await create('a');
    expect((await create('a', 'again')).message).toMatch(/^ALREADY_EXISTS: /u);
  });
});

describe.skipIf(process.platform === 'win32').each([
  ['a symbolic link', () => symlinkSync(at('elsewhere.txt'), at('a.yaml'))],
  ['a folder', () => mkdirSync(at('a.yaml'))],
])('%s where the file was', (what, put) => {
  it('is named, and no restore is offered', async () => {
    await twice();
    writeFileSync(at('elsewhere.txt'), 'kept');
    rmSync(at('a.yaml'));
    put();
    for (const request of [
      retext('a', 2, 'x'),
      { action: 'restore', documentId: 'a', revision: 2, baseRevision: 2 },
      { action: 'restore', documentId: 'a', revision: 2, baseRevision: 2, confirm: true },
    ]) {
      const refused = await call(request);
      expect(refused).toMatchObject({
        ok: false,
        code: 'DOC_FILE_MISSING',
        next: { action: 'get' },
      });
      expect(refused.message).toContain(what);
      expect(refused.message).toMatch(/remove or move/u);
    }
    expect((await call({ action: 'get', documentId: 'a' })).warning).toContain(what);
    const docs = await cli(runDocsCommand, 'restore', 'a.yaml', 'r-x', '--overwrite');
    expect(docs.err).toContain(what);
    expect(read('elsewhere.txt')).toBe('kept');
  });
});

describe('writing the file again', () => {
  it.each(['invalid', 'missing'])('is not called unchanged when it was %s', async (state) => {
    await twice();
    spoil(state);
    const done = await call({
      action: 'restore',
      documentId: 'a',
      revision: 2,
      baseRevision: 2,
      confirm: true,
    });
    expect(done).toMatchObject({ ok: true, document: { headRevision: 2 } });
    expect(done.unchanged).toBeUndefined();
    spoil(state);
    const revisions = await createFileDocumentStore({ root }).revisions('a');
    const head = revisions.ok ? (revisions.revisions[0]?.id as string) : '';
    const docs = await cli(runDocsCommand, 'restore', 'a.yaml', head, '--overwrite');
    expect(docs.out).not.toContain('already holds');
    expect(docs.out).toContain('written again');
    expect(read('a.yaml')).toContain('second');
  });
});

describe('a keyed edit that changes nothing, sent on an old revision', () => {
  it('is refused while the file is invalid', async () => {
    await twice();
    writeFileSync(at('a.yaml'), INVALID);
    const request = { ...retext('a', 1, 'second'), idempotencyKey: 'k' };
    expect(await call(request)).toMatchObject({ ok: false, code: 'DOC_FILE_INVALID' });
  });

  it('that was saved earlier says the file is now invalid', async () => {
    await create('a', 'first');
    const request = { ...retext('a', 1, 'second'), idempotencyKey: 'k' };
    await call(request);
    writeFileSync(at('a.yaml'), INVALID);
    const replay = await call(request);
    expect(replay).toMatchObject({ ok: true, replay: true, file: 'invalid' });
    expect(replay.warning).toContain('does not validate');
  });
});

describe('a rename that was not followed', () => {
  const missing = async (path: string) => (await listed()).find((item) => item.path === path);

  it('is still explained later, naming a few files and a count', async () => {
    for (let n = 0; n < 8; n += 1) await create(`d${n}`, 'same');
    for (let n = 1; n < 8; n += 1) rmSync(at(`d${n}.yaml`));
    renameSync(at('d0.yaml'), at('new.yaml'));
    for (let turn = 0; turn < 2; turn += 1) {
      const got = await call({ action: 'get', documentId: 'new.yaml' });
      expect(got.note).toContain('d0.yaml, d1.yaml, d2.yaml and 5 more');
      expect(got.note).not.toContain('d3.yaml');
      expect((await missing('d4.yaml'))?.note).toContain('new.yaml');
    }
    const refused = await call(retext('d4', 1, 'x'));
    expect(refused.message).toContain('new.yaml');
  });

  it('is dropped once the missing files are back', async () => {
    await create('a', 'same');
    await create('b', 'same');
    const text = read('a.yaml');
    rmSync(at('a.yaml'));
    renameSync(at('b.yaml'), at('c.yaml'));
    expect((await call({ action: 'get', documentId: 'c.yaml' })).note).toBeDefined();
    writeFileSync(at('a.yaml'), text);
    writeFileSync(at('b.yaml'), text);
    expect((await call({ action: 'get', documentId: 'c.yaml' })).note).toBeUndefined();
  });

  it.each(['b.yaml', 'gone'])('names a neighbour that cannot be read (%s)', async (case_) => {
    await create('a', 'kept');
    if (case_ === 'gone') rmSync(at('a.yaml'));
    else renameSync(at('a.yaml'), at('b.yaml'));
    writeFileSync(at('secret.yaml'), 'password: hunter2-do-not-repeat\n');
    faults.unreadable = 'secret.yaml';
    const note = (await missing('a.yaml'))?.note as string;
    expect(note).toContain('secret.yaml');
    expect(note).not.toContain('hunter2');
    expect((await missing('a.yaml'))?.status).toBe('missing');
    const refused = await call(retext('a', 1, 'x'));
    expect(refused.message).toContain('secret.yaml');
  });

  it('is followed past an unreadable file of the other format', async () => {
    await create('a', 'kept');
    renameSync(at('a.yaml'), at('b.yaml'));
    writeFileSync(at('secret.json'), '{"token":1}');
    faults.unreadable = 'secret.json';
    expect((await call({ action: 'get', documentId: 'a' })).warning).toBeUndefined();
    expect(readdirSync(at('.ak-docs'))).toContain(basename('b.yaml'));
  });
});

describe('the instructions an agent is given', () => {
  it('name the codes for a file that cannot be written', () => {
    expect(DOCUMENT_INSTRUCTIONS).toContain('DOC_FILE_INVALID');
    expect(DOCUMENT_INSTRUCTIONS).toContain('DOC_FILE_MISSING');
  });
});
