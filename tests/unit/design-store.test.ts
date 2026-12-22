// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into stored records.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  applyCommands,
  createDesignSession,
  type DesignDocument,
  discardDesignDraft,
  listRevisions,
  loadDesign,
  parseDesign,
  recoverDrafts,
  saveDesign,
  saveDraft,
  serializeDesign,
} from '../../src/design/index.js';
import {
  createLocalMutex,
  createMemoryBackend,
  type LocalBackend,
} from '../../src/document/local-history.js';
import { reclaimMedia } from '../../src/document/media-reclaim.js';
import { card } from './design-fixture.js';

const actor = { kind: 'person' as const };
const at = (n: number) => `2026-01-0${n}T00:00:00.000Z`;
const titled = (doc: DesignDocument, text: string) => {
  const result = applyCommands(doc, [{ type: 'set', id: 'title', props: { text, runs: null } }]);
  if (!result.ok) throw new Error(result.message);
  return result.document;
};
const save = (backend: LocalBackend, doc: DesignDocument, baseRevision: string | null, n: number) =>
  saveDesign(backend, doc, { baseRevision, actor, at: at(n) });
async function first(backend: LocalBackend, doc = card()) {
  const result = await save(backend, doc, null, 1);
  if (!result.ok) throw new Error(result.message);
  return result.revision;
}

describe('stored designs', () => {
  it('lets only one of two writers without a shared lock commit', async () => {
    const shared = createMemoryBackend();
    const tab = (): LocalBackend => ({
      ...shared,
      exclusive: createLocalMutex(),
      sharedLock: false,
    });
    const revision = await first(shared);
    const doc = card();
    const [a, b] = await Promise.all([
      save(tab(), titled(doc, 'a'), revision.id, 2),
      save(tab(), titled(doc, 'b'), revision.id, 3),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect([a, b].find((r) => !r.ok)).toMatchObject({ code: 'REVISION_CONFLICT' });
    expect((await listRevisions(shared, doc.id)).revisions).toHaveLength(2);
  });

  it('stores each asset once and keeps it through cleanup', async () => {
    const backend = createMemoryBackend();
    const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(4096, 7)]);
    const added = applyCommands(card(), [
      {
        type: 'setAsset',
        id: 'big',
        asset: {
          mime: 'image/png',
          sha256: createHash('sha256').update(bytes).digest('hex'),
          size: bytes.length,
          data: bytes.toString('base64'),
        },
      },
    ]);
    if (!added.ok) throw new Error(added.message);
    const one = await first(backend, added.document);
    await save(backend, titled(added.document, 'two'), one.id, 2);
    expect((await backend.list('assets', 'a-')).length).toBe(1);
    const stored = await backend.list('snapshots', '');
    expect(JSON.stringify(stored)).not.toContain(bytes.toString('base64').slice(0, 64));
    await reclaimMedia(backend);
    const loaded = await loadDesign(backend, added.document.id, one.id);
    expect(loaded.ok && serializeDesign(loaded.document)).toBe(serializeDesign(added.document));
  });

  it('reports a corrupt commit record and skips a corrupt row', async () => {
    const backend = createMemoryBackend();
    const doc = card();
    await first(backend);
    await backend.put('snapshots', `akdesign-next|${doc.id}|zzz`, null);
    const listed = await listRevisions(backend, doc.id);
    expect([listed.revisions.length, listed.corrupt.length]).toEqual([1, 1]);
    // Without the cache the chain is walked, and its first record is damaged.
    for (const record of ['nonsense', {}]) {
      await backend.delete('snapshots', `akdesign-head|${doc.id}`);
      await backend.put('snapshots', `akdesign-next|${doc.id}|~`, record);
      expect(await loadDesign(backend, doc.id)).toMatchObject({ code: 'CORRUPT' });
      expect(await save(backend, titled(doc, 'x'), null, 2)).toMatchObject({ code: 'CORRUPT' });
    }
  });

  it('does not list a save that was interrupted before it committed', async () => {
    const backend = createMemoryBackend();
    const failing: LocalBackend = {
      ...backend,
      add: async () => {
        throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      },
    };
    const doc = card();
    expect(await save(failing, doc, null, 1)).toMatchObject({ code: 'STORAGE', reason: 'quota' });
    expect((await listRevisions(backend, doc.id)).revisions).toEqual([]);
    expect(await loadDesign(backend, doc.id)).toMatchObject({ code: 'NOT_FOUND' });
    expect((await save(backend, doc, null, 2)).ok).toBe(true);
  });

  it('finds a committed save whose head pointer was not written', async () => {
    const backend = createMemoryBackend();
    const revision = await first(backend);
    const dropping: LocalBackend = {
      ...backend,
      put: async (store, key, value) => {
        if (key.startsWith('akdesign-head')) throw new Error('tab closed');
        await backend.put(store, key, value);
      },
    };
    const next = titled(card(), 'committed');
    const saved = await save(dropping, next, revision.id, 2);
    expect(saved.ok).toBe(true);
    const loaded = await loadDesign(backend, next.id);
    expect(loaded.ok && loaded.revision.id).toBe(saved.ok && saved.revision.id);
    const retry = await save(backend, next, revision.id, 2);
    expect(retry.ok).toBe(true);
  });
});

describe('history bytes and ownership', () => {
  it('undoes to the same bytes when tokens or assets were empty', () => {
    const parsed = parseDesign(
      JSON.stringify({
        format: 'akdesign',
        version: 1,
        id: 'e',
        children: [],
        nodes: {},
        tokens: {},
        assets: {},
      }),
    );
    if (!parsed.ok) throw new Error('fixture');
    for (const initial of [parsed.document, { ...parsed.document, tokens: {}, assets: {} }]) {
      const session = createDesignSession(initial);
      const bytes = serializeDesign(session.document);
      session.apply([{ type: 'setName', name: 'n' }]);
      session.undo();
      expect(serializeDesign(session.document)).toBe(bytes);
    }
  });

  it('leaves no step for a drag that ends where it began, and keeps redo', () => {
    const session = createDesignSession(card());
    session.apply([{ type: 'setName', name: 'n' }]);
    session.undo();
    for (const x of [5, 9, 0])
      session.apply([{ type: 'set', id: 'mark', props: { x } }], { gesture: 'g' });
    session.endGesture();
    expect([session.undoStack.length, session.redoStack.length]).toEqual([0, 1]);
  });

  it('does not share objects with the caller', () => {
    const initial = card() as any;
    const session = createDesignSession(initial);
    initial.nodes.title.x = 99;
    expect((session.document.nodes.title as any).x).toBe(0);
    const version = structuredClone(card()) as any;
    version.nodes.title.x = 7;
    session.restore(version);
    version.nodes.title.x = 99;
    expect((session.document.nodes.title as any).x).toBe(7);
  });

  it('reissues the id of a deleted copy, as documented', () => {
    const session = createDesignSession(card());
    session.apply([{ type: 'duplicate', id: 'mark' }]);
    session.apply([{ type: 'delete', id: 'mark-c1' }]);
    session.apply([{ type: 'duplicate', id: 'mark' }]);
    expect(session.document.nodes['mark-c1']).toBeDefined();
  });
});

describe('damaged records, retries and drafts', () => {
  const key = (doc: DesignDocument, revision: string) => `akdesign-revision|${doc.id}|${revision}`;

  it('repairs a damaged head revision instead of calling it saved', async () => {
    for (const damage of ['junk', 'deleted']) {
      const backend = createMemoryBackend();
      const doc = card();
      const head = await first(backend);
      if (damage === 'junk') await backend.put('snapshots', key(doc, head.id), { junk: 1 });
      else await backend.delete('snapshots', key(doc, head.id));
      expect(await loadDesign(backend, doc.id)).toMatchObject({ code: 'CORRUPT' });
      expect(await loadDesign(backend, doc.id, head.id)).toMatchObject({ code: 'CORRUPT' });
      expect(await loadDesign(backend, doc.id, 'never')).toMatchObject({ code: 'NOT_FOUND' });
      const saved = await save(backend, doc, head.id, 2);
      expect(saved, damage).toMatchObject({ ok: true, unchanged: false });
      expect((await loadDesign(backend, doc.id)).ok, damage).toBe(true);
    }
  });

  it('rebuilds a damaged head cache from the committed chain', async () => {
    for (const junk of ['x', null, {}]) {
      const backend = createMemoryBackend();
      const doc = card();
      const one = await first(backend);
      const two = await save(backend, titled(doc, 'two'), one.id, 2);
      if (!two.ok) throw new Error(two.message);
      await backend.put('snapshots', `akdesign-head|${doc.id}`, junk);
      expect(await loadDesign(backend, doc.id)).toMatchObject({ ok: true, revision: two.revision });
      expect(await backend.get('snapshots', `akdesign-head|${doc.id}`)).toEqual(two.revision);
      expect((await save(backend, titled(doc, 'three'), two.revision.id, 3)).ok).toBe(true);
    }
  });

  it('recognises a retry stamped with a new time', async () => {
    const backend = createMemoryBackend();
    const one = await first(backend);
    const next = titled(card(), 'next');
    const done = await save(backend, next, one.id, 2);
    const again = await save(backend, next, one.id, 3);
    expect(again).toMatchObject({ ok: true });
    expect(again.ok && done.ok && again.revision.id).toBe(done.ok && done.revision.id);
    expect(await save(backend, titled(card(), 'other'), one.id, 3)).toMatchObject({
      code: 'REVISION_CONFLICT',
    });
  });

  it('can discard a draft from another copy, freeing its media', async () => {
    const backend = createMemoryBackend();
    const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(4096, 9)]);
    const added = applyCommands(card(), [
      {
        type: 'setAsset',
        id: 'big',
        asset: {
          mime: 'image/png',
          sha256: createHash('sha256').update(bytes).digest('hex'),
          size: bytes.length,
          data: bytes.toString('base64'),
        },
      },
    ]);
    if (!added.ok) throw new Error(added.message);
    const base = card();
    await saveDraft(backend, added.document, {
      session: 's1',
      location: '/a',
      base,
      savedAt: at(1),
    });
    const here = { location: '/b', session: 's2' };
    const [draft] = (await recoverDrafts(backend, base, here)).drafts;
    expect(await discardDesignDraft(backend, draft?.key as string, draft?.hash)).toEqual({
      ok: true,
    });
    expect((await recoverDrafts(backend, base, here)).drafts).toEqual([]);
    expect((await reclaimMedia(backend)).removed).toBeGreaterThan(0);
    expect(await discardDesignDraft(backend, 'other|a|b')).toMatchObject({ ok: false });
  });

  it("clears the saving session's own draft, not newer work", async () => {
    const backend = createMemoryBackend();
    const base = card();
    const own = { session: 's1', location: '/a' };
    const draft = (n: number) =>
      saveDraft(backend, titled(base, `v${n}`), { ...own, base, savedAt: at(n) });
    const list = () => backend.list('drafts', '');
    await draft(1);
    const one = await saveDesign(backend, titled(base, 'v1'), {
      baseRevision: null,
      actor,
      at: at(2),
      draft: own,
    });
    expect(one.ok).toBe(true);
    expect(await list()).toHaveLength(0);
    await draft(5);
    await saveDesign(backend, titled(base, 'v2'), {
      baseRevision: one.ok ? one.revision.id : null,
      actor,
      at: at(3),
      draft: own,
    });
    expect(await list()).toHaveLength(1);
  });
});
