import { describe, expect, it } from 'vitest';
import {
  createDraftController,
  createMemoryBackend,
  createSnapshot,
  type LocalBackend,
  loadSnapshot,
  mediaUsage,
  RECLAIM_AT_KEY,
  RECLAIM_INTERVAL_MS,
  readDraft,
  reclaimMedia,
  reclaimMediaIfDue,
  scanDrafts,
  writeDraft,
} from '../../src/document/index.js';
import type { JsonValue } from '../../src/json.js';
import { specHash } from '../../src/spec/spec-hash.js';

const actor = { kind: 'person' as const };
const T0 = '2026-12-20T10:00:00.000Z';
const T1 = '2026-12-20T10:01:00.000Z';

const image = (seed: string) => `data:image/png;base64,${seed.repeat(60)}`;
const RED = image('UkVE');
const BLUE = image('QkxVRQ');
const GREEN = image('R1JFRU4');

function page(text: string, images: string[]): JsonValue {
  return {
    version: 1,
    meta: { title: 'Notes', locale: 'en' },
    blocks: [
      { type: 'hero', id: 'hero', title: 'Notes' },
      { type: 'text', id: 'intro', text },
      ...images.map((src, index) => ({ type: 'image', id: `img${index}`, src, alt: 'Picture' })),
    ],
  } as JsonValue;
}

const BASE = page('File.', []);

const draftFields = (spec: JsonValue, session = 's1', documentId = 'doc-a') => ({
  documentId,
  location: '/notes.html',
  session,
  baseHash: specHash(BASE),
  spec,
  savedAt: T0,
});

/** Another tab on the same storage: its own realm caches, the same records and lock. */
function otherTab(base: LocalBackend): LocalBackend {
  return { ...base };
}

async function assetKeys(backend: LocalBackend): Promise<string[]> {
  return (await backend.list('assets', '')).map(({ key }) => key).filter((k) => !k.startsWith('~'));
}

describe('reclaiming media no draft or snapshot uses', () => {
  it('removes media a rewritten draft dropped and keeps what any record names', async () => {
    const backend = createMemoryBackend();
    await writeDraft(backend, draftFields(page('One.', [RED, BLUE])));
    await createSnapshot(backend, {
      documentId: 'doc-a',
      baseRevision: null,
      spec: page('Snap.', [RED]),
      name: 'With red',
      actor,
      at: T0,
    });
    // The draft is rewritten without either image: blue is used by nothing now.
    await writeDraft(backend, draftFields(page('Two.', [GREEN])));
    // Another document's draft keeps its own media.
    await writeDraft(backend, draftFields(page('Other.', [BLUE]), 's9', 'doc-b'));
    await writeDraft(backend, draftFields(page('Other.', []), 's9', 'doc-b'));

    const before = await mediaUsage(backend);
    expect(before).toMatchObject({ files: 3, unusedFiles: 1, drafts: 2, snapshots: 1 });
    expect(before.unusedBytes).toBe(BLUE.length);

    const result = await reclaimMedia(backend);
    expect(result).toEqual({
      ok: true,
      removed: 1,
      freedBytes: BLUE.length,
      kept: 2,
      keptBytes: RED.length + GREEN.length,
    });
    expect(await mediaUsage(backend)).toMatchObject({ files: 2, unusedFiles: 0 });
    // Running again finds nothing to do.
    expect(await reclaimMedia(backend)).toMatchObject({ ok: true, removed: 0 });
  });

  it('an old snapshot still restores its media after the draft and document dropped it', async () => {
    const backend = createMemoryBackend();
    const drafts = createDraftController({
      backend,
      documentId: 'doc-a',
      location: '/notes.html',
      session: 's1',
      baseHash: specHash(BASE),
      clock: () => T0,
    });
    drafts.change(page('With photo.', [RED]));
    await drafts.flush();
    const saved = await createSnapshot(backend, {
      documentId: 'doc-a',
      baseRevision: null,
      spec: page('With photo.', [RED]),
      name: 'Before removing the photo',
      actor,
      at: T0,
    });
    if (!saved.ok) throw new Error('snapshot failed');
    // The photo is deleted in the editor, then the draft is discarded.
    drafts.change(page('No photo.', []));
    await drafts.flush();
    await drafts.discard(drafts.key);

    expect(await reclaimMedia(backend)).toMatchObject({ ok: true, removed: 0, kept: 1 });
    const loaded = await loadSnapshot(backend, 'doc-a', saved.snapshot.id);
    expect(loaded.ok && loaded.spec).toEqual(page('With photo.', [RED]));
  });

  it('keeps media named by a record that fails verification', async () => {
    const backend = createMemoryBackend();
    const record = await writeDraft(backend, draftFields(page('One.', [RED])));
    // A torn record: its checksum no longer verifies, but it still names the media.
    await backend.put('drafts', record.key, { ...record, checksum: 'broken' });
    const scan = await scanDrafts(backend, {
      documentId: 'doc-a',
      location: '/notes.html',
      baseHash: specHash(BASE),
    });
    expect(scan.unreadable).toEqual([record.key]);
    expect(await reclaimMedia(backend)).toMatchObject({ ok: true, removed: 0, kept: 1 });
    expect(await assetKeys(backend)).toHaveLength(1);
  });

  it('keeps media whose key appears inside a string of a corrupt record', async () => {
    const backend = createMemoryBackend();
    const record = await writeDraft(backend, draftFields(page('One.', [RED, BLUE])));
    const [redKey, blueKey] = (await assetKeys(backend)).sort();
    // Corrupt records: one kept as JSON text, one with the key glued into a word.
    await backend.put('drafts', record.key, JSON.stringify(record));
    await backend.put('drafts', 'doc-b|/other.html|s9', `x${blueKey}y`);
    expect(await reclaimMedia(backend)).toMatchObject({ ok: true, removed: 0, kept: 2 });
    expect((await assetKeys(backend)).sort()).toEqual([redKey, blueKey]);
  });

  it('runs the cleanup on open at most once per interval for the origin', async () => {
    const backend = createMemoryBackend();
    await writeDraft(backend, draftFields(page('One.', [RED])));
    await writeDraft(backend, draftFields(page('Two.', [])));
    const now = Date.parse(T0);
    expect(await reclaimMediaIfDue(backend, { now })).toMatchObject({ ok: true, removed: 1 });
    expect(await backend.get('assets', RECLAIM_AT_KEY)).toBe(now);

    // Another tab, later the same day: not due, nothing scanned or removed.
    await writeDraft(backend, draftFields(page('Three.', [BLUE])));
    await writeDraft(backend, draftFields(page('Four.', [])));
    const tab = otherTab(backend);
    expect(await reclaimMediaIfDue(tab, { now: now + 60_000 })).toBeNull();
    expect(await assetKeys(backend)).toHaveLength(1);

    // Due again after the interval, and a time in the future counts as due.
    expect(await reclaimMediaIfDue(tab, { now: now + RECLAIM_INTERVAL_MS })).toMatchObject({
      ok: true,
      removed: 1,
    });
    await backend.put('assets', RECLAIM_AT_KEY, now + 10 * RECLAIM_INTERVAL_MS);
    expect(await reclaimMediaIfDue(tab, { now: now + RECLAIM_INTERVAL_MS + 1 })).toMatchObject({
      ok: true,
    });
  });

  it('a refused cleanup on open is not recorded, so the next open tries again', async () => {
    const memory = createMemoryBackend();
    const thisTabOnly: LocalBackend = { ...memory, sharedLock: false };
    expect(await reclaimMediaIfDue(thisTabOnly)).toMatchObject({ ok: false, code: 'NO_LOCK' });
    expect(await memory.get('assets', RECLAIM_AT_KEY)).toBeUndefined();
  });

  it('a cleanup that fails midway removes only unused media, and the next run finishes', async () => {
    const memory = createMemoryBackend();
    const drafts = { s1: page('Keep.', [RED]) };
    await writeDraft(memory, draftFields(page('Old.', [BLUE, GREEN, image('WUVMTE9X')])));
    await writeDraft(memory, draftFields(drafts.s1));
    const saved = await createSnapshot(memory, {
      documentId: 'doc-a',
      baseRevision: null,
      spec: page('Snap.', [GREEN]),
      name: 'Green',
      actor,
      at: T0,
    });
    if (!saved.ok) throw new Error('snapshot failed');

    let deletes = 0;
    const flaky: LocalBackend = {
      ...memory,
      async delete(store, key) {
        if (store === 'assets' && ++deletes === 2) {
          const error = new Error('disk went away');
          error.name = 'UnknownError';
          throw error;
        }
        return memory.delete(store, key);
      },
    };
    const failed = await reclaimMedia(flaky);
    expect(failed).toMatchObject({ ok: false, code: 'STORAGE', reason: 'blocked', removed: 1 });

    // Everything in use is intact.
    const draft = await readDraft(memory, await memory.get('drafts', 'doc-a|/notes.html|s1'));
    expect(draft.ok && draft.draft.spec).toEqual(drafts.s1);
    const loaded = await loadSnapshot(memory, 'doc-a', saved.snapshot.id);
    expect(loaded.ok && loaded.spec).toEqual(page('Snap.', [GREEN]));

    expect(await reclaimMedia(memory)).toMatchObject({ ok: true, removed: 1, kept: 2 });
    expect(await mediaUsage(memory)).toMatchObject({ files: 2, unusedFiles: 0 });
  });

  it('two tabs: a tab that believed media stored writes it again after another tab cleaned', async () => {
    const shared = createMemoryBackend();
    const tabA = otherTab(shared);
    const tabB = otherTab(shared);
    // Tab A stores the photo, then its draft drops it (an undo would bring it back).
    await writeDraft(tabA, draftFields(page('With photo.', [RED]), 'a'));
    await writeDraft(tabA, draftFields(page('No photo.', []), 'a'));
    // Tab B frees the space: the photo is unused now.
    expect(await reclaimMedia(tabB)).toMatchObject({ ok: true, removed: 1 });
    expect(await assetKeys(shared)).toEqual([]);
    // Tab A undoes the removal; its cache says the photo is stored, but the
    // epoch tells it otherwise, so the draft never names missing media.
    await writeDraft(tabA, draftFields(page('With photo.', [RED]), 'a'));
    const draft = await readDraft(shared, await shared.get('drafts', 'doc-a|/notes.html|a'));
    expect(draft.ok && draft.draft.spec).toEqual(page('With photo.', [RED]));
  });

  it('two tabs: cleanup and a draft write never interleave', async () => {
    const shared = createMemoryBackend();
    const tabA = otherTab(shared);
    const tabB = otherTab(shared);
    await writeDraft(tabA, draftFields(page('Start.', [RED]), 'a'));
    await writeDraft(tabA, draftFields(page('Start.', []), 'a'));
    // Both start at once: B's cleanup and A's write that names red again.
    const [cleaned] = await Promise.all([
      reclaimMedia(tabB),
      writeDraft(tabA, draftFields(page('Again.', [RED, BLUE]), 'a')),
      createSnapshot(tabA, {
        documentId: 'doc-a',
        baseRevision: null,
        spec: page('Snap.', [BLUE]),
        name: 'Blue',
        actor,
        at: T1,
      }),
    ]);
    expect(cleaned.ok).toBe(true);
    const draft = await readDraft(shared, await shared.get('drafts', 'doc-a|/notes.html|a'));
    expect(draft.ok && draft.draft.spec).toEqual(page('Again.', [RED, BLUE]));
    expect(await mediaUsage(shared)).toMatchObject({ files: 2, unusedFiles: 0 });
  });

  it('refuses where the lock does not hold other tabs, and removes nothing', async () => {
    const memory = createMemoryBackend();
    await writeDraft(memory, draftFields(page('One.', [RED])));
    await writeDraft(memory, draftFields(page('Two.', [])));
    const thisTabOnly: LocalBackend = { ...memory, sharedLock: false };
    expect(await reclaimMedia(thisTabOnly)).toMatchObject({ ok: false, code: 'NO_LOCK' });
    const { exclusive: _none, ...noLock } = memory;
    expect(await reclaimMedia(noLock as LocalBackend)).toMatchObject({ code: 'NO_LOCK' });
    expect(await assetKeys(memory)).toHaveLength(1);
  });
});
