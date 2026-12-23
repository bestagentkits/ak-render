/** Which browser drafts a document may be offered, and what a busy port says. */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runDocsCommand } from '../../src/cli-docs.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore, type FileDocumentStore } from '../../src/document/file-store.js';
import {
  createMemoryBackend,
  type LocalBackend,
  scanDrafts,
  writeDraft,
} from '../../src/document/local-history.js';
import { draftKeyFor, draftLocation, goneDocuments } from '../../src/studio/docs/docs-drafts.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-drafts-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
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
const actor = { kind: 'person' } as const;
async function made(path: string, text: string) {
  const store = createFileDocumentStore({ root });
  const result = await store.create({ path, actor, spec: spec(text) });
  if (!result.ok) throw new Error(result.message);
  return { store, id: result.document.id, hash: result.document.revision.hash };
}

/** A draft of the document `id`, typed on the content with hash `baseHash`. */
async function typed(
  backend: LocalBackend,
  store: FileDocumentStore,
  id: string,
  baseHash: string,
) {
  await writeDraft(backend, {
    documentId: await draftKeyFor(store, id),
    location: draftLocation(store.root, id),
    session: 'earlier',
    baseHash,
    spec: spec('typed words'),
    invalid: false,
    savedAt: '2026-01-01T00:00:00.000Z',
  });
}

/** What the page of `id` is offered. */
async function offered(
  backend: LocalBackend,
  store: FileDocumentStore,
  id: string,
  baseHash: string,
) {
  const scan = await scanDrafts(backend, {
    documentId: await draftKeyFor(store, id),
    location: draftLocation(store.root, id),
    baseHash,
    session: 'now',
    studio: { gone: await goneDocuments(store, id) },
  });
  return scan.drafts.map(({ relation, from }) => [relation, from]);
}

describe('a draft of another document', () => {
  it('is never offered while its file is on disk, however alike the two are', async () => {
    const one = await made('one.yaml', 'same');
    const two = await made('two.yaml', 'same');
    const backend = createMemoryBackend();
    await typed(backend, one.store, one.id, one.hash);
    expect(await offered(backend, two.store, two.id, two.hash)).toEqual([]);
    // A view of one file does not list the other, which is still there.
    const single = createFileDocumentStore({ root, only: ['two.yaml'] });
    expect(await offered(backend, single, two.id, two.hash)).toEqual([]);
  });

  it('is offered by name once its file is gone, to the same content only', async () => {
    const one = await made('one.yaml', 'same');
    const two = await made('two.yaml', 'same');
    const other = await made('other.yaml', 'else');
    const backend = createMemoryBackend();
    await typed(backend, one.store, one.id, one.hash);
    rmSync(join(root, 'one.yaml'));
    expect(await offered(backend, two.store, two.id, two.hash)).toEqual([['gone', 'one.yaml']]);
    expect(await offered(backend, other.store, other.id, other.hash)).toEqual([]);
    // Offering it moves nothing: the record is still the deleted document's.
    const key = await draftKeyFor(one.store, one.id);
    expect(await backend.list('drafts', `${key}|`)).toHaveLength(1);
    // Something else standing where the file was is not a file gone.
    mkdirSync(join(root, 'one.yaml'));
    expect(await offered(backend, two.store, two.id, two.hash)).toEqual([]);
  });

  it('is not taken across folders that reuse an id', async () => {
    const backend = createMemoryBackend();
    const stores: FileDocumentStore[] = [];
    for (const name of ['x', 'y']) {
      mkdirSync(join(root, name));
      const workspace = createDocumentWorkspace({ root: join(root, name), actor });
      await workspace.run({ action: 'create', documentId: 'report', spec: spec('same') });
      stores.push(createFileDocumentStore({ root: join(root, name) }));
    }
    const [x, y] = stores as [FileDocumentStore, FileDocumentStore];
    expect(await draftKeyFor(x, 'report')).not.toBe(await draftKeyFor(y, 'report'));
    const hash = (await x.list())[0]?.revision?.hash as string;
    await typed(backend, x, 'report', hash);
    expect(await offered(backend, y, 'report', hash)).toEqual([]);
  });

  it("kept at this place under an earlier history is this document's", async () => {
    const one = await made('one.yaml', 'one');
    const backend = createMemoryBackend();
    await writeDraft(backend, {
      documentId: 'doc-before-the-history-was-rebuilt',
      location: draftLocation(one.store.root, one.id),
      session: 'earlier',
      baseHash: one.hash,
      spec: spec('typed words'),
      invalid: false,
      savedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(await offered(backend, one.store, one.id, one.hash)).toEqual([['current', undefined]]);
  });
});

describe('a port in use', () => {
  it('suggests a particular free port, not a random one', async () => {
    const taken = createServer();
    await new Promise<void>((done) => taken.listen(0, '127.0.0.1', done));
    const { port } = taken.address() as { port: number };
    let text = '';
    const to = (more: string) => {
      text += more;
    };
    try {
      await runDocsCommand(['studio', root, '--port', String(port)], {
        stdout: to,
        stderr: to,
      } as never);
    } finally {
      taken.close();
    }
    const suggested = Number(/--port (\d+)/u.exec(text)?.[1]);
    expect(suggested).toBeGreaterThan(port);
  });
});
