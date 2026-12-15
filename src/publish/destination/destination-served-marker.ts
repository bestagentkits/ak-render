/**
 * Which store a served folder belongs to.
 *
 * The default store is per user and per machine (see
 * `destination-store-location.ts`), so the same served folder can be reached
 * with a different, empty store: a cron job without `XDG_STATE_HOME`, `sudo`
 * changing `HOME`, another CI runner. That store knows none of the folder's
 * history, and mirroring its view would delete every version permalink the
 * folder already serves. So the two folders are tied together:
 *
 *   <store>/.ak-render-store-id    a random id, made once per store
 *   <served>/.ak-render-store-id   the id of the store that writes this folder
 *
 * The id is 128 random bits and nothing else: no path, user or host, so a
 * static host serving the marker reveals nothing. The served marker is written
 * only when a store first copies a public view in, so a private publish still
 * writes nothing into the served folder.
 *
 * A store may change the served folder only when its marker holds this store's
 * id, or when there is no marker and the path holds no `index.html` or
 * `_v/<version>.html` (nothing this or any store wrote there). Anything else is
 * refused before the alias moves, and a malformed marker is refused too: the
 * check fails closed.
 */

import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** File name of the store id, at the root of both the store and the served folder. */
export const STORE_ID_FILE = '.ak-render-store-id';

const STORE_ID = /^[0-9a-f]{32}$/u;
const VERSION_FILE = /^[0-9a-f]{16}\.html$/u;

/** The id in `folder`, `undefined` when there is none, `'invalid'` when it is not an id. */
function readId(folder: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(join(folder, STORE_ID_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const id = text.trim();
  return STORE_ID.test(id) ? id : 'invalid';
}

/** Write `body` to `path` only if nothing is there yet; whole or not at all. */
function createOnly(folder: string, body: string): void {
  mkdirSync(folder, { recursive: true });
  const temporary = join(folder, `.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(temporary, body, { encoding: 'utf8', flag: 'wx' });
  try {
    linkSync(temporary, join(folder, STORE_ID_FILE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

function hasServedPage(directory: string): boolean {
  const listed = (folder: string) => {
    try {
      return readdirSync(folder);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return [];
      throw error;
    }
  };
  return (
    listed(directory).includes('index.html') ||
    listed(join(directory, '_v')).some((name) => VERSION_FILE.test(name))
  );
}

/**
 * Why `store` may not change `<served>/<root>`, or `undefined` when it may.
 * Reads only; nothing is written.
 */
export function servedFolderMismatch(
  served: string,
  store: string,
  root: string,
): string | undefined {
  const marker = readId(served);
  if (marker === undefined) {
    return hasServedPage(join(served, root))
      ? `the served folder already holds pages at ${root} that this store did not write`
      : undefined;
  }
  if (marker === 'invalid') return `the served folder's ${STORE_ID_FILE} is not a store id`;
  return marker === readId(store) ? undefined : 'the served folder belongs to another store';
}

/** Whether `served` was ever claimed by a store; an unclaimed folder holds nothing of ours. */
export const isClaimed = (served: string) => readId(served) !== undefined;

/**
 * Tie `served` to `store` before the first public page is copied in: give the
 * store its id if it has none, then mark the served folder with it. Throws when
 * the folder turns out to belong to another store.
 */
export function claimServedFolder(served: string, store: string): void {
  if (readId(store) === undefined) createOnly(store, `${randomBytes(16).toString('hex')}\n`);
  const id = readId(store);
  if (id === undefined || id === 'invalid')
    throw new Error(`the store's ${STORE_ID_FILE} is not a store id`);
  if (readId(served) === undefined) createOnly(served, `${id}\n`);
  if (readId(served) !== id) throw new Error('the served folder belongs to another store');
}
