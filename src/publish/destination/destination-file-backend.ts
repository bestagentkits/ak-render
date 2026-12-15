/**
 * The local filesystem destination backend: a durable, versioned export in a
 * folder that any static host can serve as-is.
 *
 * Two folders, never nested in each other:
 *
 *   store (private, never served; default a per-user state folder keyed by
 *   the served folder's real path, see `destination-store-location.ts`)
 *     <path>/_alias.json          which version the path serves, and to whom
 *     <path>/_v/<version>.html    immutable versions, named by content hash
 *     _keys/<digest>.json         idempotency records
 *
 *   served folder `<dir>` (only what public paths serve)
 *     <path>/index.html           the current version
 *     <path>/_v/<version>.html    kept versions, at their permalinks
 *
 * A private path writes nothing into the served folder, so syncing it to a
 * static host can never expose a private alias, version id or page. Going
 * public copies the public view in; going private or revoking removes it.
 *
 * The served folder is tied to one store by a store-id marker (see
 * `destination-served-marker.ts`). A store whose id the folder does not carry,
 * or a store meeting pages it did not write, is refused with STORE_MISMATCH
 * before its alias moves, and `mirror` never writes or deletes in such a folder.
 *
 * Every write goes to a temporary file first. A create-only write is a hard
 * link (it fails if the target exists), a compare-and-swap holds a lock file
 * and renames over the target, so an interrupted write leaves the previous file
 * whole. Keys are resolved inside their folder and refused otherwise.
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { claimServedFolder, isClaimed, servedFolderMismatch } from './destination-served-marker.js';
import { defaultStoreDir, storeDirProblem } from './destination-store-location.js';
import type {
  BackendPutOptions,
  DestinationBackend,
  DestinationPolicy,
} from './destination-types.js';

export { defaultStoreDir, storeDirProblem } from './destination-store-location.js';

/** A lock older than this was left by a killed process and is broken. */
const STALE_LOCK_MS = 30_000;

const etagOf = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function temporaryBeside(path: string): string {
  return join(dirname(path), `.${randomBytes(6).toString('hex')}.tmp`);
}

function writeTemporary(path: string, body: string): string {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = temporaryBeside(path);
  writeFileSync(temporary, body, { encoding: 'utf8', flag: 'wx' });
  return temporary;
}

function replaceAtomically(path: string, body: string): void {
  const temporary = writeTemporary(path, body);
  try {
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function acquireLock(path: string): (() => void) | undefined {
  const lock = `${path}.lock`;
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

const VERSION_FILE = /^[0-9a-f]{16}\.html$/u;

function inside(root: string, key: string): string {
  const target = resolve(root, key);
  const within = relative(root, target);
  if (within === '' || within.startsWith('..') || isAbsolute(within)) {
    throw new Error('key resolves outside the destination root');
  }
  return target;
}

function names(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

const nested = (outer: string, inner: string) =>
  inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : `${outer}${sep}`);

export interface FileDestinationOptions {
  /** Where aliases, versions and idempotency records live. Default `defaultStoreDir(dir)`. */
  storeDir?: string;
}

export function createFileDestinationBackend(
  rootDir: string,
  options: FileDestinationOptions = {},
): DestinationBackend {
  const served = resolve(rootDir);
  const store = resolve(options.storeDir ?? defaultStoreDir(rootDir));
  const problem = storeDirProblem(served, store);
  if (problem !== undefined) throw new Error(problem);
  const fileOf = (key: string) => inside(store, key);

  return {
    provider: 'local',

    async get(key) {
      const body = readText(fileOf(key));
      return body === undefined ? undefined : { body, etag: etagOf(body) };
    },

    async put(key: string, body: string, options: BackendPutOptions) {
      const path = fileOf(key);
      const condition = options.condition;
      if (condition === undefined) {
        replaceAtomically(path, body);
        return { etag: etagOf(body) };
      }
      if ('ifAbsent' in condition) {
        const temporary = writeTemporary(path, body);
        try {
          linkSync(temporary, path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined;
          throw error;
        } finally {
          rmSync(temporary, { force: true });
        }
        return { etag: etagOf(body) };
      }
      mkdirSync(dirname(path), { recursive: true });
      const release = acquireLock(path);
      if (release === undefined) return undefined;
      try {
        const current = readText(path);
        if (current === undefined || etagOf(current) !== condition.ifMatch) return undefined;
        replaceAtomically(path, body);
        return { etag: etagOf(body) };
      } finally {
        release();
      }
    },

    async delete(keys) {
      for (const key of keys) rmSync(fileOf(key), { force: true });
    },

    async list(prefix) {
      return names(fileOf(prefix))
        .filter((name) => !name.startsWith('.'))
        .map((name) => `${prefix}${name}`);
    },

    async checkServed(root) {
      const reason = servedFolderMismatch(served, store, root);
      if (reason === undefined) return undefined;
      return {
        code: 'STORE_MISMATCH',
        message: `${reason}, so this store would overwrite or delete its pages; nothing was changed`,
      };
    },

    async mirror(root, view) {
      const directory = inside(served, root);
      // Checked again here, so a store never writes or deletes pages it did
      // not write, even if the folder changed hands since checkServed.
      const reason = servedFolderMismatch(served, store, root);
      if (reason !== undefined) throw new Error(reason);
      // A folder no store ever claimed holds nothing of ours to remove.
      if (view === undefined && !isClaimed(served)) return;
      if (view !== undefined) claimServedFolder(served, store);
      const index = join(directory, 'index.html');
      const versions = join(directory, '_v');
      const kept = new Set<string>();
      // Going private: the stable URL goes first. Going public: versions
      // first, so the index never links into a half-written folder.
      if (view === undefined) rmSync(index, { force: true });
      else {
        for (const { version, html } of view.versions) {
          const name = `${version}.html`;
          if (!VERSION_FILE.test(name)) continue;
          replaceAtomically(join(versions, name), html);
          kept.add(name);
        }
        replaceAtomically(index, view.current);
      }
      for (const name of names(versions)) {
        if (VERSION_FILE.test(name) && !kept.has(name))
          rmSync(join(versions, name), { force: true });
      }
      if (kept.size > 0) return;
      // Nothing served here any more: drop the now-empty folders too, so not
      // even the path's name stays visible to a host that lists directories.
      // A folder still holding anything (another path, a user's file) stays.
      for (let folder = versions; nested(served, folder) && folder !== served; ) {
        try {
          rmdirSync(folder);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') break;
        }
        folder = dirname(folder);
      }
    },
  };
}

/** The subject a local export writes as: the folder has one owner, its user. */
export const LOCAL_SUBJECT = 'local';

export interface LocalDestinationOptions {
  /** The export folder. */
  dir: string;
  /**
   * Where the folder is served, such as `https://reports.example.com`, so
   * receipts carry the public URL. Defaults to the folder's `file:` URL.
   */
  baseUrl?: string;
  /** Superseded versions kept for rollback. Default 10. */
  keepVersions?: number;
}

/**
 * The policy of a local export: single owner, private or public, versions kept
 * until revoked. `public` here only means the path's public view is copied
 * into the served folder, so whatever serves the folder serves it; a private
 * path writes nothing there.
 */
export function localDestinationPolicy(options: LocalDestinationOptions): DestinationPolicy {
  const base = options.baseUrl ?? pathToFileURL(resolve(options.dir)).href;
  return {
    name: 'local',
    baseUrl: base.replace(/\/+$/u, ''),
    visibilities: ['private', 'public'],
    retention: { mode: 'until-revoked', keepVersions: options.keepVersions ?? 10 },
    owner: LOCAL_SUBJECT,
  };
}
