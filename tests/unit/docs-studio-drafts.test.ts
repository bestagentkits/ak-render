/** Which browser drafts a document may be offered, and what a busy port says. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runDocsCommand } from '../../src/cli-docs.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { draftKeyFor, draftLocation, draftsOf } from '../../src/studio/docs/docs-drafts.js';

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
const session = 'a'.repeat(32);
const oldHead = (id: string, baseHash: string) => ({
  key: `old-${id}`,
  documentId: 'doc-old',
  location: `/docs/${session}/page/${id}`,
  baseHash,
});

async function made(path: string, text: string) {
  const store = createFileDocumentStore({ root });
  const result = await store.create({ path, actor, spec: spec(text) });
  if (!result.ok) throw new Error(result.message);
  return { store, id: result.document.id, hash: result.document.revision.hash };
}

describe('drafts kept under an earlier key', () => {
  it('belong to the document they were made on and no other', async () => {
    const one = await made('one.yaml', 'one');
    const two = await made('two.yaml', 'two');
    const heads = [oldHead(one.id, one.hash)];
    expect([...(await draftsOf(one.store, one.id, heads))]).toEqual([`old-${one.id}`]);
    expect([...(await draftsOf(two.store, two.id, heads))]).toEqual([]);
    // The same id with a base this history never held is another document.
    expect([...(await draftsOf(one.store, one.id, [oldHead(one.id, two.hash)]))]).toEqual([]);
  });

  it('follow content to a new file only when nothing else is like it', async () => {
    const one = await made('one.yaml', 'same');
    mkdirSync(join(root, 'sub'));
    const text = readFileSync(join(root, 'one.yaml'), 'utf8');
    rmSync(join(root, 'one.yaml'));
    writeFileSync(join(root, 'sub/moved.yaml'), text);
    const moved = await one.store.find('sub/moved.yaml');
    const id = moved?.id as string;
    expect(id).not.toBe(one.id);
    await one.store.load(id);
    const head = {
      key: 'k',
      documentId: await draftKeyFor(one.store, one.id),
      location: draftLocation(one.store.root, one.id),
      baseHash: one.hash,
    };
    expect([...(await draftsOf(one.store, id, [head]))]).toEqual(['k']);
    writeFileSync(join(root, 'sub/twin.yaml'), text);
    expect([...(await draftsOf(one.store, id, [head]))]).toEqual([]);
  });

  it('keys two folders that reuse an id apart', async () => {
    const keys: string[] = [];
    for (const name of ['x', 'y']) {
      mkdirSync(join(root, name));
      const store = createFileDocumentStore({ root: join(root, name) });
      const workspace = createDocumentWorkspace({ root: join(root, name), actor });
      await workspace.run({ action: 'create', documentId: 'report', spec: spec(name) });
      keys.push(await draftKeyFor(store, 'report'));
    }
    expect(keys[0]).not.toBe(keys[1]);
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
