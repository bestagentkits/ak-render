/**
 * The served-folder mirror of the local destination backend, and the one rule
 * that keeps it safe:
 *
 *   the mirror only ever writes, overwrites or deletes a served file that this
 *   store itself recorded writing, with the same content hash.
 *
 * The store keeps a manifest per path, `<store>/<path>/.served.json`, mapping
 * each served file it wrote (`index.html`, `_v/<version>.html`) to the SHA-256
 * of its bytes. Before an alias moves, `servedConflicts` lists every served
 * file of the path the mirror could touch (`<path>/index.html` and
 * `<path>/_v/<version>.html`) that is not in this manifest with a matching
 * hash: a hand-written page, another store's page, a page edited after it was
 * mirrored, or anything that is not a plain file. Any conflict refuses the
 * operation with STORE_MISMATCH before anything is written.
 *
 * The mirror checks again under the store's lock, then once more for each file
 * right before it writes it: a new file is created with a hard link (fails if
 * the file appeared meanwhile), an existing one is replaced by rename only while
 * its hash is still one this store recorded. A conflict found mid-way undoes
 * the files this call created and reports STORE_MISMATCH. While a file is being
 * replaced the manifest lists both hashes, so an interrupted write never turns
 * the store's own page into a foreign one.
 *
 * Nothing is written into the served folder that would identify a store, so
 * a lost or copied folder changes nothing: ownership lives only in the store,
 * and only the bytes on disk decide whether a file is still its own.
 */

import { linkSync, lstatSync, readFileSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PublishFailureInit } from '../publish-failure.js';
import {
  acquireLock,
  names,
  nested,
  readText,
  replaceAtomically,
  sha256Hex,
  VERSION_FILE,
  writeTemporary,
} from './destination-fs.js';
import type { PublicView } from './destination-types.js';

const MANIFEST_SCHEMA = 'ak-render.served-manifest/v1';
/** The manifest's file name inside `<store>/<path>/`; a dotfile, so `list` never returns it. */
export const MANIFEST_FILE = '.served.json';
const LOCK_WAIT_MS = 10_000;
const LOCK_POLL_MS = 25;
const SHA256 = /^[0-9a-f]{64}$/u;

/** Served file (relative to the path's folder) → hashes this store wrote there. */
type Manifest = Map<string, string[]>;

/**
 * Thrown when a path's manifest cannot be read: a typed refusal that never
 * clears by retrying, naming the manifest by its place in the store.
 */
export class UnreadableManifest extends Error {
  readonly failure: PublishFailureInit;

  constructor(root: string) {
    const manifest = `${root}/${MANIFEST_FILE}`;
    super(`the served-files manifest ${manifest} is unreadable`);
    this.failure = {
      code: 'STORAGE_UNAVAILABLE',
      retryable: false,
      message: `this store's record of the files it served at ${root} (${manifest} in the store) is unreadable, so the mirror cannot tell its own served files from anyone else's and changed nothing in the served folder`,
      remediation: `Retrying will not help. Restore ${manifest} in the store from a backup if you have one. Otherwise delete ${manifest} from the store, remove by hand the files this store served at ${root}/ in the served folder (index.html and the _v/ pages), then run the command again; until then every publish, visibility change and revoke of this path is refused.`,
      details: { manifest },
    };
  }
}

function loadManifest(file: string, root: string): Manifest {
  const text = readText(file);
  if (text === undefined) return new Map();
  let parsed: { schema?: unknown; files?: unknown };
  try {
    parsed = JSON.parse(text) as { schema?: unknown; files?: unknown };
  } catch {
    throw new UnreadableManifest(root);
  }
  const files = parsed?.files as Record<string, unknown> | undefined;
  if (parsed?.schema !== MANIFEST_SCHEMA || typeof files !== 'object' || files === null)
    throw new UnreadableManifest(root);
  const manifest: Manifest = new Map();
  for (const [name, hashes] of Object.entries(files)) {
    if (
      !isTouchable(name) ||
      !Array.isArray(hashes) ||
      !hashes.every((h) => typeof h === 'string' && SHA256.test(h))
    )
      throw new UnreadableManifest(root);
    manifest.set(name, hashes as string[]);
  }
  return manifest;
}

function saveManifest(file: string, manifest: Manifest): void {
  if (manifest.size === 0) {
    rmSync(file, { force: true });
    return;
  }
  const files = Object.fromEntries([...manifest].sort(([a], [b]) => a.localeCompare(b)));
  replaceAtomically(file, `${JSON.stringify({ schema: MANIFEST_SCHEMA, files }, null, 2)}\n`);
}

const isTouchable = (name: string) =>
  name === 'index.html' || (name.startsWith('_v/') && VERSION_FILE.test(name.slice(3)));

/** What is at `path`: nothing, a regular file with this hash, or something else. */
function stateOf(path: string): 'absent' | 'other' | { hash: string } {
  try {
    if (!lstatSync(path).isFile()) return 'other';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'absent';
    throw error;
  }
  return { hash: sha256Hex(readFileSync(path)) };
}

/** Every served file of the path folder `directory` that the mirror could write or delete. */
function touchable(directory: string): string[] {
  const found: string[] = [];
  if (stateOf(join(directory, 'index.html')) !== 'absent') found.push('index.html');
  const versions = join(directory, '_v');
  let versionsKind: ReturnType<typeof stateOf> | 'directory' = 'absent';
  try {
    versionsKind = lstatSync(versions).isDirectory() ? 'directory' : 'other';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
  }
  // A `_v` that is a file or a link would carry writes somewhere else.
  if (versionsKind === 'other') found.push('_v');
  if (versionsKind === 'directory')
    for (const name of names(versions)) if (VERSION_FILE.test(name)) found.push(`_v/${name}`);
  return found;
}

const owns = (manifest: Manifest, name: string, state: ReturnType<typeof stateOf>) =>
  typeof state === 'object' && (manifest.get(name) ?? []).includes(state.hash);

function conflictsIn(directory: string, manifest: Manifest): string[] {
  return touchable(directory).filter(
    (name) => !owns(manifest, name, stateOf(join(directory, name))),
  );
}

export function mismatch(root: string, files: readonly string[]): PublishFailureInit {
  const shown = files.slice(0, 3).map((name) => `${root}/${name}`);
  const more = files.length > shown.length ? ` and ${files.length - shown.length} more` : '';
  return {
    code: 'STORE_MISMATCH',
    message: `the served folder holds ${shown.join(', ')}${more}, which this store did not write (another store or a hand-written file), so it will not overwrite or delete them`,
    details: { conflicts: files.length },
  };
}

export interface ServedMirror {
  /** A refusal when the path's served files are not all this store's own; reads only. */
  conflicts(root: string): PublishFailureInit | undefined;
  /** Whether this store still records served files at `root`, alias or not. */
  recorded(root: string): boolean;
  /** Copy `view` in, or with `undefined` remove this store's files; a refusal touches nothing foreign. */
  apply(root: string, view: PublicView | undefined): Promise<PublishFailureInit | undefined>;
}

export function createServedMirror(
  served: string,
  pathIn: (folder: string, key: string) => string,
  storeFile: (key: string) => string,
): ServedMirror {
  async function locked<T>(root: string, work: () => T): Promise<T> {
    const target = storeFile(`${root}/${MANIFEST_FILE}`);
    const deadline = Date.now() + LOCK_WAIT_MS;
    let release = acquireLock(target);
    while (release === undefined) {
      if (Date.now() > deadline)
        throw new Error('another command is updating this path; try again');
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
      release = acquireLock(target);
    }
    try {
      return work();
    } finally {
      release();
    }
  }

  return {
    conflicts(root) {
      let manifest: Manifest;
      try {
        manifest = loadManifest(storeFile(`${root}/${MANIFEST_FILE}`), root);
      } catch (error) {
        if (error instanceof UnreadableManifest) return error.failure;
        throw error;
      }
      const found = conflictsIn(pathIn(served, root), manifest);
      return found.length === 0 ? undefined : mismatch(root, found);
    },

    recorded(root) {
      return readText(storeFile(`${root}/${MANIFEST_FILE}`)) !== undefined;
    },

    apply(root, view) {
      return locked(root, () => {
        const directory = pathIn(served, root);
        const manifestFile = storeFile(`${root}/${MANIFEST_FILE}`);
        const manifest = loadManifest(manifestFile, root);
        const save = () => saveManifest(manifestFile, manifest);

        /** Delete `name` only if its bytes are still ones this store wrote. */
        const removeOwn = (name: string) => {
          const path = join(directory, name);
          if (owns(manifest, name, stateOf(path))) rmSync(path, { force: true });
          manifest.delete(name);
          save();
        };

        if (view === undefined) {
          // Clearing never refuses: it removes this store's own files and
          // leaves anything else exactly where it is.
          for (const name of [...manifest.keys()].sort().reverse()) removeOwn(name);
          removeEmptyFolders(served, join(directory, '_v'));
          return undefined;
        }

        const found = conflictsIn(directory, manifest);
        if (found.length > 0) return mismatch(root, found);
        const created: string[] = [];
        const undo = (conflict: string) => {
          for (const name of created) removeOwn(name);
          removeEmptyFolders(served, join(directory, '_v'));
          return mismatch(root, [conflict]);
        };

        /** Write `body` to `name`, re-checking ownership right before the write. */
        const place = (name: string, body: string): string | undefined => {
          const path = join(directory, name);
          const next = sha256Hex(body);
          const temporary = writeTemporary(path, body);
          try {
            const state = stateOf(path);
            if (state === 'absent') {
              manifest.set(name, [next]);
              save();
              try {
                linkSync(temporary, path);
              } catch (error) {
                manifest.delete(name);
                save();
                if ((error as NodeJS.ErrnoException).code === 'EEXIST') return name;
                throw error;
              }
              created.push(name);
              return undefined;
            }
            if (!owns(manifest, name, state)) return name;
            if (typeof state === 'object' && state.hash !== next) {
              manifest.set(name, [state.hash, next]);
              save();
              renameSync(temporary, path);
            }
            manifest.set(name, [next]);
            save();
            return undefined;
          } finally {
            rmSync(temporary, { force: true });
          }
        };

        // Versions first, so the index never links into a half-written folder.
        const kept = new Set<string>();
        for (const { version, html } of view.versions) {
          const name = `_v/${version}.html`;
          if (!isTouchable(name)) continue;
          const conflict = place(name, html);
          if (conflict !== undefined) return undo(conflict);
          kept.add(name);
        }
        const conflict = place('index.html', view.current);
        if (conflict !== undefined) return undo(conflict);
        for (const name of [...manifest.keys()])
          if (name !== 'index.html' && !kept.has(name)) removeOwn(name);
        return undefined;
      });
    },
  };
}

/**
 * Drop `folder` and its parents up to `served` while they are empty, so a path
 * that serves nothing any more leaves not even its name for a host that lists
 * directories. A folder still holding anything stays.
 */
function removeEmptyFolders(served: string, folder: string): void {
  for (let current = folder; nested(served, current) && current !== served; ) {
    try {
      rmdirSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    }
    current = dirname(current);
  }
}
