/**
 * What parsing a file said, kept so that a listing need not parse it again.
 * It serves listings only: a write always reads and checks the bytes itself.
 */

import { statOf } from './file-store-fs.js';

/** Filesystem clocks are coarse: a change this close to a stamp may not move it. */
const RECENT_MS = 2000;
const ENTRIES = 4096;

/** What tells one state of a file from another; undefined while too new to tell. */
export function fileStamp(path: string): string | undefined {
  const found = statOf(path);
  if (found === undefined) return undefined;
  const modified = Number(found.mtimeMs);
  const changed = Number(found.ctimeMs);
  if (Date.now() - Math.max(modified, changed) < RECENT_MS) return undefined;
  return `${found.size}:${modified}:${changed}:${found.ino}`;
}

/**
 * One value per name, reused while its key is the same. An undefined key is
 * never reused nor kept. The oldest name goes when there are too many.
 */
export function createMemo<T>(limit = ENTRIES) {
  const kept = new Map<string, { key: string; value: T }>();
  return (name: string, key: string | undefined, compute: () => T): T => {
    const hit = kept.get(name);
    if (key !== undefined && hit?.key === key) return hit.value;
    const value = compute();
    kept.delete(name);
    if (key !== undefined) {
      kept.set(name, { key, value });
      if (kept.size > limit) kept.delete(kept.keys().next().value as string);
    }
    return value;
  };
}
