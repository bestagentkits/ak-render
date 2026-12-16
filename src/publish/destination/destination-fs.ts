/**
 * Filesystem primitives the local destination backend and its served-folder
 * mirror share: whole-file reads and writes through a temporary file, a lock
 * file, and key resolution that never leaves its folder.
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** A lock older than this was left by a killed process and is broken. */
const STALE_LOCK_MS = 30_000;

/** A version file name: 16 hex digits, the start of the page's SHA-256. */
export const VERSION_FILE = /^[0-9a-f]{16}\.html$/u;

export const sha256Hex = (bytes: string | Buffer) =>
  createHash('sha256').update(bytes).digest('hex');

export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Write `body` to a new temporary file beside `path`, creating its folder. */
export function writeTemporary(path: string, body: string): string {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(temporary, body, { encoding: 'utf8', flag: 'wx' });
  return temporary;
}

/** Replace `path` with `body`; a reader sees the old file or the new one, never a mix. */
export function replaceAtomically(path: string, body: string): void {
  const temporary = writeTemporary(path, body);
  try {
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Take `<path>.lock`; the release function, or `undefined` while someone else holds it. */
export function acquireLock(path: string): (() => void) | undefined {
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  try {
    closeSync(openSync(lock, 'wx'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    try {
      if (Date.now() - statSync(lock).mtimeMs < STALE_LOCK_MS) return undefined;
      rmSync(lock, { force: true });
      closeSync(openSync(lock, 'wx'));
    } catch {
      return undefined;
    }
  }
  return () => rmSync(lock, { force: true });
}

/** `key` resolved inside `root`; a key that would leave it throws. */
export function inside(root: string, key: string): string {
  const target = resolve(root, key);
  const within = relative(root, target);
  if (within === '' || within.startsWith('..') || isAbsolute(within)) {
    throw new Error('key resolves outside the destination root');
  }
  return target;
}

/** The entries of `directory`, or none when it does not exist. */
export function names(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Whether `inner` is `outer` or inside it. */
export const nested = (outer: string, inner: string) =>
  inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : `${outer}${sep}`);
