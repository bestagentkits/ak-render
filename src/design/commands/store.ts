/**
 * Saved revisions and crash drafts over the same key-value seam the editable
 * page uses (`LocalBackend`: IndexedDB in a browser, memory in tests).
 *
 * A revision is written once and the head pointer moves afterwards, so an
 * interrupted save leaves the previous head intact. A writer names the revision
 * it started from and is refused if the head moved.
 */
import { revisionIdOf } from '../../document/document-identity.js';
import type { DocumentActor } from '../../document/document-types.js';
import {
  type AssetRef,
  hydrate,
  type LocalBackend,
  scanDrafts,
  storageFailure,
  storeMedia,
  withMediaLock,
  writeDraft,
} from '../../document/local-history.js';
import { isPlainObject, type JsonValue } from '../../json.js';
import { specHash } from '../../spec/spec-hash.js';
import { parseDesign } from '../parse.js';
import { designHash, serializeDesign } from '../serialize.js';
import type { DesignDocument } from '../types.js';

export interface DesignRevision {
  id: string;
  documentId: string;
  parent: string | null;
  /** `designHash` of the saved document. */
  hash: string;
  actor: DocumentActor;
  at: string;
  /** Name of a snapshot, or a note about the edit. */
  message?: string;
}

export type StoreFailure = {
  ok: false;
  code: 'REVISION_CONFLICT' | 'NOT_FOUND' | 'CORRUPT' | 'STORAGE' | 'INVALID_DOCUMENT';
  message: string;
  head?: DesignRevision;
  reason?: 'quota' | 'blocked' | 'error';
};

export type SaveDesignResult =
  | { ok: true; revision: DesignRevision; unchanged: boolean }
  | StoreFailure;
export type LoadDesignResult =
  | { ok: true; document: DesignDocument; revision: DesignRevision }
  | StoreFailure;

const FORMAT = 'akdesign-revision/1';
/** A cache of the newest revision; the `next` records decide what is committed. */
const headKey = (id: string) => `akdesign-head|${id}`;
/**
 * The revision that follows `parent`. It is added, never rewritten, so of two
 * writers from one parent only one can commit, with or without a shared lock.
 */
const nextKey = (id: string, parent: string | null) => `akdesign-next|${id}|${parent ?? '~'}`;
const revisionKey = (id: string, revision: string) => `akdesign-revision|${id}|${revision}`;

const storage = (error: unknown): StoreFailure => ({
  ok: false,
  code: 'STORAGE',
  message: 'the browser could not store the design; keep this tab open and export a copy',
  reason: storageFailure(error),
});
const corrupt = (message: string): StoreFailure => ({ ok: false, code: 'CORRUPT', message });
const conflict = (head: DesignRevision | undefined): StoreFailure => ({
  ok: false,
  code: 'REVISION_CONFLICT',
  message: 'someone else saved this design first; load it and apply your edit again',
  ...(head ? { head } : {}),
});

interface Record_ {
  format: typeof FORMAT;
  meta: DesignRevision;
  /** The design with embedded media taken out; `refs` name them in the asset table. */
  spec: JsonValue;
  refs: AssetRef[];
}

function isRevision(value: unknown, documentId: string): value is DesignRevision {
  return (
    isPlainObject(value) &&
    value.documentId === documentId &&
    typeof value.id === 'string' &&
    typeof value.hash === 'string' &&
    typeof value.at === 'string' &&
    (value.parent === null || typeof value.parent === 'string') &&
    isPlainObject(value.actor)
  );
}

class Corrupt extends Error {}

/** The newest committed revision, following on from the cached pointer. */
async function headOf(backend: LocalBackend, id: string): Promise<DesignRevision | undefined> {
  const read = (value: unknown) => {
    if (!isRevision(value, id)) throw new Corrupt('the saved history of this design is damaged');
    return value;
  };
  const cached = await backend.get('snapshots', headKey(id));
  let head = cached === undefined ? undefined : read(cached);
  const seen = new Set<string>();
  while (true) {
    const next = await backend.get('snapshots', nextKey(id, head?.id ?? null));
    if (next === undefined) return head;
    head = read(next);
    if (seen.has(head.id)) throw new Corrupt('the saved history of this design loops');
    seen.add(head.id);
  }
}

const failure = (error: unknown): StoreFailure =>
  error instanceof Corrupt ? corrupt(error.message) : storage(error);

export async function saveDesign(
  backend: LocalBackend,
  document: DesignDocument,
  options: { baseRevision: string | null; actor: DocumentActor; at: string; message?: string },
): Promise<SaveDesignResult> {
  // Only a document that will load again is stored.
  const source = serializeDesign(document);
  const checked = parseDesign(source);
  if (!checked.ok) {
    const [first] = checked.diagnostics;
    return {
      ok: false,
      code: 'INVALID_DOCUMENT',
      message: `the design was not saved: ${first?.path}: ${first?.message}`,
    };
  }
  const hash = designHash(checked.document);
  const parent = options.baseRevision;
  const fields = {
    documentId: document.id,
    parent,
    hash,
    actor: options.actor,
    at: options.at,
  };
  const meta: DesignRevision = {
    id: revisionIdOf(fields),
    ...fields,
    ...(options.message === undefined ? {} : { message: options.message }),
  };
  const saved = (unchanged: boolean, revision = meta): SaveDesignResult => ({
    ok: true,
    revision,
    unchanged,
  });
  const save = async (): Promise<SaveDesignResult> => {
    const head = await headOf(backend, document.id);
    if ((head?.id ?? null) !== parent) {
      // A retry of a save that did commit is not a conflict with itself.
      const taken = await backend.get('snapshots', nextKey(document.id, parent));
      return isRevision(taken, document.id) && taken.id === meta.id
        ? saved(false, taken)
        : conflict(head);
    }
    if (head && head.hash === hash && options.message === undefined) return saved(true, head);
    // Media and the record naming them are written under one lock, so cleanup
    // cannot take the media in between.
    await withMediaLock(backend, async () => {
      const stored = await storeMedia(backend, JSON.parse(source) as JsonValue);
      const record: Record_ = { format: FORMAT, meta, ...stored };
      await backend.put('snapshots', revisionKey(document.id, meta.id), record);
    });
    try {
      // The commit.
      await backend.add('snapshots', nextKey(document.id, parent), meta);
    } catch (error) {
      const taken = await backend.get('snapshots', nextKey(document.id, parent));
      if (taken === undefined) throw error;
      if (!isRevision(taken, document.id) || taken.id !== meta.id)
        return conflict(await headOf(backend, document.id));
    }
    // Only a cache: a failure here leaves the commit findable from the last one.
    await backend.put('snapshots', headKey(document.id), meta).catch(() => undefined);
    return saved(false);
  };
  try {
    return await (backend.exclusive ? backend.exclusive(headKey(document.id), save) : save());
  } catch (error) {
    return failure(error);
  }
}

export async function loadDesign(
  backend: LocalBackend,
  documentId: string,
  revisionId?: string,
): Promise<LoadDesignResult> {
  try {
    const id = revisionId ?? (await headOf(backend, documentId))?.id;
    const record =
      id === undefined ? undefined : await backend.get('snapshots', revisionKey(documentId, id));
    if (record === undefined)
      return { ok: false, code: 'NOT_FOUND', message: 'no such saved design' };
    const failed = corrupt('the stored revision failed verification');
    if (!isPlainObject(record)) return failed;
    const { meta, spec, refs } = record as unknown as Record_;
    if (!isRevision(meta, documentId) || !isPlainObject(spec) || !Array.isArray(refs))
      return failed;
    const whole = await withMediaLock(backend, () => hydrate(backend, spec, refs));
    if (!whole.ok) return failed;
    const parsed = parseDesign(JSON.stringify(whole.spec));
    if (!parsed.ok || designHash(parsed.document) !== meta.hash) return failed;
    return { ok: true, document: parsed.document, revision: meta };
  } catch (error) {
    return failure(error);
  }
}

/** Committed revisions, oldest first, and the keys of records that are damaged. */
export async function listRevisions(
  backend: LocalBackend,
  documentId: string,
): Promise<{ revisions: DesignRevision[]; corrupt: string[] }> {
  // The commit records hold the metadata, so no design is read to list them.
  const rows = await backend.list('snapshots', `akdesign-next|${documentId}|`);
  const revisions: DesignRevision[] = [];
  const damaged: string[] = [];
  for (const { key, value } of rows)
    if (isRevision(value, documentId)) revisions.push(value);
    else damaged.push(key);
  revisions.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { revisions, corrupt: damaged };
}

const draftId = (id: string) => `akdesign:${id}`;

/**
 * Keep unsaved work. One record per tab session, rewritten as the person edits.
 * `base` is the saved design the edits started from.
 */
export function saveDraft(
  backend: LocalBackend,
  document: DesignDocument,
  options: { session: string; location: string; base: DesignDocument; savedAt: string },
) {
  const { base, ...fields } = options;
  return writeDraft(backend, {
    ...fields,
    baseHash: specHash(base as unknown as JsonValue),
    documentId: draftId(document.id),
    spec: document as unknown as JsonValue,
  });
}

export interface RecoverableDraft {
  document: DesignDocument;
  savedAt: string;
  session: string;
  /** False when the saved design moved on after the draft was started. */
  current: boolean;
}

/** Drafts holding work the loaded design does not have, the most relevant first. */
export async function recoverDrafts(
  backend: LocalBackend,
  document: DesignDocument,
  options: { location: string; session?: string },
): Promise<{ drafts: RecoverableDraft[]; unreadable: string[] }> {
  const found = await scanDrafts(backend, {
    ...options,
    documentId: draftId(document.id),
    baseHash: specHash(document as unknown as JsonValue),
  });
  const drafts: RecoverableDraft[] = [];
  const unreadable = [...found.unreadable];
  for (const { draft, relation } of found.drafts) {
    const parsed = parseDesign(JSON.stringify(draft.spec));
    if (!parsed.ok) unreadable.push(draft.key);
    else
      drafts.push({
        document: parsed.document,
        savedAt: draft.savedAt,
        session: draft.session,
        current: relation === 'current',
      });
  }
  return { drafts, unreadable };
}
