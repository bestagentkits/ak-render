import { describe, expect, it } from 'vitest';
import {
  createMemoryBackend,
  createSnapshot,
  exportHistory,
  importHistory,
  type LocalBackend,
  listSnapshots,
  loadSnapshot,
  restoreSnapshot,
} from '../../src/document/index.js';
import type { JsonValue } from '../../src/json.js';

const IMAGE = `data:image/png;base64,${'iVBORw0KGgo'.repeat(40)}`;
const spec = (text = 'First.') =>
  ({
    version: 1,
    meta: { title: 'Notes', locale: 'en' },
    blocks: [
      { type: 'text', id: 'intro', text },
      { type: 'image', id: 'photo', src: IMAGE, alt: 'A photo' },
    ],
  }) as JsonValue;
const actor = { kind: 'person' as const };
const at = '2026-12-20T10:00:00.000Z';

const snapshot = async (backend: LocalBackend) => {
  const saved = await createSnapshot(backend, {
    documentId: 'doc-o',
    baseRevision: null,
    spec: spec(),
    name: 'saved',
    actor,
    at,
  });
  if (!saved.ok) throw new Error(saved.message);
  return saved.snapshot.id;
};

const emptyAssets = async (backend: LocalBackend) => {
  for (const { key } of await backend.list('assets', '')) await backend.delete('assets', key);
};

describe('restoring while storage cannot be read', () => {
  it('reports STORAGE instead of throwing', async () => {
    const memory = createMemoryBackend();
    const revision = await snapshot(memory);
    const closed = async (): Promise<never> => {
      throw new Error('the connection is closing');
    };
    const result = await restoreSnapshot(
      { ...memory, get: closed, list: closed, keys: closed },
      {
        documentId: 'doc-o',
        revision,
        current: spec('Open.'),
        actor,
        at,
        keptName: 'kept',
        restoredName: 'restored',
      },
    );
    expect(result).toMatchObject({ ok: false, code: 'STORAGE' });
  });
});

describe('media removed while a history was imported', () => {
  const exported = async () => {
    const source = createMemoryBackend();
    const id = await snapshot(source);
    return { id, history: await exportHistory(source, 'doc-o') };
  };
  /** Empties the media store right after the record is added; `keep` also drops new media. */
  const removedAfterRecord = (memory: LocalBackend, keep: boolean): LocalBackend => {
    let removed = false;
    return {
      ...memory,
      add: async (store, key, value) => {
        if (removed && keep && store === 'assets') return;
        await memory.add(store, key, value);
        if (store === 'snapshots') {
          await emptyAssets(memory);
          removed = true;
        }
      },
      put: async (store, key, value) => {
        if (removed && keep && store === 'assets') return;
        await memory.put(store, key, value);
      },
    };
  };

  it('stores the media again before counting the snapshot as imported', async () => {
    const { id, history } = await exported();
    const memory = createMemoryBackend();
    const result = await importHistory(removedAfterRecord(memory, false), 'doc-o', history);
    expect(result).toMatchObject({ imported: 1, rejected: 0 });
    expect(await loadSnapshot(memory, 'doc-o', id)).toMatchObject({ ok: true });
  });

  it('does not count it when the media cannot be kept, and a second import repairs it', async () => {
    const { id, history } = await exported();
    const memory = createMemoryBackend();
    const first = await importHistory(removedAfterRecord(memory, true), 'doc-o', history);
    expect(first).toMatchObject({ imported: 0, rejected: 1 });
    expect((await listSnapshots(memory, 'doc-o')).snapshots).toHaveLength(1);
    const second = await importHistory(memory, 'doc-o', history);
    expect(second).toMatchObject({ imported: 0, existing: 1, rejected: 0 });
    expect(await loadSnapshot(memory, 'doc-o', id)).toMatchObject({ ok: true });
  });
});
