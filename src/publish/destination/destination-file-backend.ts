/**
 * The local filesystem destination backend: a durable, versioned export in a
 * folder that any static host can serve as-is.
 *
 * Layout under the root (the same relative layout the hosted store serves):
 *
 *   <path>/_alias.json          which version the path serves, and to whom
 *   <path>/_v/<version>.html    immutable versions, named by content hash
 *   <path>/index.html           the current version, only while the path is public
 *
 * Every write goes to a temporary file first. A create-only write is a hard
 * link (it fails if the target exists), a compare-and-swap holds a lock file
 * and renames over the target, so an interrupted write leaves the previous file
 * whole. Keys are resolved inside the root and refused otherwise.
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
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  BackendPutOptions,
  DestinationBackend,
  DestinationPolicy,
} from './destination-types.js';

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

export function createFileDestinationBackend(rootDir: string): DestinationBackend {
  const root = resolve(rootDir);
  const fileOf = (key: string): string => {
    const target = resolve(root, key);
    const inside = relative(root, target);
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
      throw new Error('key resolves outside the destination root');
    }
    return target;
  };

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
      const directory = fileOf(prefix);
      let names: string[];
      try {
        names = readdirSync(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      return names.filter((name) => !name.startsWith('.')).map((name) => `${prefix}${name}`);
    },

    async mirror(pathPrefix, html) {
      const index = fileOf(`${pathPrefix}/index.html`);
      if (html === undefined) rmSync(index, { force: true });
      else replaceAtomically(index, html);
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
 * until revoked. `public` here only means `index.html` is written, so whatever
 * serves the folder serves it; a private path never gets one.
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
