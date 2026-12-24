/**
 * A folder that may be read but not written: every read of a document works and
 * records nothing, and every change says why it cannot be made.
 */

import type * as NodeFs from 'node:fs';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run as cli } from '../../src/cli.js';
import type { DocAnswer } from '../../src/document/document-service.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { fileSha } from '../../src/document/file-store-fs.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

// Injected rather than by mode bits, which the superuser and Windows ignore.
const denied = vi.hoisted(() => ({ folders: [] as string[] }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  const { refuseEntries } = await import('./read-only-folder.js');
  return { ...fs, ...refuseEntries(fs, () => denied.folders) };
});

const roots: string[] = [];
afterEach(() => {
  denied.folders = [];
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-docs-unwritable-')));
  roots.push(root);
  return root;
}

const source = (title: string, body: string, eol: string) =>
  [
    'version: 1',
    'meta:',
    `  title: ${title}`,
    'blocks:',
    '  - type: text',
    '    id: intro',
    `    text: ${body}`,
    '',
  ].join(eol);

const actor = { kind: 'agent' } as const;
const run = (root: string, args: Record<string, unknown>) =>
  createDocumentWorkspace({ root, actor }).run(args);

async function ok(root: string, args: Record<string, unknown>) {
  const answer = await run(root, args);
  if (!answer.ok) throw new Error(`${String(args.action)}: ${answer.message}`);
  return answer as Extract<DocAnswer, { ok: true }> & Record<string, any>;
}

/** Every file under `root` with its bytes. */
const tree = (root: string) =>
  (readdirSync(root, { recursive: true, withFileTypes: true }) as NodeFs.Dirent[])
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return `${path.slice(root.length)} ${entry.isFile() ? readFileSync(path, 'utf8') : '/'}`;
    })
    .sort();

const edit = [{ op: 'replace', path: '/blocks/@intro/text', value: 'Changed' }];

/** At revision 0 every change is refused for the folder, whatever base was sent. */
async function refusedAtZero(root: string, documentId: string) {
  for (const change of [
    { action: 'patch', ops: edit, baseRevision: 1 },
    { action: 'patch', ops: edit },
    { action: 'patch', spec: { version: 1, meta: { title: 'N' }, blocks: [] } },
    { action: 'restore', baseRevision: 0, confirm: true },
    { action: 'restore', revision: 1 },
    { action: 'undo' },
  ]) {
    const answer = await run(root, { documentId, ...change });
    expect(answer).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    const message = answer.ok ? '' : answer.message;
    expect(message).toMatch(/folder is not writable; nothing was written\. Make/u);
    expect(message).not.toMatch(/baseRevision 0|1 to 0|head is 0/u);
  }
}

async function refusedChanges(root: string, documentId: string, base: number) {
  for (const change of [
    { action: 'patch', ops: edit, baseRevision: base },
    { action: 'patch', ops: edit, baseRevision: base, idempotencyKey: 'k' },
    { action: 'restore', revision: base || 1, baseRevision: base, confirm: true },
    { action: 'undo', baseRevision: base, confirm: true },
  ]) {
    const answer = await run(root, { documentId, ...change });
    expect(answer).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    expect(answer.ok ? '' : answer.message).toMatch(/not writable; nothing was written\./u);
  }
  await expect(
    createFileDocumentStore({ root }).rename(documentId, 'renamed.yaml'),
  ).rejects.toMatchObject({
    code: 'PERMISSION_DENIED',
    message: expect.stringContaining('not writable; nothing was written'),
  });
}

/** Every read of a file that was never recorded, as `documentId`. */
async function readsUnrecorded(root: string, documentId: string, body: string) {
  const first = await ok(root, { action: 'get', documentId });
  expect(first).toMatchObject({
    document: { headRevision: 0 },
    revision: {
      revision: 0,
      unrecorded: true,
      summary: expect.stringContaining('not recorded yet: the folder cannot be written'),
    },
  });
  const id = first.document.documentId as string;
  // The same revision however it is asked for and however often.
  for (const documentIdOrPath of [documentId, id]) {
    const again = await ok(root, { action: 'get', documentId: documentIdOrPath });
    expect(again.revision).toEqual(first.revision);
  }
  const whole = await ok(root, { action: 'get', documentId, includeSpec: true, revision: 0 });
  expect(whole.spec).toMatchObject({ blocks: [{ text: body }] });
  const history = await ok(root, { action: 'history', documentId });
  expect(history.headRevision).toBe(0);
  expect(history.revisions[0]).toEqual(first.revision);

  // Docs Studio and `ak-render docs` read the store itself.
  const store = createFileDocumentStore({ root });
  const listed = await store.revisions(documentId, { limit: 1 });
  expect(listed.ok && listed.revisions[0]?.id).toBe(first.revision.id);
  const rest = await store.revisions(documentId, { before: first.revision.id });
  expect(rest.ok).toBe(true);
  const loaded = await store.load(documentId, { revision: first.revision.id });
  expect(loaded.ok && loaded.document.spec).toMatchObject({ blocks: [{ text: body }] });
  return first;
}

describe.each([
  ['LF', '\n'],
  ['CRLF', '\r\n'],
])('a never-opened file in a folder that cannot be written (%s)', (_name, eol) => {
  it.each([
    ['without .ak-docs', false],
    ['with a read-only .ak-docs', true],
  ])('is read and never written, %s', async (_case, held) => {
    const root = folder();
    writeFileSync(join(root, 'page.yaml'), source('Page', 'Body', eol));
    writeFileSync(join(root, 'deck.yaml'), `presentation: {}${eol}${source('Deck', 'Slide', eol)}`);
    mkdirSync(join(root, 'out'));
    if (held) mkdirSync(join(root, '.ak-docs'));
    const before = tree(root);
    denied.folders = [root, join(root, '.ak-docs')];

    const list = await ok(root, { action: 'list' });
    expect(list.documents).toMatchObject(
      ['deck.yaml', 'page.yaml'].map((path) => ({
        path,
        headRevision: 0,
        status: 'untracked',
        note: 'not recorded yet: the folder cannot be written',
      })),
    );
    for (const [path, body] of [
      ['page.yaml', 'Body'],
      ['deck.yaml', 'Slide'],
    ] as const) {
      await readsUnrecorded(root, path, body);
      const diff = await ok(root, { action: 'diff', documentId: path });
      expect(diff).toMatchObject({ from: 0, to: 0, blocks: [] });
      const copy = { action: 'export', documentId: path, confirm: true };
      const exported = await ok(root, { ...copy, out: `out/${path}.html` });
      expect(exported.revision).toBe(0);
      expect(await run(root, { ...copy, out: 'here.html' })).toMatchObject({
        ok: false,
        message: expect.stringContaining('permission denied: cannot write here.html'),
      });
      await refusedChanges(root, path, 0);
      await refusedAtZero(root, path);
    }
    rmSync(join(root, 'out', 'page.yaml.html'));
    rmSync(join(root, 'out', 'deck.yaml.html'));
    expect(tree(root)).toEqual(before);
  });

  it('works as usual once writable, and nothing based on the unrecorded read passes', async () => {
    const root = folder();
    const file = join(root, 'page.yaml');
    writeFileSync(file, source('Page', 'Body', eol));
    denied.folders = [root];
    const unrecorded = await ok(root, { action: 'get', documentId: 'page.yaml' });
    denied.folders = [];
    writeFileSync(file, source('Page', 'Elsewhere', eol));
    const stale = { action: 'patch', documentId: 'page.yaml', ops: edit };
    expect(await run(root, { ...stale, baseRevision: 0 })).toMatchObject({
      ok: false,
      code: 'DOC_BAD_REQUEST',
    });
    const store = createFileDocumentStore({ root });
    const id = unrecorded.document.documentId as string;
    expect(
      await store.save({
        id,
        spec: { version: 1, meta: { title: 'Page' }, blocks: [] },
        baseRevision: unrecorded.revision.id as string,
        actor,
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    const saved = await ok(root, { ...stale, baseRevision: 1 });
    expect(saved.document).toMatchObject({ documentId: id, headRevision: 2 });
    expect(readFileSync(file, 'utf8')).toContain(`text: Changed${eol}`);
  });
});

describe.each([
  ['LF', '\n'],
  ['CRLF', '\r\n'],
])('a file with history in a folder that cannot be written (%s)', (_name, eol) => {
  async function recorded() {
    const root = folder();
    const file = join(root, 'page.yaml');
    writeFileSync(file, source('Page', 'Body', eol));
    await ok(root, { action: 'get', documentId: 'page.yaml' });
    await ok(root, { action: 'patch', documentId: 'page.yaml', ops: edit, baseRevision: 1 });
    const lock = () => {
      denied.folders = [
        root,
        join(root, '.ak-docs'),
        join(root, '.ak-docs', 'page.yaml'),
        join(root, '.ak-docs', 'page.yaml', 'revisions'),
      ];
    };
    return { root, file, lock };
  }

  it('reads as recorded while the file is as it was', async () => {
    const { root, lock } = await recorded();
    const before = tree(root);
    lock();
    const got = await ok(root, { action: 'get', documentId: 'page.yaml' });
    expect(got.document.headRevision).toBe(2);
    expect(got.revision.unrecorded).toBeUndefined();
    const diff = await ok(root, { action: 'diff', documentId: 'page.yaml' });
    expect(diff).toMatchObject({ from: 1, to: 2 });
    await refusedChanges(root, 'page.yaml', 2);
    expect(tree(root)).toEqual(before);
  });

  it('keeps showing a save that was interrupted before it replaced the file', async () => {
    const { root, file, lock } = await recorded();
    const held = Buffer.from(source('Page', 'Body', eol));
    const { revision } = await ok(root, { action: 'get', documentId: 'page.yaml' });
    writeFileSync(file, held);
    writeFileSync(
      join(root, '.ak-docs', 'page.yaml', 'pending.json'),
      JSON.stringify({ revision: revision.id, before: fileSha(held) }),
    );
    const before = tree(root);
    lock();
    const got = await ok(root, { action: 'get', documentId: 'page.yaml' });
    expect(got.revision).toEqual(revision);
    expect(tree(root)).toEqual(before);
  });

  it('shows a changed file as it is, ahead of its records', async () => {
    const { root, file, lock } = await recorded();
    writeFileSync(file, source('Page', 'Outside', eol));
    utimesSync(file, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    const before = tree(root);
    lock();
    const first = await readsUnrecorded(root, 'page.yaml', 'Outside');
    expect(first.revision.at).toBe('2023-11-14T22:13:20.000Z');
    const history = await ok(root, { action: 'history', documentId: 'page.yaml' });
    expect(history.revisions.map((item: { revision: number }) => item.revision)).toEqual([0, 2, 1]);
    const paged = await ok(root, { action: 'history', documentId: 'page.yaml', limit: 2 });
    const next = await ok(root, {
      action: 'history',
      documentId: 'page.yaml',
      cursor: paged.nextCursor,
    });
    expect(next.revisions.map((item: { revision: number }) => item.revision)).toEqual([1]);
    const diff = await ok(root, { action: 'diff', documentId: 'page.yaml' });
    expect(diff).toMatchObject({ from: 2, to: 0, changedBlocks: ['intro'] });
    const old = await ok(root, { action: 'get', documentId: 'page.yaml', revision: 1 });
    expect(old.revision.revision).toBe(1);
    await refusedChanges(root, 'page.yaml', 0);
    await refusedAtZero(root, 'page.yaml');
    expect(tree(root)).toEqual(before);
  });

  it('reads and says so where only the folder of one document refuses', async () => {
    const root = folder();
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'page.yaml'), source('Page', 'Body', eol));
    denied.folders = [join(root, 'sub')];
    await readsUnrecorded(root, 'sub/page.yaml', 'Body');
    const answer = await run(root, {
      action: 'patch',
      documentId: 'sub/page.yaml',
      ops: edit,
      baseRevision: 0,
    });
    expect(answer).toMatchObject({
      ok: false,
      message: expect.stringContaining('nothing was written. Make the folder writable'),
    });
    expect(readdirSync(join(root, 'sub'))).toEqual(['page.yaml']);
  });

  it('still reports a damaged history as damaged', async () => {
    const { root, file, lock } = await recorded();
    const revisions = join(root, '.ak-docs', 'page.yaml', 'revisions');
    writeFileSync(join(revisions, readdirSync(revisions).sort()[1] as string), '{');
    writeFileSync(file, source('Page', 'Outside', eol));
    lock();
    expect(await run(root, { action: 'get', documentId: 'page.yaml' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('the revision history is damaged'),
    });
  });
});

it('is read by Docs Studio and `ak-render docs`, which write nothing', async () => {
  const root = folder();
  writeFileSync(join(root, 'page.yaml'), source('Page', 'Body', '\n'));
  const before = tree(root);
  denied.folders = [root];

  for (const command of [['list'], ['history', 'page.yaml']]) {
    let stdout = '';
    const io = {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: () => {},
    };
    expect(await cli(['docs', ...command, '--root', root, '--json'], io)).toBe(0);
    expect(stdout).toContain('page.yaml');
  }
  for (const command of [
    ['docs', 'list'],
    ['document', 'outline', 'page.yaml'],
    ['document', 'read', 'page.yaml', '--block', 'intro'],
  ]) {
    let printed = '';
    const collect = (text: string) => {
      printed += text;
    };
    expect(await cli([...command, '--root', root], { stdout: collect, stderr: collect })).toBe(0);
    expect([command, printed]).toEqual([
      command,
      expect.stringContaining('not recorded yet: the folder cannot be written'),
    ]);
  }

  const studio = await startDocsStudio({ root, editorCompiler: 'globalThis.compile=0' });
  try {
    const get = async (route: string) => {
      const response = await fetch(`${studio.url}${route}`);
      expect([route, response.status]).toEqual([route, 200]);
      return response.text();
    };
    const documents = JSON.parse(await get('api/documents')).documents;
    const [{ id }] = documents;
    const { revisions } = JSON.parse(await get(`api/history?id=${id}`));
    expect(revisions).toMatchObject([{ unrecorded: true }]);
    await get(`api/document?id=${id}`);
    await get(`api/diff?id=${id}&revision=${revisions[0].id}`);
    await get(`api/view?id=${id}&revision=${revisions[0].id}`);
    expect(await get(`api/export?id=${id}&path=page.yaml&kind=published`)).toContain('Body');
  } finally {
    await studio.close();
  }
  expect(tree(root)).toEqual(before);
});
