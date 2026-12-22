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
  draftKeyOf,
  hydrate,
  type LocalBackend,
  scanDrafts,
  storageFailure,
  storeMedia,
  withMediaLock,
  writeDraft,
} from '../../document/local-history.js';
import { isPlainObject, type JsonValue } from '../../json.js';
import { jsonEqual } from '../../spec/json-patch.js';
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

/**
 * The newest committed revision, following on from the cached pointer. A damaged
 * cache is dropped and rebuilt from the commit records, which decide.
 */
async function headOf(backend: LocalBackend, id: string): Promise<DesignRevision | undefined> {
  const read = (value: unknown) => {
    if (!isRevision(value, id)) throw new Corrupt('the saved history of this design is damaged');
    return value;
  };
  const cached = await backend.get('snapshots', headKey(id));
  let head = isRevision(cached, id) ? cached : undefined;
  const damaged = cached !== undefined && head === undefined;
  const seen = new Set<string>();
  while (true) {
    const next = await backend.get('snapshots', nextKey(id, head?.id ?? null));
    if (next === undefined) {
      if (damaged && head) await backend.put('snapshots', headKey(id), head).catch(() => undefined);
      return head;
    }
    head = read(next);
    if (seen.has(head.id)) throw new Corrupt('the saved history of this design loops');
    seen.add(head.id);
  }
}

const failure = (error: unknown): StoreFailure =>
  error instanceof Corrupt ? corrupt(error.message) : storage(error);

/** A stored revision record with its media back, verified against its hash. */
async function readRevision(
  backend: LocalBackend,
  documentId: string,
  record: unknown,
): Promise<{ document: DesignDocument; revision: DesignRevision } | undefined> {
  if (!isPlainObject(record)) return undefined;
  const { meta, spec, refs } = record as unknown as Record_;
  if (!isRevision(meta, documentId) || !isPlainObject(spec) || !Array.isArray(refs))
    return undefined;
  const whole = await withMediaLock(backend, () => hydrate(backend, spec, refs));
  if (!whole.ok) return undefined;
  const parsed = parseDesign(JSON.stringify(whole.spec));
  if (!parsed.ok || designHash(parsed.document) !== meta.hash) return undefined;
  return { document: parsed.document, revision: meta };
}

export async function saveDesign(
  backend: LocalBackend,
  document: DesignDocument,
  options: {
    baseRevision: string | null;
    actor: DocumentActor;
    at: string;
    message?: string;
    /** The caller's draft; a successful save discards it unless it was written after `at`. */
    draft?: { session: string; location: string };
  },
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
  /** The same content from the same base by the same actor: the save that did commit. */
  const isRetry = (taken: DesignRevision) =>
    taken.parent === parent &&
    taken.hash === hash &&
    taken.message === meta.message &&
    jsonEqual(taken.actor, meta.actor);
  /**
   * Success is reported only for a revision that loads. A damaged or missing
   * record is rewritten from this document, media inline so it depends on
   * nothing else that may be damaged.
   */
  const verified = async (revision: DesignRevision, unchanged: boolean) => {
    const key = revisionKey(document.id, revision.id);
    const record = await backend.get('snapshots', key);
    if (await readRevision(backend, document.id, record)) return saved(unchanged, revision);
    const repaired: Record_ = {
      format: FORMAT,
      meta: revision,
      spec: JSON.parse(source) as JsonValue,
      refs: [],
    };
    await backend.put('snapshots', key, repaired);
    return saved(false, revision);
  };
  const save = async (): Promise<SaveDesignResult> => {
    const head = await headOf(backend, document.id);
    if ((head?.id ?? null) !== parent) {
      // A retry of a save that did commit is not a conflict with itself.
      const taken = await backend.get('snapshots', nextKey(document.id, parent));
      return isRevision(taken, document.id) && isRetry(taken)
        ? verified(taken, false)
        : conflict(head);
    }
    if (head && head.hash === hash && options.message === undefined) return verified(head, true);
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
      if (!isRevision(taken, document.id) || !isRetry(taken))
        return conflict(await headOf(backend, document.id));
      return verified(taken, false);
    }
    // Only a cache: a failure here leaves the commit findable from the last one.
    await backend.put('snapshots', headKey(document.id), meta).catch(() => undefined);
    return saved(false);
  };
  let result: SaveDesignResult;
  try {
    result = await (backend.exclusive ? backend.exclusive(headKey(document.id), save) : save());
  } catch (error) {
    return failure(error);
  }
  if (result.ok && options.draft) {
    const { location, session } = options.draft;
    // The design is saved; a draft that cannot be removed is only offered again.
    await dropDraft(backend, draftKeyOf(draftId(document.id), location, session), options.at).catch(
      () => undefined,
    );
  }
  return result;
}

/** Delete a draft, unless it was rewritten after `before`. */
function dropDraft(backend: LocalBackend, key: string, before?: string): Promise<void> {
  // Under the media lock, which draft writes hold, so a newer write is not lost.
  return withMediaLock(backend, async () => {
    if (before !== undefined) {
      const record = await backend.get('drafts', key);
      if (!isPlainObject(record) || String(record.savedAt) > before) return;
    }
    await backend.delete('drafts', key);
  });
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
    // A revision the history committed and cannot produce is damaged, not absent.
    const committed = async () =>
      revisionId === undefined ||
      (await listRevisions(backend, documentId)).revisions.some((r) => r.id === revisionId);
    if (record === undefined && (id === undefined || !(await committed())))
      return { ok: false, code: 'NOT_FOUND', message: 'no such saved design' };
    const found = await readRevision(backend, documentId, record);
    return found ? { ok: true, ...found } : corrupt('the stored revision failed verification');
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
  /** Name it to `discardDesignDraft`. */
  key: string;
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
        key: draft.key,
        document: parsed.document,
        savedAt: draft.savedAt,
        session: draft.session,
        current: relation === 'current',
      });
  }
  return { drafts, unreadable };
}

/**
 * Discard a draft offered by `recoverDrafts`, readable or not, from this copy
 * or another. Its media are freed by the next cleanup.
 */
export async function discardDesignDraft(
  backend: LocalBackend,
  key: string,
): Promise<{ ok: true } | StoreFailure> {
  if (!key.startsWith(draftId('')))
    return { ok: false, code: 'NOT_FOUND', message: 'that is not the draft of a design' };
  try {
    await dropDraft(backend, key);
    return { ok: true };
  } catch (error) {
    return storage(error);
  }
}
