import { describe, expect, it, vi } from 'vitest';
import {
  createDraftController,
  createMemoryBackend,
  createSnapshot,
  type DraftChannel,
  type DraftMessage,
  type DraftStatus,
  decodeDraft,
  diffSpecs,
  encodeDraft,
  exportHistory,
  extractAssets,
  importHistory,
  type LocalBackend,
  listSnapshots,
  loadSnapshot,
  readDraft,
  reclaimMedia,
  restoreSnapshot,
  scanDrafts,
  writeDraft,
} from '../../src/document/index.js';
import type { JsonValue } from '../../src/json.js';
import { assetDigest, contentAssetId, decodeBase64 } from '../../src/spec/embedded-assets.js';
import { specHash } from '../../src/spec/patch.js';
import { specHash as lightSpecHash } from '../../src/spec/spec-hash.js';

const IMAGE = `data:image/png;base64,${'iVBORw0KGgo'.repeat(40)}`;

function spec(text = 'First draft.', extra: JsonValue[] = []): JsonValue {
  return {
    version: 1,
    meta: { title: 'Notes', locale: 'en' },
    blocks: [
      { type: 'hero', id: 'hero', title: 'Notes' },
      {
        type: 'section',
        id: 'body',
        title: 'Body',
        blocks: [
          { type: 'text', id: 'intro', text },
          { type: 'image', id: 'photo', src: IMAGE, alt: 'A photo' },
        ],
      },
      ...extra,
    ],
  } as JsonValue;
}

const actor = { kind: 'person' as const };
const T0 = '2026-12-20T10:00:00.000Z';

/** A backend whose operations fail on demand. */
function failing(base: LocalBackend, fail: { name: string | null; on?: string }): LocalBackend {
  const guard = async (op: string) => {
    if (fail.name !== null && (fail.on === undefined || fail.on === op)) {
      const error = new Error(fail.name);
      error.name = fail.name;
      throw error;
    }
  };
  return {
    kind: 'memory',
    get: async (s, k) => {
      await guard('get');
      return base.get(s, k);
    },
    put: async (s, k, v) => {
      await guard('put');
      return base.put(s, k, v);
    },
    add: async (s, k, v) => {
      await guard('add');
      return base.add(s, k, v);
    },
    delete: async (s, k) => {
      await guard('delete');
      return base.delete(s, k);
    },
    list: async (s, p) => {
      await guard('list');
      return base.list(s, p);
    },
  };
}

function bus() {
  const listeners: Array<(message: DraftMessage) => void> = [];
  return (): DraftChannel => {
    let own: ((message: DraftMessage) => void) | null = null;
    return {
      post: (message) => {
        for (const listener of [...listeners]) if (listener !== own) listener(message);
      },
      listen: (handler) => {
        own = handler;
        listeners.push(handler);
      },
      close: () => {
        const index = own === null ? -1 : listeners.indexOf(own);
        if (index >= 0) listeners.splice(index, 1);
      },
    };
  };
}

describe('spec hash', () => {
  it('the light module hashes exactly like patch()', () => {
    expect(lightSpecHash(spec())).toBe(specHash(spec()));
  });
});

describe('diffSpecs after blocks come and go', () => {
  const page = (...ids: string[]) => ({
    version: 1,
    meta: { title: 'Order' },
    blocks: ids.map((id) => ({ type: 'text', id, text: id })),
  });

  it('does not call a block moved because another was added or removed above it', () => {
    expect(diffSpecs(page('a', 'b', 'c'), page('a', 'c')).blocks).toEqual([
      { id: 'b', type: 'text', kind: 'removed' },
    ]);
    expect(diffSpecs(page('a', 'c'), page('a', 'b', 'c')).blocks).toEqual([
      { id: 'b', type: 'text', kind: 'added' },
    ]);
  });
});

describe('diffSpecs', () => {
  it('matches blocks by id, not position', () => {
    const before = spec();
    const after = spec('Second draft.', [{ type: 'text', id: 'outro', text: 'Bye.' }]);
    const diff = diffSpecs(before, after);
    expect(diff.same).toBe(false);
    expect(diff.blocks).toEqual([
      { id: 'intro', type: 'text', kind: 'changed', fields: ['text'] },
      { id: 'outro', type: 'text', kind: 'added' },
    ]);
  });

  it('reports a moved child once, and removed blocks last', () => {
    const before = spec() as { blocks: Array<{ blocks?: JsonValue[] }> };
    const after = structuredClone(before);
    const body = after.blocks[1] as { blocks: JsonValue[] };
    body.blocks.reverse();
    after.blocks.shift();
    const diff = diffSpecs(before, after);
    expect(diff.blocks).toEqual([
      { id: 'body', type: 'section', kind: 'changed', fields: ['blocks'] },
      { id: 'photo', type: 'image', kind: 'moved' },
      { id: 'intro', type: 'text', kind: 'moved' },
      { id: 'hero', type: 'hero', kind: 'removed' },
    ]);
  });

  it('a section changes only when its own fields change', () => {
    const diff = diffSpecs(spec(), spec('Edited.'));
    expect(diff.blocks.map((change) => change.id)).toEqual(['intro']);
  });

  it('reports document-level changes and sameness', () => {
    const after = structuredClone(spec()) as Record<string, JsonValue>;
    after.theme = 'paper';
    expect(diffSpecs(spec(), after).document).toEqual(['theme']);
    expect(diffSpecs(spec(), spec()).same).toBe(true);
  });
});

describe('drafts', () => {
  const page = { documentId: 'doc-a', location: '/home/me/notes.html', baseHash: specHash(spec()) };

  it('round-trips and rejects corrupt or torn records', () => {
    const draft = encodeDraft({ ...page, session: 's1', spec: spec('x'), savedAt: T0 });
    expect(decodeDraft(structuredClone(draft))).toEqual({ ok: true, draft });
    expect(decodeDraft({ ...draft, spec: spec('tampered') }).ok).toBe(false);
    expect(decodeDraft({ ...draft, checksum: 'c-0' }).ok).toBe(false);
    expect(decodeDraft({ ...draft, savedAt: undefined }).ok).toBe(false);
    expect(decodeDraft('not json').ok).toBe(false);
    expect(decodeDraft(null).ok).toBe(false);
  });

  it('classifies current, stale and other-copy drafts and keeps corrupt ones', async () => {
    const backend = createMemoryBackend();
    const put = (fields: Partial<typeof page> & { session: string; text: string; at: string }) => {
      const draft = encodeDraft({
        ...page,
        ...fields,
        spec: spec(fields.text),
        savedAt: fields.at,
      });
      return backend.put('drafts', draft.key, draft);
    };
    await put({ session: 's1', text: 'mine', at: '2026-12-20T10:00:01.000Z' });
    await put({
      session: 's2',
      text: 'old base',
      baseHash: 's-old',
      at: '2026-12-20T10:00:05.000Z',
    });
    // Same file name in another folder: a duplicate copy of the document.
    await put({ session: 's3', text: 'copy', location: '/tmp/notes.html', at: T0 });
    // A draft equal to the file holds no work.
    await put({ session: 's4', text: 'First draft.', at: T0 });
    await backend.put('drafts', 'doc-a|/home/me/notes.html|bad', { format: 'ak-draft/1' });
    // Another document with the same file name never shows up.
    const foreign = encodeDraft({
      ...page,
      documentId: 'doc-b',
      session: 's9',
      spec: spec('b'),
      savedAt: T0,
    });
    await backend.put('drafts', foreign.key, foreign);

    const scan = await scanDrafts(backend, page);
    expect(scan.drafts.map((found) => [found.draft.session, found.relation])).toEqual([
      ['s1', 'current'],
      ['s2', 'stale'],
      ['s3', 'other-copy'],
    ]);
    expect(scan.unreadable).toEqual(['doc-a|/home/me/notes.html|bad']);
    expect(await backend.get('drafts', 'doc-a|/home/me/notes.html|bad')).toBeDefined();
  });
});

describe('draft controller', () => {
  const base = {
    documentId: 'doc-a',
    location: '/notes.html',
    baseHash: specHash(spec()),
    clock: () => T0,
  };

  it('debounces writes about a second and reports pending then saved', async () => {
    vi.useFakeTimers();
    try {
      const backend = createMemoryBackend();
      const statuses: DraftStatus[] = [];
      const put = vi.spyOn(backend, 'put');
      const drafts = createDraftController({
        ...base,
        backend,
        session: 's1',
        onStatus: (status) => statuses.push(status),
      });
      drafts.change(spec('a'));
      drafts.change(spec('ab'));
      drafts.change(spec('abc'));
      expect(drafts.status().state).toBe('pending');
      await vi.advanceTimersByTimeAsync(999);
      expect(put).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(put).toHaveBeenCalledTimes(1);
      expect(drafts.status()).toMatchObject({ state: 'saved', savedAt: T0 });
      const stored = await readDraft(backend, await backend.get('drafts', drafts.key));
      expect(stored.ok && stored.draft.spec).toEqual(spec('abc'));
      // Undoing back to the file's content removes this tab's draft.
      drafts.change(spec());
      await drafts.flush();
      expect(await backend.get('drafts', drafts.key)).toBeUndefined();
      expect(drafts.status().state).toBe('clean');
      expect(statuses.some((status) => status.state === 'pending')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes changes that never pause after the longest wait', async () => {
    vi.useFakeTimers();
    try {
      const backend = createMemoryBackend();
      const put = vi.spyOn(backend, 'put');
      const drafts = createDraftController({ ...base, backend, session: 's1' });
      // A keystroke every 400 ms keeps restarting the one-second debounce.
      for (let i = 0; i < 8; i += 1) {
        drafts.change(spec('a'.repeat(i + 1)));
        await vi.advanceTimersByTimeAsync(400);
      }
      expect(put).toHaveBeenCalledTimes(1);
      const stored = await readDraft(backend, await backend.get('drafts', drafts.key));
      expect(stored.ok && stored.draft.spec).toEqual(spec('a'.repeat(8)));
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports quota errors and keeps the previous draft intact', async () => {
    const memory = createMemoryBackend();
    const fail = { name: null as string | null, on: 'put' };
    const drafts = createDraftController({
      ...base,
      backend: failing(memory, fail),
      session: 's1',
    });
    drafts.change(spec('kept'));
    await drafts.flush();
    fail.name = 'QuotaExceededError';
    drafts.change(spec('too big'));
    await drafts.flush();
    expect(drafts.status()).toMatchObject({ state: 'failed', reason: 'quota' });
    const stored = await readDraft(memory, await memory.get('drafts', drafts.key));
    expect(stored.ok && stored.draft.spec).toEqual(spec('kept'));
    // Storage recovers: the next change is written.
    fail.name = null;
    drafts.change(spec('recovered'));
    await drafts.flush();
    expect(drafts.status().state).toBe('saved');
  });

  it('rebases on a save: a draft equal to the saved file goes away', async () => {
    const backend = createMemoryBackend();
    const drafts = createDraftController({ ...base, backend, session: 's1' });
    drafts.change(spec('saved text'));
    await drafts.flush();
    expect(await backend.get('drafts', drafts.key)).toBeDefined();
    drafts.rebase(specHash(spec('saved text')));
    await drafts.flush();
    expect(await backend.get('drafts', drafts.key)).toBeUndefined();
    expect(drafts.status().state).toBe('clean');
  });

  it('says unavailable when storage is blocked and never claims a save', async () => {
    const drafts = createDraftController({ ...base, backend: null, session: 's1' });
    drafts.change(spec('x'));
    await drafts.flush();
    expect(drafts.status()).toMatchObject({ state: 'unavailable', reason: 'blocked' });
  });

  it('an interrupted write leaves the previous draft readable', async () => {
    const memory = createMemoryBackend();
    const fail = { name: null as string | null, on: 'put' };
    const drafts = createDraftController({
      ...base,
      backend: failing(memory, fail),
      session: 's1',
    });
    drafts.change(spec('one'));
    await drafts.flush();
    fail.name = 'AbortError';
    drafts.change(spec('two'));
    await drafts.flush();
    expect(drafts.status()).toMatchObject({ state: 'failed', reason: 'error' });
    const scan = await scanDrafts(memory, { ...base, session: 'other' });
    expect(scan.drafts[0]?.draft.spec).toEqual(spec('one'));
  });

  it('keeps one draft per tab and detects a second dirty tab', async () => {
    const backend = createMemoryBackend();
    const channel = bus();
    const one = createDraftController({ ...base, backend, session: 's1', channel: channel() });
    const two = createDraftController({ ...base, backend, session: 's2', channel: channel() });
    expect(one.status().otherTabs).toBe(1);
    expect(two.status().otherTabs).toBe(1);
    one.change(spec('tab one'));
    expect(one.status().conflict).toBe(false);
    two.change(spec('tab two'));
    await one.flush();
    await two.flush();
    expect(one.status().conflict).toBe(true);
    expect(two.status().conflict).toBe(true);
    const scan = await scanDrafts(backend, { ...base, session: 'fresh' });
    expect(scan.drafts.map((found) => found.draft.spec).sort()).toHaveLength(2);
    two.dispose();
    expect(one.status().otherTabs).toBe(0);
    expect(one.status().conflict).toBe(false);
  });

  it('drops an adopted draft only after this tab stored the same work', async () => {
    const backend = createMemoryBackend();
    const old = createDraftController({ ...base, backend, session: 'old' });
    old.change(spec('recover me'));
    await old.flush();
    const loaded = await stored(backend, old.key);
    const fail = { name: 'QuotaExceededError' as string | null, on: 'put' };
    const fresh = createDraftController({
      ...base,
      backend: {
        ...failing(backend, fail),
        ...(backend.deleteIf === undefined ? {} : { deleteIf: backend.deleteIf.bind(backend) }),
      },
      session: 'new',
      tabOpen: async () => false,
    });
    fresh.adopt(old.key, loaded);
    fresh.change(spec('recover me'));
    await fresh.flush();
    expect(await backend.get('drafts', old.key)).toBeDefined();
    fail.name = null;
    fresh.change(spec('recover me!'));
    await fresh.flush();
    expect(await backend.get('drafts', old.key)).toBeUndefined();
    expect(await backend.get('drafts', fresh.key)).toBeDefined();
  });

  async function stored(backend: LocalBackend, key: string) {
    const read = await readDraft(backend, await backend.get('drafts', key));
    if (!read.ok) throw new Error('no draft');
    return read.draft;
  }

  it.each([
    ['its tab wrote more since it was loaded', async () => false, true],
    ['its tab is still open', async () => true, false],
    ['nobody can tell whether its tab is open', async () => undefined, false],
    ['there is no way to ask', undefined, false],
  ])('keeps an adopted draft when %s', async (_why, tabOpen, typedMore) => {
    const backend = createMemoryBackend();
    const old = createDraftController({ ...base, backend, session: 'old' });
    old.change(spec('recover me'));
    await old.flush();
    const loaded = await stored(backend, old.key);
    if (typedMore) {
      old.change(spec('recover me, and this'));
      await old.flush();
    }
    const fresh = createDraftController({
      ...base,
      backend,
      session: 'new',
      ...(tabOpen === undefined ? {} : { tabOpen }),
    });
    fresh.adopt(old.key, loaded);
    fresh.change(spec('recover me'));
    await fresh.flush();
    expect(await backend.get('drafts', old.key)).toBeDefined();
    expect(await backend.get('drafts', fresh.key)).toBeDefined();
  });

  it('says saved only once the newest content is stored', async () => {
    const memory = createMemoryBackend();
    const gates: (() => void)[] = [];
    const backend: LocalBackend = {
      ...memory,
      put: async (store, key, value) => {
        if (store === 'drafts') await new Promise<void>((open) => gates.push(open));
        return memory.put(store, key, value);
      },
    };
    const drafts = createDraftController({ ...base, backend, session: 's1' });
    drafts.change(spec('one'));
    const first = drafts.flush();
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    drafts.change(spec('one two LASTWORDS'));
    const second = drafts.flush();
    gates[0]?.();
    await first;
    expect(drafts.status().state).toBe('pending');
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates[1]?.();
    await second;
    expect(drafts.status().state).toBe('saved');
  });

  it('writes its record again when it has gone', async () => {
    const backend = createMemoryBackend();
    const drafts = createDraftController({ ...base, backend, session: 's1' });
    drafts.change(spec('mine'));
    await drafts.flush();
    await backend.delete('drafts', drafts.key);
    await drafts.verify();
    expect(drafts.status().state).toBe('pending');
    await drafts.flush();
    expect(await backend.get('drafts', drafts.key)).toBeDefined();
  });
});

describe('snapshots', () => {
  const id = 'doc-a';

  it('stores immutable snapshots with parent, hash, actor and time, and dedupes media', async () => {
    const backend = createMemoryBackend();
    const first = await createSnapshot(backend, {
      documentId: id,
      baseRevision: null,
      spec: spec(),
      name: 'Draft 1',
      actor,
      at: T0,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.snapshot).toMatchObject({
      parent: null,
      hash: specHash(spec()),
      actor,
      at: T0,
      name: 'Draft 1',
    });
    const second = await createSnapshot(backend, {
      documentId: id,
      baseRevision: first.snapshot.id,
      spec: spec('Second.'),
      name: 'Draft 1',
      actor,
      at: '2026-12-20T10:05:00.000Z',
    });
    expect(second.ok && second.snapshot.parent).toBe(first.snapshot.id);
    // Same image in both: stored once.
    expect(await backend.list('assets', '')).toHaveLength(1);
    // The stored spec holds no media bytes.
    const raw = await backend.list('snapshots', `${id}|`);
    expect(JSON.stringify(raw)).not.toContain('iVBORw0KGgo');
    const list = await listSnapshots(backend, id);
    expect(list.snapshots.map((meta) => meta.name)).toEqual(['Draft 1', 'Draft 1']);
    expect(list.head?.id).toBe(second.ok ? second.snapshot.id : '');
  });

  it('refuses a stale base instead of overwriting, and writes nothing for equal content', async () => {
    const backend = createMemoryBackend();
    const first = await createSnapshot(backend, {
      documentId: id,
      baseRevision: null,
      spec: spec(),
      name: 'a',
      actor,
      at: T0,
    });
    const stale = await createSnapshot(backend, {
      documentId: id,
      baseRevision: null,
      spec: spec('b'),
      name: 'b',
      actor,
      at: T0,
    });
    expect(stale).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    const same = await createSnapshot(backend, {
      documentId: id,
      baseRevision: first.ok ? first.snapshot.id : null,
      spec: spec(),
      name: 'again',
      actor,
      at: T0,
    });
    expect(same).toMatchObject({ ok: true, unchanged: true });
    expect((await listSnapshots(backend, id)).snapshots).toHaveLength(1);
  });

  it('recovers media after the document deleted it', async () => {
    const backend = createMemoryBackend();
    const saved = await createSnapshot(backend, {
      documentId: id,
      baseRevision: null,
      spec: spec(),
      name: 'with photo',
      actor,
      at: T0,
    });
    if (!saved.ok) throw new Error('save failed');
    const loaded = await loadSnapshot(backend, id, saved.snapshot.id);
    expect(loaded.ok && loaded.spec).toEqual(spec());
  });

  it('reports a corrupt snapshot or missing media instead of loading it', async () => {
    const backend = createMemoryBackend();
    const saved = await createSnapshot(backend, {
      documentId: id,
      baseRevision: null,
      spec: spec(),
      name: 'x',
      actor,
      at: T0,
    });
    if (!saved.ok) throw new Error('save failed');
    const [asset] = await backend.list('assets', '');
    await backend.delete('assets', asset?.key ?? '');
    expect(await loadSnapshot(backend, id, saved.snapshot.id)).toMatchObject({
      ok: false,
      code: 'CORRUPT',
    });
    await backend.put('snapshots', `${id}|r-bad`, { format: 'ak-snapshot/1' });
    expect(await loadSnapshot(backend, id, 'r-bad')).toMatchObject({ ok: false, code: 'CORRUPT' });
    expect((await listSnapshots(backend, id)).unreadable).toEqual([`${id}|r-bad`]);
  });

  it('an interrupted snapshot write never leaves a snapshot without its media', async () => {
    const memory = createMemoryBackend();
    let adds = 0;
    const flaky: LocalBackend = {
      ...memory,
      add: async (store, key, value) => {
        adds += 1;
        if (store === 'snapshots') {
          const error = new Error('aborted');
          error.name = 'AbortError';
          throw error;
        }
        return memory.add(store, key, value);
      },
    };
    const result = await createSnapshot(flaky, {
      documentId: id,
      baseRevision: null,
      spec: spec(),
      name: 'x',
      actor,
      at: T0,
    });
    expect(result).toMatchObject({ ok: false, code: 'STORAGE' });
    expect(adds).toBe(2);
    expect((await listSnapshots(memory, id)).snapshots).toEqual([]);
  });

  it('reports quota errors on snapshot writes', async () => {
    const backend = failing(createMemoryBackend(), { name: 'QuotaExceededError', on: 'add' });
    const result = await createSnapshot(backend, {
      documentId: id,
      baseRevision: null,
      spec: spec(),
      name: 'x',
      actor,
      at: T0,
    });
    expect(result).toMatchObject({ ok: false, code: 'STORAGE', reason: 'quota' });
  });

  it('restore keeps unsaved work and appends a new revision', async () => {
    const backend = createMemoryBackend();
    const v1 = await createSnapshot(backend, {
      documentId: id,
      baseRevision: null,
      spec: spec('v1'),
      name: 'v1',
      actor,
      at: T0,
    });
    if (!v1.ok) throw new Error('save failed');
    const v2 = await createSnapshot(backend, {
      documentId: id,
      baseRevision: v1.snapshot.id,
      spec: spec('v2'),
      name: 'v2',
      actor,
      at: '2026-12-20T10:01:00.000Z',
    });
    if (!v2.ok) throw new Error('save failed');
    const restored = await restoreSnapshot(backend, {
      documentId: id,
      revision: v1.snapshot.id,
      current: spec('unsaved work'),
      actor,
      at: '2026-12-20T10:02:00.000Z',
      keptName: 'Before restore',
      restoredName: 'Restored v1',
    });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.spec).toEqual(spec('v1'));
    expect(restored.kept?.parent).toBe(v2.snapshot.id);
    expect(restored.restored?.parent).toBe(restored.kept?.id);
    expect(restored.restored?.hash).toBe(v1.snapshot.hash);
    const list = await listSnapshots(backend, id);
    expect(list.snapshots.map((meta) => meta.name)).toEqual([
      'Restored v1',
      'Before restore',
      'v2',
      'v1',
    ]);
    // Nothing was rewritten: the earlier snapshots still load as they were.
    const again = await loadSnapshot(backend, id, v2.snapshot.id);
    expect(again.ok && again.spec).toEqual(spec('v2'));
  });

  it('exports history with its media and imports only what verifies, never replacing', async () => {
    const source = createMemoryBackend();
    const v1 = await createSnapshot(source, {
      documentId: id,
      baseRevision: null,
      spec: spec('v1'),
      name: 'v1',
      actor,
      at: T0,
    });
    if (!v1.ok) throw new Error('save failed');
    await createSnapshot(source, {
      documentId: id,
      baseRevision: v1.snapshot.id,
      spec: spec('v2'),
      name: 'v2',
      actor,
      at: '2026-12-20T10:01:00.000Z',
    });
    const portable = await exportHistory(source, id);
    expect(portable.snapshots).toHaveLength(2);
    expect(Object.keys(portable.assets)).toHaveLength(1);

    const target = createMemoryBackend();
    expect(await importHistory(target, id, structuredClone(portable))).toEqual({
      imported: 2,
      existing: 0,
      rejected: 0,
    });
    const loaded = await loadSnapshot(target, id, v1.snapshot.id);
    expect(loaded.ok && loaded.spec).toEqual(spec('v1'));
    expect(await importHistory(target, id, portable)).toEqual({
      imported: 0,
      existing: 2,
      rejected: 0,
    });

    // Tampered content, swapped media or another document's history never land.
    const tampered = structuredClone(portable) as unknown as {
      snapshots: Array<{ spec: { blocks: unknown[] } }>;
      assets: Record<string, string>;
    };
    (tampered.snapshots[0] as { spec: { blocks: unknown[] } }).spec.blocks.pop();
    const [key] = Object.keys(tampered.assets);
    tampered.assets[key as string] = 'data:text/plain,swapped';
    const fresh = createMemoryBackend();
    expect(await importHistory(fresh, id, tampered)).toEqual({
      imported: 0,
      existing: 0,
      rejected: 2,
    });
    expect(await importHistory(fresh, 'doc-other', portable)).toEqual({
      imported: 0,
      existing: 0,
      rejected: 0,
    });
    expect((await listSnapshots(fresh, id)).snapshots).toEqual([]);
  });

  it('extracts assets by pointer, not by sentinel text', () => {
    const tricky = { a: { 'x/y': IMAGE }, b: 'ak-asset:looks-like-a-ref' } as JsonValue;
    const out = extractAssets(tricky);
    expect(out.refs.map((ref) => ref.pointer)).toEqual(['/a/x~1y']);
    expect(out.spec).toEqual({ a: { 'x/y': '' }, b: 'ak-asset:looks-like-a-ref' });
  });
});

/** Base64 with no `data:` prefix, as the root `assets` map stores it. */
const BASE64 = 'iVBORw0KGgoAAAANSUhEUgAA'.repeat(400);

function withAssets(text = 'First draft.', more: Record<string, JsonValue> = {}): JsonValue {
  return {
    version: 1,
    meta: { title: 'Notes', locale: 'en' },
    assets: {
      photo: { type: 'image/png', name: 'photo.png', data: BASE64 },
      ...more,
    },
    blocks: [
      { type: 'text', id: 'intro', text },
      { type: 'image', id: 'photo', src: 'asset:photo', alt: 'A photo' },
    ],
  } as JsonValue;
}

/** Counts writes per store. */
function counting(base: LocalBackend) {
  const writes = { drafts: 0, snapshots: 0, assets: 0, bytes: 0 };
  const backend: LocalBackend = {
    ...base,
    put: async (store, key, value) => {
      writes[store] += 1;
      writes.bytes += JSON.stringify(value).length;
      return base.put(store, key, value);
    },
    add: async (store, key, value) => {
      writes[store] += 1;
      writes.bytes += JSON.stringify(value).length;
      return base.add(store, key, value);
    },
  };
  return { backend, writes };
}

describe('media stored once, outside drafts and snapshots', () => {
  it('extracts the base64 of the root assets map as well as data: URIs', () => {
    const out = extractAssets({
      ...(withAssets() as Record<string, JsonValue>),
      cover: IMAGE,
      // Short values and other `data` fields stay inline.
      note: { data: BASE64 },
    } as JsonValue);
    expect(out.refs.map((ref) => ref.pointer).sort()).toEqual(['/assets/photo/data', '/cover']);
    expect(JSON.stringify(out.spec)).toContain('"note":{"data":"iVBOR');
  });

  it('snapshots of a spec with an assets map store its media once', async () => {
    const backend = createMemoryBackend();
    const first = await createSnapshot(backend, {
      documentId: 'doc-m',
      baseRevision: null,
      spec: withAssets(),
      name: 'one',
      actor,
      at: T0,
    });
    if (!first.ok) throw new Error('save failed');
    const second = await createSnapshot(backend, {
      documentId: 'doc-m',
      baseRevision: first.snapshot.id,
      spec: withAssets('Second.'),
      name: 'two',
      actor,
      at: '2026-12-20T10:01:00.000Z',
    });
    if (!second.ok) throw new Error('save failed');
    expect(await backend.list('assets', '')).toHaveLength(1);
    expect(JSON.stringify(await backend.list('snapshots', ''))).not.toContain(BASE64.slice(0, 64));
    // The block that used the media is deleted, then the snapshot brings it back.
    const loaded = await loadSnapshot(backend, 'doc-m', first.snapshot.id);
    expect(loaded.ok && loaded.spec).toEqual(withAssets());
  });

  it('a draft rewrite never copies the media again, in either form', async () => {
    const memory = createMemoryBackend();
    const { backend, writes } = counting(memory);
    const drafts = createDraftController({
      documentId: 'doc-m',
      location: '/notes.html',
      baseHash: specHash(withAssets()),
      clock: () => T0,
      backend,
      session: 's1',
    });
    const mixed = (text: string) =>
      ({ ...(withAssets(text) as Record<string, JsonValue>), cover: IMAGE }) as JsonValue;
    drafts.change(mixed('one'));
    await drafts.flush();
    expect(writes.assets).toBe(2);
    const afterFirst = writes.bytes;
    for (const text of ['two', 'three', 'four']) {
      drafts.change(mixed(text));
      await drafts.flush();
    }
    expect(writes.drafts).toBe(4);
    expect(writes.assets).toBe(2);
    // Each later write is the text around the media, not the media.
    expect((writes.bytes - afterFirst) / 3).toBeLessThan(BASE64.length / 4);
    const raw = JSON.stringify(await memory.get('drafts', drafts.key));
    expect(raw).not.toContain(BASE64.slice(0, 64));
    expect(raw).not.toContain('iVBORw0KGgo');
    // Recovery puts the media back and verifies the content hash.
    const scan = await scanDrafts(memory, {
      documentId: 'doc-m',
      location: '/notes.html',
      baseHash: specHash(withAssets()),
    });
    expect(scan.drafts[0]?.draft.spec).toEqual(mixed('four'));
  });

  it('keeps a file the editor embedded with its sha256 once, under any id, across snapshots', async () => {
    const sha256 = assetDigest(decodeBase64(BASE64));
    const id = contentAssetId('image', sha256);
    const entry = { type: 'image/png', name: 'photo.png', data: BASE64, sha256 };
    const page = (text: string, assets: Record<string, JsonValue>, blocks: JsonValue[]) =>
      ({
        version: 1,
        meta: { title: 'Notes', locale: 'en' },
        assets,
        blocks: [{ type: 'text', id: 'intro', text }, ...blocks],
      }) as JsonValue;
    const image = (block: string, asset: string) =>
      ({ type: 'image', id: block, src: `asset:${asset}`, alt: 'A photo' }) as JsonValue;
    const one = page('One.', { [id]: entry }, [image('photo', id)]);
    // The same bytes again, also under a hand-written id with no digest.
    const two = page(
      'Two.',
      { [id]: entry, copy: { type: 'image/png', name: 'copy.png', data: BASE64 } },
      [image('photo', id), image('again', 'copy')],
    );
    const backend = createMemoryBackend();
    const first = await createSnapshot(backend, {
      documentId: 'doc-h',
      baseRevision: null,
      spec: one,
      name: 'one',
      actor,
      at: T0,
    });
    if (!first.ok) throw new Error('save failed');
    const second = await createSnapshot(backend, {
      documentId: 'doc-h',
      baseRevision: first.snapshot.id,
      spec: two,
      name: 'two',
      actor,
      at: '2026-12-20T10:01:00.000Z',
    });
    if (!second.ok) throw new Error('save failed');
    expect(await backend.list('assets', '')).toHaveLength(1);
    expect(first.snapshot.assets).toEqual(second.snapshot.assets);
    const loadedOne = await loadSnapshot(backend, 'doc-h', first.snapshot.id);
    const loadedTwo = await loadSnapshot(backend, 'doc-h', second.snapshot.id);
    expect(loadedOne.ok && loadedOne.spec).toEqual(one);
    expect(loadedTwo.ok && loadedTwo.spec).toEqual(two);
    // The digest still describes the bytes that come back.
    const back = loadedTwo.ok
      ? (loadedTwo.spec as { assets: Record<string, { data: string }> })
      : null;
    expect(assetDigest(decodeBase64(back?.assets[id]?.data ?? ''))).toBe(sha256);
  });

  it('drafts and snapshots share one stored copy of the same media', async () => {
    const backend = createMemoryBackend();
    const drafts = createDraftController({
      documentId: 'doc-m',
      location: '/notes.html',
      baseHash: specHash(withAssets()),
      clock: () => T0,
      backend,
      session: 's1',
    });
    drafts.change(withAssets('draft'));
    await drafts.flush();
    await createSnapshot(backend, {
      documentId: 'doc-m',
      baseRevision: null,
      spec: withAssets('snap'),
      name: 'snap',
      actor,
      at: T0,
    });
    expect(await backend.list('assets', '')).toHaveLength(1);
  });

  it('a draft whose media is missing is reported, never loaded', async () => {
    const memory = createMemoryBackend();
    const drafts = createDraftController({
      documentId: 'doc-m',
      location: '/notes.html',
      baseHash: specHash(withAssets()),
      clock: () => T0,
      backend: memory,
      session: 's1',
    });
    drafts.change(withAssets('lost media'));
    await drafts.flush();
    for (const { key } of await memory.list('assets', '')) await memory.delete('assets', key);
    const scan = await scanDrafts(memory, {
      documentId: 'doc-m',
      location: '/notes.html',
      baseHash: specHash(withAssets()),
    });
    expect(scan.drafts).toEqual([]);
    expect(scan.unreadable).toEqual([drafts.key]);
    expect(await memory.get('drafts', drafts.key)).toBeDefined();
  });
});

describe('drafts with problems to fix', () => {
  it('keeps invalid content as a draft marked invalid, and recovery says so', async () => {
    const backend = createMemoryBackend();
    const statuses: DraftStatus[] = [];
    const drafts = createDraftController({
      documentId: 'doc-a',
      location: '/notes.html',
      baseHash: specHash(spec()),
      clock: () => T0,
      backend,
      session: 's1',
      onStatus: (status) => statuses.push(status),
    });
    drafts.change(spec(''), { invalid: true });
    await drafts.flush();
    expect(drafts.status()).toMatchObject({ state: 'saved', invalid: true });
    const scan = await scanDrafts(backend, {
      documentId: 'doc-a',
      location: '/notes.html',
      baseHash: specHash(spec()),
    });
    expect(scan.drafts[0]?.draft).toMatchObject({ invalid: true, spec: spec('') });
    // Fixed: the next write is no longer marked.
    drafts.change(spec('Fixed.'));
    await drafts.flush();
    expect(drafts.status().invalid).toBe(false);
    const fixed = await readDraft(backend, await backend.get('drafts', drafts.key));
    expect(fixed.ok && fixed.draft.invalid).toBe(false);
    // The mark is covered by the checksum: flipping it makes the record unreadable.
    const raw = (await backend.get('drafts', drafts.key)) as Record<string, JsonValue>;
    expect(decodeDraft({ ...raw, invalid: true }).ok).toBe(false);
  });
});

describe('concurrent snapshots', () => {
  const request = (text: string, at: string) => ({
    documentId: 'doc-r',
    baseRevision: null,
    spec: spec(text),
    name: text,
    actor,
    at,
  });

  it('two writers on one head: one wins, the other gets REVISION_CONFLICT', async () => {
    const backend = createMemoryBackend();
    const [a, b] = await Promise.all([
      createSnapshot(backend, request('tab one', T0)),
      createSnapshot(backend, request('tab two', '2026-12-20T10:00:01.000Z')),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    const refused = a.ok ? b : a;
    expect(!refused.ok && refused.code).toBe('REVISION_CONFLICT');
    const list = await listSnapshots(backend, 'doc-r');
    expect(list.heads).toHaveLength(1);
  });

  it('without a cross-tab lock a fork is detected and both branches stay listed', async () => {
    const { exclusive: _none, ...unlocked } = createMemoryBackend();
    const backend: LocalBackend = unlocked;
    const [a, b] = await Promise.all([
      createSnapshot(backend, request('tab one', T0)),
      createSnapshot(backend, request('tab two', '2026-12-20T10:00:01.000Z')),
    ]);
    expect(a.ok && b.ok).toBe(true);
    const list = await listSnapshots(backend, 'doc-r');
    expect(list.heads.map((meta) => meta.name)).toEqual(['tab two', 'tab one']);
    expect(list.head?.name).toBe('tab two');
    // Both branches load; nothing was lost.
    for (const meta of list.heads) {
      expect((await loadSnapshot(backend, 'doc-r', meta.id)).ok).toBe(true);
    }
  });
});

describe('media removed from outside while the page stays open', () => {
  const draftsOn = (backend: LocalBackend) =>
    createDraftController({
      documentId: 'doc-o',
      location: '/notes.html',
      baseHash: specHash(spec()),
      clock: () => T0,
      backend,
      session: 's1',
    });
  const snapshot = (backend: LocalBackend, content: JsonValue, baseRevision: string | null) =>
    createSnapshot(backend, {
      documentId: 'doc-o',
      baseRevision,
      spec: content,
      name: 'saved',
      actor,
      at: T0,
    });
  const clear = async (backend: LocalBackend, stores = ['assets'] as const) => {
    for (const store of stores as readonly ('drafts' | 'snapshots' | 'assets')[])
      for (const { key } of await backend.list(store, '')) await backend.delete(store, key);
  };
  const recovered = async (backend: LocalBackend) =>
    (await scanDrafts(backend, { documentId: 'doc-o', location: '/notes.html', baseHash: '' }))
      .drafts[0]?.draft.spec;
  const withoutKeys = ({ keys: _keys, ...rest }: LocalBackend): LocalBackend => rest;

  it.each([
    ['a backend that lists keys', (backend: LocalBackend) => backend],
    ['a backend without keys()', withoutKeys],
  ])('stores the media again for the next draft and snapshot on %s', async (_name, wrap) => {
    const backend = wrap(createMemoryBackend());
    const drafts = draftsOn(backend);
    drafts.change(spec('one'));
    await drafts.flush();
    const first = await snapshot(backend, spec('one'), null);
    if (!first.ok) throw new Error(first.message);

    await clear(backend);
    drafts.change(spec('two'));
    await drafts.flush();
    expect(await recovered(backend)).toEqual(spec('two'));

    await clear(backend);
    const second = await snapshot(backend, spec('three'), first.snapshot.id);
    if (!second.ok) throw new Error(second.message);
    expect(await loadSnapshot(backend, 'doc-o', second.snapshot.id)).toMatchObject({ ok: true });
  });

  it('puts the media back when the content is already the newest snapshot', async () => {
    const backend = createMemoryBackend();
    const first = await snapshot(backend, spec(), null);
    if (!first.ok) throw new Error(first.message);
    await clear(backend);
    const again = await snapshot(backend, spec(), first.snapshot.id);
    expect(again).toMatchObject({ ok: true, unchanged: true });
    expect(await loadSnapshot(backend, 'doc-o', first.snapshot.id)).toMatchObject({ ok: true });
  });

  it('saves complete records after the whole storage was cleared', async () => {
    const backend = createMemoryBackend();
    const first = await snapshot(backend, spec('one'), null);
    if (!first.ok) throw new Error(first.message);
    await clear(backend, ['drafts', 'snapshots', 'assets'] as never);
    const second = await snapshot(backend, spec('two'), null);
    if (!second.ok) throw new Error(second.message);
    expect(await loadSnapshot(backend, 'doc-o', second.snapshot.id)).toMatchObject({ ok: true });
  });

  it('does not read stored media back to rewrite a draft', async () => {
    const memory = createMemoryBackend();
    const read: string[] = [];
    const drafts = draftsOn({
      ...memory,
      get: async (store, key) => {
        if (store === 'assets' && !key.startsWith('~')) read.push(key);
        return memory.get(store, key);
      },
    });
    for (const text of ['one', 'two', 'three']) {
      drafts.change(spec(text));
      await drafts.flush();
    }
    expect(read).toHaveLength(1);
  });

  const restore = (backend: LocalBackend, revision: string, current: JsonValue) =>
    restoreSnapshot(backend, {
      documentId: 'doc-o',
      revision,
      current,
      actor,
      at: '2026-12-20T11:00:00.000Z',
      keptName: 'kept',
      restoredName: 'restored',
    });
  const plain = { version: 1, meta: { title: 'Notes', locale: 'en' }, blocks: [] } as JsonValue;

  it('keeps the open content loadable when a restore relies on the newest snapshot', async () => {
    const backend = createMemoryBackend();
    const first = await snapshot(backend, plain, null);
    if (!first.ok) throw new Error(first.message);
    const second = await snapshot(backend, spec(), first.snapshot.id);
    if (!second.ok) throw new Error(second.message);
    await clear(backend);
    expect(await restore(backend, first.snapshot.id, spec())).toMatchObject({ ok: true });
    expect(await loadSnapshot(backend, 'doc-o', second.snapshot.id)).toMatchObject({ ok: true });
  });

  it('restores the snapshot that equals the open content after its media were removed', async () => {
    const backend = createMemoryBackend();
    const first = await snapshot(backend, spec(), null);
    if (!first.ok) throw new Error(first.message);
    const second = await snapshot(backend, plain, first.snapshot.id);
    if (!second.ok) throw new Error(second.message);
    await clear(backend);
    expect(await restore(backend, first.snapshot.id, spec())).toMatchObject({
      ok: true,
      spec: spec(),
    });
    expect(await loadSnapshot(backend, 'doc-o', first.snapshot.id)).toMatchObject({ ok: true });
  });

  it('refuses a restore when the open content media cannot be stored again', async () => {
    const memory = createMemoryBackend();
    const fail = { full: false };
    const backend: LocalBackend = {
      ...memory,
      add: async (store, key, value) => {
        if (fail.full && store === 'assets')
          throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
        return memory.add(store, key, value);
      },
    };
    const first = await snapshot(backend, plain, null);
    if (!first.ok) throw new Error(first.message);
    const second = await snapshot(backend, spec(), first.snapshot.id);
    if (!second.ok) throw new Error(second.message);
    await clear(backend);
    fail.full = true;
    expect(await restore(backend, first.snapshot.id, spec())).toMatchObject({
      ok: false,
      code: 'STORAGE',
      reason: 'quota',
    });
    expect((await listSnapshots(backend, 'doc-o')).snapshots).toHaveLength(2);
  });

  const photos = (count: number) =>
    spec(
      'Many.',
      Array.from({ length: count }, (_, index) => ({
        type: 'image',
        id: `p${index}`,
        src: `${IMAGE}${index}`,
        alt: 'A photo',
      })) as JsonValue[],
    );
  const counting = (memory: LocalBackend) => {
    const calls = { keys: 0 };
    const backend: LocalBackend = {
      ...memory,
      keys: async (store, prefix) => {
        calls.keys += 1;
        return (await memory.keys?.(store, prefix)) ?? [];
      },
    };
    return { backend, calls };
  };

  it.each([2, 12])('lists the stored media a fixed number of times for %i files', async (count) => {
    const { backend, calls } = counting(createMemoryBackend());
    const drafts = draftsOn(backend);
    drafts.change(photos(count));
    await drafts.flush();
    calls.keys = 0;
    drafts.change({ ...(photos(count) as Record<string, JsonValue>), x: 1 });
    await drafts.flush();
    // Once to see what is stored, once after the record is written.
    expect(calls.keys).toBe(2);
  });

  const emptyAssets = async (backend: LocalBackend) => clear(backend);
  /** Media removed from outside just before the record naming them is written. */
  const removedBefore = (
    memory: LocalBackend,
    target: 'drafts' | 'snapshots',
    lost: { keep: boolean },
  ): LocalBackend => ({
    ...memory,
    put: async (store, key, value) => {
      if (store === target) await emptyAssets(memory);
      return memory.put(store, key, value);
    },
    add: async (store, key, value) => {
      if (store === target) await emptyAssets(memory);
      if (store === 'assets' && lost.keep && (await memory.list('drafts', '')).length > 0) return;
      return memory.add(store, key, value);
    },
  });
  const fields = (content: JsonValue) => ({
    documentId: 'doc-o',
    location: '/notes.html',
    session: 's1',
    baseHash: '',
    spec: content,
    savedAt: T0,
  });

  it('stores media removed while the draft record was written', async () => {
    const memory = createMemoryBackend();
    const record = await writeDraft(
      removedBefore(memory, 'drafts', { keep: false }),
      fields(spec()),
    );
    expect(await readDraft(memory, await memory.get('drafts', record.key))).toMatchObject({
      ok: true,
    });
  });

  it('reports a failed draft when the media cannot be kept', async () => {
    const memory = createMemoryBackend();
    const backend = removedBefore(memory, 'drafts', { keep: true });
    await expect(writeDraft(backend, fields(spec()))).rejects.toThrow('removed while saving');
  });

  it('stores media removed while the snapshot record was written', async () => {
    const memory = createMemoryBackend();
    const saved = await snapshot(removedBefore(memory, 'snapshots', { keep: false }), spec(), null);
    if (!saved.ok) throw new Error(saved.message);
    expect(await loadSnapshot(memory, 'doc-o', saved.snapshot.id)).toMatchObject({ ok: true });
  });

  it('stores media removed while an unchanged snapshot was repaired', async () => {
    const memory = createMemoryBackend();
    let armed = false;
    const backend: LocalBackend = {
      ...memory,
      keys: async (store, prefix) => {
        const found = (await memory.keys?.(store, prefix)) ?? [];
        if (armed) await emptyAssets(memory);
        armed = false;
        return found;
      },
    };
    const first = await snapshot(backend, spec(), null);
    if (!first.ok) throw new Error(first.message);
    armed = true;
    const again = await snapshot(backend, spec(), first.snapshot.id);
    expect(again).toMatchObject({ ok: true, unchanged: true });
    expect(await loadSnapshot(memory, 'doc-o', first.snapshot.id)).toMatchObject({ ok: true });
  });

  it('keeps imported media when a cleanup starts during the import', async () => {
    const source = createMemoryBackend();
    const saved = await snapshot(source, spec(), null);
    if (!saved.ok) throw new Error(saved.message);
    const history = await exportHistory(source, 'doc-o');
    const memory = createMemoryBackend();
    let cleanup: ReturnType<typeof reclaimMedia> | undefined;
    const backend: LocalBackend = {
      ...memory,
      add: async (store, key, value) => {
        await memory.add(store, key, value);
        if (store === 'assets' && cleanup === undefined) {
          cleanup = reclaimMedia(backend);
          // Long enough for a cleanup that nothing holds back to finish.
          await Promise.race([cleanup, new Promise((resolve) => setTimeout(resolve, 20))]);
        }
      },
    };
    expect(await importHistory(backend, 'doc-o', history)).toMatchObject({ imported: 1 });
    await cleanup;
    expect(await loadSnapshot(memory, 'doc-o', saved.snapshot.id)).toMatchObject({ ok: true });
  });
});
