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
  ASSET_FORMAT,
  type AssetRef,
  decodeDraft,
  draftKeyOf,
  extractAssets,
  hydrate,
  type LocalBackend,
  readDraft,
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
 * The newest committed revision, following on from the cached pointer. A missing
 * or damaged cache is rebuilt from the commit records, which decide; a commit
 * record the rebuild cannot reach means one before it was lost.
 */
async function headOf(backend: LocalBackend, id: string): Promise<DesignRevision | undefined> {
  const read = (value: unknown) => {
    if (!isRevision(value, id)) throw new Corrupt('the saved history of this design is damaged');
    return value;
  };
  const cached = await backend.get('snapshots', headKey(id));
  // The cache is believed only when the commit record it came from agrees.
  let head: DesignRevision | undefined;
  if (isRevision(cached, id)) {
    const committed = await backend.get('snapshots', nextKey(id, cached.parent));
    if (isRevision(committed, id) && committed.id === cached.id) head = committed;
  }
  const damaged = cached !== undefined && head === undefined;
  // Listed before the walk, so a save committing meanwhile is not mistaken for a gap.
  const rows = head ? [] : await backend.list('snapshots', `akdesign-next|${id}|`);
  const reached = new Set<string>();
  const seen = new Set<string>();
  while (true) {
    const key = nextKey(id, head?.id ?? null);
    const next = await backend.get('snapshots', key);
    if (next === undefined) {
      if (rows.some((row) => !reached.has(row.key)))
        throw new Corrupt('part of the saved history of this design is missing');
      if (damaged && head) await backend.put('snapshots', headKey(id), head).catch(() => undefined);
      return head;
    }
    head = read(next);
    reached.add(key);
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
    /** The caller's draft; a successful save discards it when it holds what was saved. */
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
    // Two messages for one edit are two writes, so neither overwrites the other's record.
    id: revisionIdOf(
      options.message === undefined ? fields : { ...fields, hash: `${hash}|${options.message}` },
    ),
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
      const whole = JSON.parse(source) as JsonValue;
      const stored = await storeMedia(backend, whole);
      // Stored media are remembered, not reread, so look before naming them.
      const usable = await restoreMedia(backend, whole, stored.refs);
      const record: Record_ = {
        format: FORMAT,
        meta,
        ...(usable ? stored : { spec: whole, refs: [] }),
      };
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
    const savedHash = specHash(JSON.parse(source) as JsonValue);
    await dropDraft(backend, draftKeyOf(draftId(document.id), location, session), (record) => {
      const decoded = decodeDraft(record);
      return decoded.ok && decoded.draft.hash === savedHash;
    }).catch(() => undefined);
  }
  return result;
}

/**
 * Put back media the asset table lost, from the content being saved. False when
 * an entry holds something else: it is left alone and the record keeps its media.
 */
async function restoreMedia(
  backend: LocalBackend,
  whole: JsonValue,
  refs: readonly AssetRef[],
): Promise<boolean> {
  const media = new Map(extractAssets(whole).refs.map((ref) => [ref.pointer, ref.data]));
  for (const ref of refs) {
    const data = media.get(ref.pointer);
    if (data === undefined) return false;
    const found = await backend.get('assets', ref.asset);
    if (found === undefined) await backend.put('assets', ref.asset, { format: ASSET_FORMAT, data });
    else if (!isPlainObject(found) || found.format !== ASSET_FORMAT || found.data !== data)
      return false;
  }
  return true;
}

/**
 * Delete a draft when `drop` accepts the stored record. The media lock, which
 * draft writes hold, covers this; `deleteIf` also covers a tab the lock cannot
 * reach. False when the draft is kept.
 */
function dropDraft(
  backend: LocalBackend,
  key: string,
  drop: (record: unknown) => boolean | Promise<boolean>,
): Promise<boolean> {
  return withMediaLock(backend, async () => {
    const record = await backend.get('drafts', key);
    if (record === undefined) return true;
    if (!(await drop(record))) return false;
    if (backend.deleteIf) return backend.deleteIf('drafts', key, (now) => jsonEqual(now, record));
    await backend.delete('drafts', key);
    return true;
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

/**
 * Committed revisions, oldest first, and the keys of records that are damaged.
 * The order is the history's own; `at` only places records outside it.
 */
export async function listRevisions(
  backend: LocalBackend,
  documentId: string,
): Promise<{ revisions: DesignRevision[]; corrupt: string[] }> {
  // The commit records hold the metadata, so no design is read to list them.
  const rows = await backend.list('snapshots', `akdesign-next|${documentId}|`);
  const loose = new Map<string, DesignRevision>();
  const damaged: string[] = [];
  for (const { key, value } of rows)
    if (isRevision(value, documentId)) loose.set(key, value);
    else damaged.push(key);
  const revisions: DesignRevision[] = [];
  let key = nextKey(documentId, null);
  for (let next = loose.get(key); next; next = loose.get(key)) {
    revisions.push(next);
    loose.delete(key);
    key = nextKey(documentId, next.id);
  }
  const rest = [...loose.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { revisions: [...revisions, ...rest], corrupt: damaged };
}

const draftId = (id: string) => `akdesign:${id}`;

/**
 * Keep unsaved work. One record per tab session, rewritten as the person edits.
 * `base` is the saved design the edits started from. `baseHash` replaces it for
 * work that was taken back from a draft of an older design and is still in
 * conflict with the saved one.
 */
export function saveDraft(
  backend: LocalBackend,
  document: DesignDocument,
  options: {
    session: string;
    location: string;
    base: DesignDocument;
    baseHash?: string;
    savedAt: string;
  },
) {
  const { base, baseHash, ...fields } = options;
  return writeDraft(backend, {
    ...fields,
    baseHash: baseHash ?? specHash(base as unknown as JsonValue),
    documentId: draftId(document.id),
    // As it would be written to a file, so a save recognises the same content.
    spec: JSON.parse(JSON.stringify(document)) as JsonValue,
  });
}

export interface RecoverableDraft {
  /** Name it to `discardDesignDraft`. */
  key: string;
  document: DesignDocument;
  savedAt: string;
  session: string;
  /** Content shown; `discardDesignDraft` takes it, so a later rewrite is kept. */
  hash: string;
  /** False when the saved design moved on after the draft was started. */
  current: boolean;
  /** The file it was written for, which a copy of that file may not be. */
  location: string;
  /** `specHash` of the saved design it started from. */
  baseHash: string;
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
        hash: draft.hash,
        current: relation === 'current',
        location: draft.location,
        baseHash: draft.baseHash,
      });
  }
  return { drafts, unreadable };
}

/**
 * Discard a draft offered by `recoverDrafts`, from this copy or another. `shown`
 * is the `hash` the person saw: a draft rewritten since is kept. Without it only
 * a draft this build cannot read is removed. Its media are freed by the next
 * cleanup.
 */
export async function discardDesignDraft(
  backend: LocalBackend,
  key: string,
  shown?: string,
): Promise<{ ok: true } | StoreFailure> {
  if (!key.startsWith(draftId('')))
    return { ok: false, code: 'NOT_FOUND', message: 'that is not the draft of a design' };
  try {
    const dropped = await dropDraft(backend, key, async (record) => {
      const decoded = decodeDraft(record);
      if (shown !== undefined) return !decoded.ok || decoded.draft.hash === shown;
      const read = await readDraft(backend, record);
      return !read.ok || !parseDesign(JSON.stringify(read.draft.spec)).ok;
    });
    if (dropped) return { ok: true };
    return {
      ok: false,
      code: 'REVISION_CONFLICT',
      message: 'the draft holds other work than what was shown, so it is kept; list drafts again',
    };
  } catch (error) {
    return storage(error);
  }
}
