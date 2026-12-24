/**
 * Browser drafts of the framed editor. The page keys a draft by the document id
 * it was compiled with and by its own URL, so Studio gives both a form that
 * outlasts a rename and a restart. The drafts stay in the browser: the server
 * never moves one, it only names the documents whose files are gone, so the
 * editor can offer their words to a file that holds the same content.
 */

import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { FileDocumentStore } from '../../document/file-store.js';
import type { GoneDocument } from '../../document/local-history.js';

const short = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

/** Where a draft says it was made: the folder, not the session or the port. */
export const draftLocation = (root: string, id: string) =>
  `/drafts/${short(root).slice(0, 12)}/page/${encodeURIComponent(id)}`;

/**
 * The id a document's drafts are kept under. The first revision tells apart two
 * documents of different folders that were given the same id.
 */
export async function draftKeyFor(store: FileDocumentStore, id: string): Promise<string> {
  const numbers = [...(await store.sequences(id))].sort((a, b) => a[1] - b[1]);
  // 0 is what a read-only folder shows without recording it.
  return keyOf(id, numbers.find(([, number]) => number > 0)?.[0] ?? '');
}

/** The page's own URL, before its scripts read it. */
export function pinLocation(html: string, location: string): string {
  // The nonce the page's own policy allows, as its style element carries it.
  const nonce = /<script nonce="([A-Za-z0-9+/=_-]+)"/u.exec(html)?.[1];
  const at = html.indexOf('<title>');
  if (nonce === undefined || at < 0) return html;
  const path = JSON.stringify(location).replace(/</gu, '\\u003c');
  // Ahead of every script, and after the policy that governs it.
  return `${html.slice(0, at)}<script nonce="${nonce}">history.replaceState(null,'',${path})</script>\n${html.slice(at)}`;
}

/** Whether nothing at all stands where the file was. */
export function absent(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

const MOST_GONE = 200;

const keyOf = (id: string, firstRevision: string) => `doc-${short(`${id}\0${firstRevision}`)}`;

/**
 * The other documents of this folder whose files are gone from disk, and the
 * exported copies whose histories were set aside. A file that is only left out
 * of this view is still there, and so never one.
 */
export async function goneDocuments(
  store: FileDocumentStore,
  openId: string,
): Promise<GoneDocument[]> {
  const gone: GoneDocument[] = [];
  for (const item of await store.list()) {
    if (item.id === openId || item.status !== 'missing') continue;
    if (!absent(join(store.root, item.path))) continue;
    gone.push({
      documentId: await draftKeyFor(store, item.id),
      location: draftLocation(store.root, item.id),
      from: item.path,
    });
    if (gone.length === MOST_GONE) break;
  }
  const retired = (await store.retired()).slice(0, MOST_GONE).map((item) => ({
    documentId: keyOf(item.id, item.firstRevision),
    location: draftLocation(store.root, item.id),
    from: item.path,
    retired: true,
  }));
  return [...gone, ...retired];
}
