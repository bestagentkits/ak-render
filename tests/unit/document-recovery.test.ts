/**
 * What a writer is told and can do when a save cannot go as planned: a layout
 * that could not be kept is reported with where the old file went.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { createDocumentService } from '../../src/document/document-service.js';
import type { DocumentStore } from '../../src/document/document-types.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createMemoryDocumentStore } from '../../src/document/memory-store.js';

const ANCHORED = `version: 1
meta:
  title: Anchored # keep this note
blocks:
  - type: text
    id: first
    text: &shared Same words.
  - type: text
    id: second
    text: *shared
`;

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-recovery-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
  writeFileSync(join(root, 'notes.yaml'), ANCHORED);
});

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;

const call = (args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run({
    documentId: 'notes.yaml',
    ...args,
  });

const edit = (baseRevision: number, value: string) => ({
  action: 'patch',
  baseRevision,
  ops: [{ op: 'replace', path: '/blocks/@first/text', value }],
});

describe('a layout that cannot be kept', () => {
  it('is reported with the backup of the old file', async () => {
    const reply = await call(edit(1, 'New words.'));
    expect(reply).toMatchObject({ ok: true, layout: { preserved: false } });
    const { backup } = reply.layout;
    expect(backup).toMatch(/^\.ak-docs\/notes\.yaml\/backup\/[0-9a-f]{16}\.yaml$/u);
    expect(readFileSync(join(root, backup), 'utf8')).toBe(ANCHORED);
    expect(reply.layout.message).toContain(backup);
  });

  it('is warned about on the command line', async () => {
    let stderr = '';
    const code = await run(
      [
        'document',
        'patch',
        'notes.yaml',
        JSON.stringify(edit(1, 'x').ops),
        '--base',
        '1',
        '--root',
        root,
      ],
      {
        stdout: () => {},
        stderr: (text) => {
          stderr += text;
        },
      },
    );
    expect(code).toBe(0);
    expect(stderr).toMatch(/warning: .*\.ak-docs\/notes\.yaml\/backup\//u);
  });

  it('is not mentioned when the layout was kept', async () => {
    writeFileSync(
      join(root, 'notes.yaml'),
      ANCHORED.replace('&shared ', '').replace('*shared', 'Other.'),
    );
    const reply = await call(edit(1, 'New words.'));
    expect(reply.ok).toBe(true);
    expect(reply.layout).toBeUndefined();
  });
});

/** The memory store, also keeping each save's request key in its revision. */
function keyedStore(): DocumentStore {
  const inner = createMemoryDocumentStore();
  const keys = new Map<string, unknown>();
  return {
    load: (id, options) => inner.load(id, options),
    async save(request) {
      const saved = await inner.save(request);
      const { idempotency } = request as { idempotency?: unknown };
      if (saved.ok && !saved.unchanged && idempotency !== undefined) {
        keys.set(saved.document.revision.id, idempotency);
      }
      return saved;
    },
    async revisions(id, options) {
      const listed = await inner.revisions(id, options);
      if (!listed.ok) return listed;
      return {
        ok: true,
        revisions: listed.revisions.map((meta) => {
          const idempotency = keys.get(meta.id);
          return idempotency === undefined ? meta : { ...meta, idempotency };
        }),
      };
    },
  };
}

describe('a newest record that cannot be read', () => {
  it('is refused with the call that recovers, which needs confirm', async () => {
    const inner = createMemoryDocumentStore();
    const numbers = new Map<string, number>();
    let lost: string | undefined;
    const store: DocumentStore = {
      load: (id, options) => inner.load(id, options),
      save: (request) => inner.save(request),
      async revisions(id, options) {
        const listed = await inner.revisions(id, options);
        if (!listed.ok) return listed;
        return { ok: true, revisions: listed.revisions.filter((meta) => meta.id !== lost) };
      },
    };
    const service = createDocumentService({
      store,
      actor: { kind: 'agent' },
      sequences: async () => numbers,
      // Stands for the store's own recovery: the record is readable again.
      async recover(id) {
        lost = undefined;
        const loaded = await inner.load(id);
        return loaded.ok
          ? { ok: true, document: loaded.document, unchanged: true, diagnostics: [] }
          : loaded;
      },
    });
    const made = (await service.create({
      documentId: 'doc',
      spec: { version: 1, meta: { title: 'T' }, blocks: [{ type: 'text', id: 'a', text: 'A' }] },
    })) as Reply;
    numbers.set(made.revision.id, 1);
    const write = (baseRevision: number, value: string) =>
      service.patch({
        documentId: 'doc',
        baseRevision,
        ops: [{ op: 'replace', path: '/blocks/@a/text', value }],
      });
    const second = (await write(1, 'B')) as Reply;
    numbers.set(second.revision.id, 2);
    lost = second.revision.id;

    const refused = (await write(2, 'C')) as Reply;
    expect(refused).toMatchObject({
      code: 'DOC_REJECTED',
      next: { action: 'recover', documentId: 'doc', confirm: true },
    });
    const { action: _, confirm: __, ...target } = refused.next;
    expect(await service.recover(target)).toMatchObject({ code: 'DOC_FORBIDDEN' });
    expect(await service.recover(refused.next)).toMatchObject({
      ok: true,
      document: { headRevision: 2 },
    });
    expect(await write(2, 'C')).toMatchObject({ ok: true });
  });
});

describe('a retry whose key only the revision holds', () => {
  const add = {
    action: 'patch',
    documentId: 'doc',
    baseRevision: 1,
    idempotencyKey: 'add-once',
    ops: [{ op: 'add', path: '/blocks/-', value: { type: 'text', text: 'Added.' } }],
  };
  // A service per caller, as two processes: they share the store, not a log.
  const service = (store: DocumentStore) =>
    createDocumentService({ store, actor: { kind: 'agent' } });

  async function seeded(): Promise<DocumentStore> {
    const store = keyedStore();
    await service(store).create({
      documentId: 'doc',
      spec: { version: 1, meta: { title: 'T' }, blocks: [{ type: 'text', id: 'a', text: 'A' }] },
    });
    return store;
  }

  const blocks = async (store: DocumentStore) =>
    ((await service(store).get({ documentId: 'doc' })) as Reply).outline.length;

  it('replays for two identical calls made at once', async () => {
    const store = await seeded();
    const replies = await Promise.all([service(store).patch(add), service(store).patch(add)]);
    for (const reply of replies) {
      expect(reply).toMatchObject({ ok: true, document: { headRevision: 2 } });
    }
    expect(await blocks(store)).toBe(2);
  });

  it('replays after the first caller was lost, even once others wrote on', async () => {
    const store = await seeded();
    await service(store).patch(add);
    await service(store).patch({
      action: 'patch',
      documentId: 'doc',
      baseRevision: 2,
      ops: [{ op: 'replace', path: '/blocks/@a/text', value: 'Later.' }],
    });
    expect(await service(store).patch(add)).toMatchObject({
      ok: true,
      replay: true,
      revision: { revision: 2 },
    });
    expect(await blocks(store)).toBe(2);
  });

  it('refuses the same key with other content', async () => {
    const store = await seeded();
    await service(store).patch(add);
    expect(await service(store).patch({ ...add, summary: 'other' })).toMatchObject({
      code: 'DOC_BAD_REQUEST',
    });
    expect(await blocks(store)).toBe(2);
  });
});
