/**
 * Browser drafts of the framed editor. The page keys a draft by the document id
 * it was compiled with and by its own URL, so Studio gives both a form that
 * outlasts a rename and a restart, and re-files drafts kept under older forms.
 * The drafts stay in the browser; the server only says which belong to the
 * open document and writes their new record.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FileDocumentStore } from '../../document/file-store.js';
import { decodeDraft, encodeDraft } from '../../document/local-history.js';

const short = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

/** Where a draft says it was made: the folder, not the session or the port. */
const folderOf = (root: string) => `/drafts/${short(root).slice(0, 12)}/page/`;

export const draftLocation = (root: string, id: string) =>
  `${folderOf(root)}${encodeURIComponent(id)}`;

/**
 * The id a document's drafts are kept under. The first revision tells apart two
 * documents of different folders that were given the same id.
 */
export async function draftKeyFor(store: FileDocumentStore, id: string): Promise<string> {
  const numbers = [...(await store.sequences(id))].sort((a, b) => a[1] - b[1]);
  return `doc-${short(`${id}\0${numbers[0]?.[0] ?? ''}`)}`;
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

export interface DraftHead {
  key: string;
  documentId: string;
  location: string;
  baseHash: string;
}

/** The document id in a location either form of Studio wrote. */
function madeIn(root: string, location: string): { id: string; old: boolean } | undefined {
  const old = /^\/docs\/[0-9a-f]{32}\/page\/([^/]+)$/u.exec(location)?.[1];
  const here = location.startsWith(folderOf(root))
    ? location.slice(folderOf(root).length)
    : undefined;
  const id = old ?? here;
  if (id === undefined) return undefined;
  try {
    return { id: decodeURIComponent(id), old: old !== undefined };
  } catch {
    return undefined;
  }
}

/** Which of the drafts a browser holds are the open document's under another key. */
export async function draftsOf(
  store: FileDocumentStore,
  id: string,
  heads: readonly DraftHead[],
): Promise<Set<string>> {
  const found = new Set<string>();
  const current = await draftKeyFor(store, id);
  const history = await store.revisions(id, { limit: 200 });
  if (!history.ok) return found;
  const hashes = new Set(history.revisions.map((revision) => revision.hash));
  const only = history.revisions.length === 1 ? history.revisions[0]?.hash : undefined;
  let listed: Awaited<ReturnType<FileDocumentStore['list']>> | undefined;
  for (const head of heads) {
    if (head.documentId === current) continue;
    const from = madeIn(store.root, head.location);
    if (from === undefined) continue;
    if (from.id === id) {
      // Kept under the id and path it had then: its base is one of ours.
      if (from.old && hashes.has(head.baseHash)) found.add(head.key);
      continue;
    }
    // A new file that holds exactly what the draft was made on, the old one
    // gone and no other file like it.
    if (head.baseHash !== only) continue;
    listed ??= await store.list();
    const before = listed.find((item) => item.id === from.id);
    if (before !== undefined && before.status !== 'missing') continue;
    const mine = listed.find((item) => item.id === id);
    if (mine === undefined) continue;
    const bytes = readFileSync(join(store.root, mine.path));
    const twin = listed.some(
      (item) =>
        item.id !== id &&
        item.status !== 'missing' &&
        item.status !== 'unreadable' &&
        (item.revision?.hash === only || bytes.equals(readFileSync(join(store.root, item.path)))),
    );
    if (!twin) found.add(head.key);
  }
  return found;
}

/** The record of a draft under the open document's key, or undefined. */
export async function refiled(store: FileDocumentStore, id: string, record: unknown) {
  const decoded = decodeDraft(record);
  if (!decoded.ok) return undefined;
  const draft = decoded.draft;
  if (!(await draftsOf(store, id, [draft])).has(draft.key)) return undefined;
  return encodeDraft(
    {
      documentId: await draftKeyFor(store, id),
      location: draftLocation(store.root, id),
      session: draft.session,
      baseHash: draft.baseHash,
      spec: draft.spec,
      savedAt: draft.savedAt,
      invalid: draft.invalid,
    },
    { spec: draft.spec, refs: draft.refs, hash: draft.hash },
  );
}
