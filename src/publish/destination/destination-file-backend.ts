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
 *     <path>/.served.json         served files this store wrote, with their hashes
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
 * The mirror only ever writes, overwrites or deletes a served file this store
 * recorded writing, with the same content hash (see
 * `destination-served-mirror.ts`). A path whose served files are not all this
 * store's own is refused with STORE_MISMATCH before its alias moves.
 *
 * Every write goes to a temporary file first. A create-only write is a hard
 * link (it fails if the target exists), a compare-and-swap holds a lock file
 * and renames over the target, so an interrupted write leaves the previous file
 * whole. Keys are resolved inside their folder and refused otherwise.
 */

import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  acquireLock,
  inside,
  names,
  readText,
  replaceAtomically,
  writeTemporary,
} from './destination-fs.js';
import { createServedMirror } from './destination-served-mirror.js';
import { defaultStoreDir, storeDirProblem } from './destination-store-location.js';
import type {
  BackendPutOptions,
  DestinationBackend,
  DestinationPolicy,
} from './destination-types.js';

export { defaultStoreDir, storeDirProblem } from './destination-store-location.js';

const etagOf = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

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
  const mirrorOf = createServedMirror(served, inside, fileOf);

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
      const refusal = mirrorOf.conflicts(root);
      return refusal === undefined
        ? undefined
        : { ...refusal, message: `${refusal.message}; nothing was changed` };
    },

    mirror(root, view) {
      return mirrorOf.apply(root, view);
    },

    async hasServed(root) {
      return mirrorOf.recorded(root);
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
