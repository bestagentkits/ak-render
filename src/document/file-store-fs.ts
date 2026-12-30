/**
 * Filesystem primitives of the file document store: path confinement, durable
 * atomic writes and the cross-process lock. Node only; nothing here may be
 * imported by a module the browser editor or the Worker bundle carries.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

export type FileStoreErrorCode =
  /** A path is absolute, hidden, a symlink or leaves the approved root. */
  | 'PATH_NOT_ALLOWED'
  /** The filesystem refused the read or write. */
  | 'PERMISSION_DENIED'
  /** Another process held the store lock for too long. */
  | 'LOCKED'
  /** A file already exists at the requested path. */
  | 'ALREADY_EXISTS'
  /** The root is missing or is not a folder. */
  | 'BAD_ROOT'
  /** A folder, a link or the like stands where a document's file was. */
  | 'FILE_BLOCKED'
  | 'IO_ERROR';

/** A failure of the environment rather than of the document (those are `StoreError`). */
export class FileStoreError extends Error {
  /** With `ALREADY_EXISTS`: a path only a deleted document's history still holds. */
  held?: string;
  /** With `PERMISSION_DENIED`: a write the folder kept refusing. */
  refusedWrite?: true;

  constructor(
    readonly code: FileStoreErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'FileStoreError';
  }
}

export function errnoOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/**
 * A filesystem failure as a `FileStoreError`. Node's own message names
 * absolute paths, so only its code is repeated; `what` names files relative
 * to the root.
 */
export function asStoreError(error: unknown, what: string): FileStoreError {
  if (error instanceof FileStoreError) return error;
  const code = errnoOf(error);
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new FileStoreError('PERMISSION_DENIED', `permission denied: ${what}`, { cause: error });
  }
  const why = code ?? (error instanceof Error ? error.message : String(error));
  return new FileStoreError(
    'IO_ERROR',
    `${what}: ${why}${code === 'EBUSY' ? '; another program is holding it, so try again' : ''}`,
    { cause: error },
  );
}

/** How long to wait before each further try of a write that was just refused. */
const AGAIN_MS = [5, 15, 40, 90];

const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * What the operation under way has learnt: the places that kept refusing, and
 * whether anything has been written since the last of them did.
 */
const operation = new AsyncLocalStorage<{ refusing: Set<string>; stuck: boolean }>();

/**
 * Run one operation, which waits out a lasting refusal only once: its later
 * writes there, and everywhere until one succeeds, are tried once. An
 * operation started inside another is part of it.
 */
export function oneOperation<T>(task: () => T): T {
  if (operation.getStore() !== undefined) return task();
  return operation.run({ refusing: new Set<string>(), stuck: false }, task);
}

/** What a refusal is taken to hold for: one document's history, or a folder. */
function placeOf(path: string): string {
  const parts = path.split(sep);
  const at = parts.lastIndexOf('.ak-docs');
  return at < 0 || parts.length <= at + 2 ? dirname(path) : parts.slice(0, at + 2).join(sep);
}

/**
 * Make a write, trying again while the refusal may pass by itself. One that
 * stays is the folder's settled answer.
 */
function persist(write: () => void, path: string): void {
  const place = placeOf(path);
  const patience = operation.getStore();
  for (let attempt = 0; ; attempt += 1) {
    try {
      write();
      if (patience !== undefined) patience.stuck = false;
      return;
    } catch (error) {
      const settled = patience?.stuck === true || patience?.refusing.has(place) === true;
      const wait = settled ? undefined : AGAIN_MS[attempt];
      if (wait === undefined || !passing(error)) {
        if (patience !== undefined && passing(error)) {
          patience.refusing.add(place);
          patience.stuck = true;
        }
        throw error;
      }
      Atomics.wait(pause, 0, 0, wait);
    }
  }
}

/** A failed write as a `FileStoreError`, told apart from a refused read. */
export function refused(error: unknown, what: string): FileStoreError {
  const failure = asStoreError(error, what);
  if (failure.code === 'PERMISSION_DENIED') failure.refusedWrite = true;
  return failure;
}

export function fileSha(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** `lstat`, or undefined when nothing is there. */
export function statOf(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (errnoOf(error) === 'ENOENT' || errnoOf(error) === 'ENOTDIR') return undefined;
    throw asStoreError(error, `cannot read ${basename(path)}`);
  }
}

export function resolveRoot(root: string): string {
  try {
    const real = realpathSync(resolve(root));
    if (!statSync(real).isDirectory()) {
      throw new FileStoreError('BAD_ROOT', `${root} is not a folder`);
    }
    return real;
  } catch (error) {
    if (error instanceof FileStoreError) throw error;
    const advice =
      errnoOf(error) === 'ENOENT'
        ? ': it does not exist. Create the folder, then run the command again.'
        : '';
    throw new FileStoreError('BAD_ROOT', `cannot open the folder ${root}${advice}`, {
      cause: error,
    });
  }
}

const SPEC_EXTENSION = /\.(?:ya?ml|json)$/iu;

/**
 * A document path relative to the root, with `/` separators. Absolute paths,
 * `..`, hidden or empty segments, backslashes and other extensions are refused.
 */
export function relativeDocumentPath(input: unknown): string {
  const refuse = (why: string): never => {
    throw new FileStoreError('PATH_NOT_ALLOWED', `${why}: ${JSON.stringify(input)}`);
  };
  if (typeof input !== 'string' || input === '' || input.length > 400) return refuse('bad path');
  if (input.includes('\0') || input.includes('\\') || isAbsolute(input)) return refuse('bad path');
  const segments = input.split('/').filter((segment) => segment !== '.');
  if (segments.some((segment) => segment === '' || segment.startsWith('.'))) {
    return refuse('paths may not leave the folder or name hidden files');
  }
  if (segments.some((segment) => segment === 'node_modules'))
    return refuse('not a document folder');
  const path = segments.join('/');
  if (!SPEC_EXTENSION.test(path)) return refuse('a document is a .yaml, .yml or .json file');
  return path;
}

/**
 * The absolute path of `path` under `root` (already real). Refuses a symlink
 * at the file and a parent folder that resolves outside the root. With
 * `makeParents`, missing folders are created one level at a time.
 */
export function confine(root: string, path: string, makeParents = false): string {
  const segments = path.split('/');
  let folder = root;
  for (const segment of segments.slice(0, -1)) {
    const next = join(folder, segment);
    const found = statOf(next);
    if (found === undefined) {
      if (!makeParents) return join(root, ...segments);
      try {
        mkdirSync(next);
      } catch (error) {
        if (errnoOf(error) !== 'EEXIST') throw refused(error, `cannot create ${segment}`);
      }
    } else if (found.isSymbolicLink() || !found.isDirectory()) {
      throw new FileStoreError('PATH_NOT_ALLOWED', `${path} passes through a link or a file`);
    }
    folder = next;
  }
  const parent = statOf(folder) === undefined ? folder : realpathSync(folder);
  if (parent !== root && !parent.startsWith(root + sep)) {
    throw new FileStoreError('PATH_NOT_ALLOWED', `${path} leaves the folder`);
  }
  const target = join(folder, segments.at(-1) as string);
  if (statOf(target)?.isSymbolicLink() === true) {
    throw new FileStoreError('PATH_NOT_ALLOWED', `${path} is a symbolic link`);
  }
  return target;
}

/** A directory the store owns, never through a link. */
export function ownedDirectory(path: string, patient = true): void {
  const found = statOf(path);
  if (found === undefined) {
    try {
      if (patient) persist(() => mkdirSync(path), path);
      else mkdirSync(path);
    } catch (error) {
      if (errnoOf(error) !== 'EEXIST') throw refused(error, `cannot create ${basename(path)}`);
    }
    return;
  }
  if (found.isSymbolicLink() || !found.isDirectory()) {
    throw new FileStoreError('PATH_NOT_ALLOWED', `${basename(path)} must be a real folder`);
  }
}

/** `ownedDirectory` for a caller that can wait without stopping the process. */
export async function ownedDirectoryInTurn(path: string): Promise<void> {
  const patience = operation.getStore();
  const place = placeOf(path);
  for (let attempt = 0; ; attempt += 1) {
    try {
      ownedDirectory(path, false);
      return;
    } catch (error) {
      const wait = AGAIN_MS[attempt];
      const again = error instanceof FileStoreError && error.refusedWrite && passing(error.cause);
      const settled = patience?.stuck === true || patience?.refusing.has(place) === true;
      if (wait === undefined || !again || settled) {
        if (patience !== undefined && again) {
          patience.refusing.add(place);
          patience.stuck = true;
        }
        throw error;
      }
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}

function syncDirectory(folder: string): void {
  // Makes the rename itself durable. Windows cannot open a folder this way.
  try {
    const descriptor = openSync(folder, 'r');
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  } catch {
    // The file is already synced; only the directory entry's durability is left to the OS.
  }
}

/**
 * Write a file so an interruption leaves the old content or the new, never
 * half: temporary file beside it, fsync, rename, fsync the folder. The mode
 * of an existing file is kept. `check` runs just before the rename; `label`
 * names the file in errors.
 */
export function atomicWrite(
  path: string,
  data: string | Uint8Array,
  check?: () => void,
  label = basename(path),
): void {
  const temporary = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  const once = () => {
    const mode = statOf(path)?.mode;
    const descriptor = openSync(temporary, 'wx', 0o644);
    try {
      if (mode !== undefined) fchmodSync(descriptor, Number(mode) & 0o7777);
      writeFileSync(descriptor, data, 'utf8');
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    check?.();
    renameSync(temporary, path);
  };
  try {
    persist(() => {
      try {
        once();
      } finally {
        try {
          rmSync(temporary, { force: true });
        } catch {
          // The write is made or has its own error; the next sweep clears this.
        }
      }
    }, path);
    syncDirectory(dirname(path));
  } catch (error) {
    if (error instanceof FileStoreError) throw error;
    if (errnoOf(error) === undefined) throw error;
    throw refused(error, `cannot write ${label}`);
  }
}

export interface LockOptions {
  /** A lock of another machine, or an unreadable one, is abandoned after this. */
  staleMs: number;
  /** Give up after waiting this long. */
  timeoutMs: number;
  /** Names the lock file in errors. */
  label?: string;
}

interface LockRecord {
  pid: number;
  host: string;
  at: number;
  token: string;
}

interface FoundLock {
  record?: LockRecord;
  /** Negative when the file is dated ahead of this clock. */
  age: number;
  /** Its time and content, to tell whether anything has changed. */
  mark: string;
}

/** When this waiter first saw each lock file as it still is, by its own clock. */
type Seen = Map<string, { mark: string; since: number }>;

function readLock(path: string): FoundLock | undefined {
  try {
    const { mtimeMs } = statSync(path);
    const age = Date.now() - mtimeMs;
    let text = '';
    try {
      text = readFileSync(path, 'utf8');
      const record = JSON.parse(text) as Partial<LockRecord> | null;
      // Anything but a lock record is unreadable, and so goes stale with age.
      if (typeof record?.pid === 'number' && typeof record.host === 'string') {
        return { record: record as LockRecord, age, mark: `${mtimeMs} ${text}` };
      }
    } catch {
      // Judged by age alone.
    }
    return { age, mark: `${mtimeMs} ${text}` };
  } catch {
    return undefined;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoOf(error) === 'EPERM';
  }
}

/**
 * Locks this process let go of whose file it could not remove. Its pid lives
 * on, so nothing else would tell them from a lock still held.
 */
const letGo = new Set<string>();

/** Remove the lock if it is still ours. False when it has to be tried again. */
function removeOwn(path: string, token: string): boolean {
  try {
    const record = JSON.parse(readFileSync(path, 'utf8')) as Partial<LockRecord> | null;
    // Broken and taken by another meanwhile; nothing of ours to remove.
    if (record?.token === token) unlinkSync(path);
    return true;
  } catch (error) {
    return errnoOf(error) === 'ENOENT' || error instanceof SyntaxError;
  }
}

/** Go on trying, for the sake of other processes, which see a live holder. */
function removeLater(path: string, token: string, until: number, wait: number): void {
  setTimeout(() => {
    if (removeOwn(path, token)) letGo.delete(token);
    else if (Date.now() < until) removeLater(path, token, until, Math.min(wait * 2, 5_000));
  }, wait).unref();
}

/**
 * Remove our own lock. An antivirus or indexer may hold the file for a moment
 * (`EPERM` or `EBUSY`, mostly on Windows), and leaving it would block every
 * writer while this process lives. Retries past the first moments run on their
 * own, for as long as others would wait before breaking the lock themselves.
 */
async function release(path: string, token: string, staleMs: number): Promise<void> {
  for (const wait of [0, 5, 20, 50, 100, 200]) {
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    if (removeOwn(path, token)) return;
  }
  letGo.add(token);
  removeLater(path, token, Date.now() + staleMs * 10, 250);
}

/** Remove a file of the lock's own; one that will not go is tried again later. */
function discard(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Held by someone for now. What is left behind goes stale.
  }
}

/**
 * A time ahead of this clock says nothing about how old a lock is: a shared
 * folder's clock may run ahead of its live holder's. Such a lock is abandoned
 * only once this waiter has watched it stay as it is for long enough.
 */
function isStale(path: string, found: FoundLock, staleMs: number, seen: Seen): boolean {
  const { record, age, mark } = found;
  if (record !== undefined && letGo.has(record.token)) return true;
  if (record === undefined || record.host !== hostname()) {
    if (age >= 0) return age > staleMs;
    const first = seen.get(path);
    if (first?.mark === mark) return performance.now() - first.since > staleMs;
    seen.set(path, { mark, since: performance.now() });
    return false;
  }
  // A dead owner's lock is abandoned at once. A live pid that has held it far
  // longer than any operation takes is a reused pid.
  return !alive(record.pid) || age > staleMs * 10;
}

/** Remove an abandoned lock; only one process may do it at a time. */
function breakLock(path: string, staleMs: number, seen: Seen): void {
  const guard = `${path}.break`;
  try {
    writeFileSync(guard, '', { flag: 'wx' });
  } catch {
    const held = readLock(guard);
    if (held !== undefined && isStale(guard, held, staleMs, seen)) discard(guard);
    return;
  }
  try {
    const found = readLock(path);
    if (found !== undefined && isStale(path, found, staleMs, seen)) discard(path);
  } finally {
    discard(guard);
  }
}

/** A waiter that has not shown itself for this long is passed over. */
const WAITER_QUIET_MS = 3_000;

/**
 * May this refusal pass by itself? Windows answers so for a name whose old file
 * is still being deleted, or is held open by an antivirus or indexer.
 */
function passing(error: unknown): boolean {
  return ['EPERM', 'EACCES', 'EBUSY'].includes(errnoOf(error) ?? '');
}

/**
 * The tickets of those waiting for `path`, oldest first. A ticket is a file a
 * waiter keeps fresh while it waits; one left by a killed process goes quiet,
 * is passed over, and is removed once no live waiter could be that old. One that
 * cannot be looked at counts as fresh for as long as a silent one would;
 * `refused` keeps since when, by this process's clock. The caller's `own` ticket
 * always counts: losing sight of it must not put the caller ahead of others.
 */
function waiting(
  path: string,
  abandonedMs: number,
  refused: Map<string, number>,
  own: string,
): string[] {
  const prefix = `${basename(path)}.wait-`;
  return readdirSync(dirname(path))
    .filter((name) => name.startsWith(prefix))
    .sort()
    .filter((name) => {
      if (name === own) return true;
      const ticket = join(dirname(path), name);
      let touched: number | bigint | undefined;
      try {
        touched = statOf(ticket)?.mtimeMs;
      } catch (error) {
        // Being removed by its owner, or held for a moment: still ahead for now.
        if (!passing((error as FileStoreError).cause)) throw error;
        const since = refused.get(name) ?? performance.now();
        refused.set(name, since);
        return performance.now() - since <= WAITER_QUIET_MS;
      }
      refused.delete(name);
      if (touched === undefined) return false;
      // Dated ahead of this clock, by a clock set back or a server's running
      // fast, is as quiet as dated long ago.
      const quiet = Math.abs(Date.now() - Number(touched));
      if (quiet > abandonedMs) discard(ticket);
      return quiet <= WAITER_QUIET_MS;
    });
}

/**
 * Take the lock in the order it was asked for. Polling alone lets a newcomer,
 * or the holder that just let go, overtake those who have waited longest.
 */
async function acquire(path: string, options: LockOptions, record: LockRecord): Promise<void> {
  const label = options.label ?? basename(path);
  const deadline = record.at + options.timeoutMs;
  const ticket = `${path}.wait-${String(record.at).padStart(13, '0')}-${record.token}`;
  const abandoned = Math.max(options.timeoutMs, WAITER_QUIET_MS) * 2;
  let queued = false;
  let firstRefused = 0;
  const seen: Seen = new Map();
  const refused = new Map<string, number>();
  try {
    for (;;) {
      let ahead: string[];
      try {
        ahead = waiting(path, abandoned, refused, basename(ticket));
      } catch (error) {
        throw asStoreError(error, `cannot lock ${label}`);
      }
      // With no ticket yet, anyone waiting came first.
      const place = queued ? Math.max(0, ahead.indexOf(basename(ticket))) : ahead.length;
      if (place === 0) {
        try {
          writeFileSync(path, JSON.stringify(record), { flag: 'wx' });
          return;
        } catch (error) {
          if (errnoOf(error) !== 'EEXIST' && !passing(error)) {
            throw asStoreError(error, `cannot lock ${label}`);
          }
        }
      }
      const found = readLock(path);
      if (found !== undefined && isStale(path, found, options.staleMs, seen)) {
        breakLock(path, options.staleMs, seen);
      }
      if (Date.now() > deadline) {
        throw new FileStoreError(
          'LOCKED',
          `another process is writing in this folder (lock ${label}); try again`,
        );
      }
      try {
        // Writing is what marks the ticket as fresh.
        writeFileSync(ticket, String(Date.now()));
        queued = true;
      } catch (error) {
        // The first ticket has a name of its own, so its refusal is the folder's.
        // One already there may be held for a moment, and is fresh for now.
        // A scanner can refuse even the first for a moment: try it again.
        const again = passing(error) ? AGAIN_MS[queued ? 0 : firstRefused++] : undefined;
        if (again === undefined) throw asStoreError(error, `cannot lock ${label}`);
        if (!queued) await new Promise((done) => setTimeout(done, again));
      }
      // The next in line looks often; those further back can look less.
      const wait = Math.min(2 + place * 4, 40) * (0.5 + Math.random());
      await new Promise((done) => setTimeout(done, wait));
    }
  } finally {
    // A throw from here would leave the lock just taken with no one to release it.
    if (queued) discard(ticket);
  }
}

/** Run `task` while holding the lock file at `path`, shared between processes. */
export async function withLock<T>(
  path: string,
  options: LockOptions,
  task: () => T | Promise<T>,
): Promise<T> {
  const record: LockRecord = {
    pid: process.pid,
    host: hostname(),
    at: Date.now(),
    token: randomBytes(8).toString('hex'),
  };
  await acquire(path, options, record);
  try {
    return await task();
  } finally {
    await release(path, record.token, options.staleMs);
  }
}
