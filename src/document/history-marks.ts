/**
 * What a history remembers about who may own its file or name, kept beside it
 * so that no later scan or restart forgets:
 *
 * - `ambiguous`: more than one file held what this missing history last saw,
 *   so no file is ever taken for it again until its own file is back.
 * - `gone`: an exported copy that was seen without its file, so its name is
 *   free and what is found there later is judged as new.
 */

import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ownedDirectory, refused, statOf } from './file-store-fs.js';

export type HistoryMark = 'ambiguous' | 'gone';

export const RETIRED_DIR = 'retired';

export function marked(folder: string, mark: HistoryMark): boolean {
  return statOf(join(folder, mark)) !== undefined;
}

/** A mark that cannot be written is tried again by the next scan that sees why. */
export function setMark(folder: string, mark: HistoryMark): void {
  try {
    writeFileSync(join(folder, mark), '', { flag: 'wx' });
  } catch {
    // Already there, or a folder that cannot be written.
  }
}

export function clearMarks(folder: string, ...marks: HistoryMark[]): void {
  for (const mark of marks) {
    try {
      if (marked(folder, mark)) rmSync(join(folder, mark), { force: true });
    } catch {
      // As above.
    }
  }
}

/**
 * Move a history that lost its claim to its name out of the way, whole. It is
 * no longer listed, and nothing in it is deleted.
 */
export function retire(folder: string): void {
  const aside = join(dirname(folder), RETIRED_DIR);
  ownedDirectory(aside);
  let n = 1;
  // The number keeps the folder from ever reading as the history of a file.
  while (statOf(join(aside, `${basename(folder)}.${n}`)) !== undefined) n += 1;
  try {
    renameSync(folder, join(aside, `${basename(folder)}.${n}`));
  } catch (error) {
    throw refused(error, `cannot set aside the history of ${basename(folder)}`);
  }
}

/** The newest revision of a history, as far as ownership asks. */
interface Held {
  fileSha256: string;
  meta: { hash: string };
}

/**
 * Whether the file now at an exported copy's name is somebody else's than that
 * copy's history. `missing` are the newest revisions of the documents beside it
 * that have no file, and `holds` whether the file holds what one of them does.
 */
export function copyReleased<Head extends Held>(
  seenGone: boolean,
  sha: string,
  copy: Head,
  missing: readonly Head[],
  holds: (head: Head) => boolean,
): boolean {
  const untouched = sha === copy.fileSha256;
  const moved = missing.some((head) => head.fileSha256 === sha);
  // Never seen gone: the file has to be another document's and not the copy's.
  if (!seenGone) return !untouched && (moved || missing.some(holds));
  // The name was free. The copy put back as it was keeps its history, unless a
  // missing document holds the same.
  return !untouched || moved || missing.some((head) => head.meta.hash === copy.meta.hash);
}
