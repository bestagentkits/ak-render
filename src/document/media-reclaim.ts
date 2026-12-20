/**
 * Reclaim browser storage held by media that nothing uses any more.
 *
 * Drafts and snapshots store their media once, by content, in a shared asset
 * table (`local-history.ts`). When a draft is rewritten without an image, or
 * discarded, the image stays in that table. `reclaimMedia` removes exactly
 * the media that no draft record and no snapshot record of any document still
 * names, and nothing else:
 *
 * - It holds the media lock (`withMediaLock`) that every media writer holds
 *   while it stores media and adds the record naming them, so no tab can
 *   start referencing an asset between the scan and the delete.
 * - A record counts as a user whatever its state: an unreadable or corrupt
 *   record keeps every asset key that appears anywhere inside it. Named
 *   history is never pruned, and a record is never deleted here.
 * - It raises the media epoch before deleting, so every tab forgets its
 *   cache of stored media and writes an asset again if it needs it.
 * - Each asset is deleted on its own. A cleanup cut short (tab closed, a
 *   storage error) leaves only unused media behind, never fewer used ones;
 *   the next run finishes the job.
 *
 * It runs only where the lock covers every writer (`sharedLock`); without
 * Web Locks it refuses instead of guessing. Browser-safe: no Node built-ins.
 */

import { isPlainObject } from '../json.js';
import {
  type LocalBackend,
  MEDIA_EPOCH_KEY,
  storageFailure,
  withMediaLock,
} from './local-history.js';

export interface MediaUsage {
  /** Media files stored for drafts and snapshots. */
  files: number;
  /** Their size in characters of encoded data (about bytes for `data:` URIs and base64). */
  bytes: number;
  /** Of those, the files no draft and no snapshot names. */
  unusedFiles: number;
  unusedBytes: number;
  /** Records that keep media: drafts and snapshots of every document. */
  drafts: number;
  snapshots: number;
}

export type ReclaimResult =
  | {
      ok: true;
      /** Files and characters removed. */
      removed: number;
      freedBytes: number;
      /** What stays: every file a draft or snapshot uses. */
      kept: number;
      keptBytes: number;
    }
  | {
      ok: false;
      /** `NO_LOCK`: other tabs could be writing, so nothing was removed. */
      code: 'NO_LOCK' | 'STORAGE';
      message: string;
      reason?: 'quota' | 'blocked' | 'error';
      /** Removed before the failure; all of it was unused. */
      removed: number;
      freedBytes: number;
    };

const isBookkeeping = (key: string) => key.startsWith('~');

/** When the cleanup an editable page runs on open last finished, per origin. */
export const RECLAIM_AT_KEY = '~reclaimed-at';
/** The cleanup on open runs at most once in this interval for the whole origin. */
export const RECLAIM_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The asset key's encoded length (`a-<hash>-<length base 36>`), when it has one. */
function lengthFromKey(key: string): number | undefined {
  const match = /-([0-9a-z]+)$/u.exec(key);
  if (match === null || !key.startsWith('a-')) return undefined;
  const length = Number.parseInt(match[1] as string, 36);
  return Number.isFinite(length) ? length : undefined;
}

async function assetSizes(backend: LocalBackend): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  if (backend.keys !== undefined) {
    const keys = (await backend.keys('assets', '')).filter((key) => !isBookkeeping(key));
    const unknown: string[] = [];
    for (const key of keys) {
      const length = lengthFromKey(key);
      if (length === undefined) unknown.push(key);
      else sizes.set(key, length);
    }
    for (const key of unknown) sizes.set(key, sizeOf(await backend.get('assets', key)));
    return sizes;
  }
  for (const { key, value } of await backend.list('assets', '')) {
    if (!isBookkeeping(key)) sizes.set(key, sizeOf(value));
  }
  return sizes;
}

function sizeOf(value: unknown): number {
  return isPlainObject(value) && typeof value.data === 'string' ? value.data.length : 0;
}

/**
 * Every asset key a stored record names. The whole record is searched, not
 * only its `refs`, so a record that fails verification still protects its
 * media.
 */
async function referenced(
  backend: LocalBackend,
  assets: ReadonlySet<string>,
): Promise<{ used: Set<string>; drafts: number; snapshots: number }> {
  const used = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      if (assets.has(value)) used.add(value);
      // A corrupt record may hold a key inside a longer string (JSON kept as
      // text, a key with something glued to it): any embedded key counts.
      else if (value.includes('a-'))
        for (const key of assets) {
          if (!used.has(key) && value.includes(key)) used.add(key);
        }
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (value !== null && typeof value === 'object') {
      for (const child of Object.values(value)) visit(child);
    }
  };
  const drafts = await backend.list('drafts', '');
  for (const { value } of drafts) visit(value);
  const snapshots = await backend.list('snapshots', '');
  for (const { value } of snapshots) visit(value);
  return { used, drafts: drafts.length, snapshots: snapshots.length };
}

async function measure(backend: LocalBackend): Promise<{
  usage: MediaUsage;
  unused: Array<[string, number]>;
}> {
  const sizes = await assetSizes(backend);
  const { used, drafts, snapshots } = await referenced(backend, new Set(sizes.keys()));
  const unused = [...sizes].filter(([key]) => !used.has(key)).sort(([a], [b]) => (a < b ? -1 : 1));
  let bytes = 0;
  for (const size of sizes.values()) bytes += size;
  let unusedBytes = 0;
  for (const [, size] of unused) unusedBytes += size;
  return {
    usage: {
      files: sizes.size,
      bytes,
      unusedFiles: unused.length,
      unusedBytes,
      drafts,
      snapshots,
    },
    unused,
  };
}

/** How much storage media take, and how much of it nothing uses. Reads only. */
export function mediaUsage(backend: LocalBackend): Promise<MediaUsage> {
  return withMediaLock(backend, async () => (await measure(backend)).usage);
}

/**
 * Delete the media no draft and no snapshot names. Safe to run from any tab
 * at any time where `backend.sharedLock` holds; refuses with `NO_LOCK`
 * elsewhere. `onDeleted` is a test seam called after each removal.
 */
export async function reclaimMedia(
  backend: LocalBackend,
  options: { onDeleted?: (key: string) => void } = {},
): Promise<ReclaimResult> {
  if (backend.exclusive === undefined || backend.sharedLock !== true) {
    return {
      ok: false,
      code: 'NO_LOCK',
      message: 'this browser offers no lock shared by every tab',
      removed: 0,
      freedBytes: 0,
    };
  }
  let removed = 0;
  let freedBytes = 0;
  try {
    return await withMediaLock(backend, async () => {
      const { usage, unused } = await measure(backend);
      const kept = usage.files - usage.unusedFiles;
      const keptBytes = usage.bytes - usage.unusedBytes;
      if (unused.length === 0) return { ok: true, removed: 0, freedBytes: 0, kept, keptBytes };
      // Before any delete: every tab drops its cache of stored media.
      const epoch = await backend.get('assets', MEDIA_EPOCH_KEY);
      await backend.put('assets', MEDIA_EPOCH_KEY, typeof epoch === 'number' ? epoch + 1 : 1);
      for (const [key, size] of unused) {
        await backend.delete('assets', key);
        removed += 1;
        freedBytes += size;
        options.onDeleted?.(key);
      }
      return { ok: true, removed, freedBytes, kept, keptBytes };
    });
  } catch (error) {
    return {
      ok: false,
      code: 'STORAGE',
      message: error instanceof Error ? error.message : 'storage failed',
      reason: storageFailure(error),
      removed,
      freedBytes,
    };
  }
}

/**
 * The cleanup an editable page runs when it opens, at most once per
 * `RECLAIM_INTERVAL_MS` for the whole origin. Every open would otherwise scan
 * the drafts and snapshots of every document under the media lock, and the
 * autosave of other tabs waits for that lock. The time of the last finished
 * cleanup is kept with the media (`RECLAIM_AT_KEY`), so all tabs share it; a
 * cleanup that failed or was refused is not recorded, and a time in the future
 * (a clock set back) counts as due. `Free space` still runs `reclaimMedia`
 * whenever asked. Resolves to `null` when the cleanup was not due.
 */
export async function reclaimMediaIfDue(
  backend: LocalBackend,
  options: { now?: number; intervalMs?: number } = {},
): Promise<ReclaimResult | null> {
  const now = options.now ?? Date.now();
  const interval = options.intervalMs ?? RECLAIM_INTERVAL_MS;
  const last = await backend.get('assets', RECLAIM_AT_KEY);
  if (typeof last === 'number' && last <= now && now - last < interval) return null;
  const result = await reclaimMedia(backend);
  if (result.ok) await backend.put('assets', RECLAIM_AT_KEY, now);
  return result;
}
