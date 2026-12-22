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
  type LocalBackend,
  scanDrafts,
  storageFailure,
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
const headKey = (id: string) => `akdesign-head|${id}`;
const revisionKey = (id: string, revision: string) => `akdesign-revision|${id}|${revision}`;

const storage = (error: unknown): StoreFailure => ({
  ok: false,
  code: 'STORAGE',
  message: 'the browser could not store the design; keep this tab open and export a copy',
  reason: storageFailure(error),
});

interface Record_ {
  format: typeof FORMAT;
  meta: DesignRevision;
  source: string;
}

async function headOf(backend: LocalBackend, id: string): Promise<DesignRevision | undefined> {
  const found = await backend.get('snapshots', headKey(id));
  return isPlainObject(found) ? (found as unknown as DesignRevision) : undefined;
}

export async function saveDesign(
  backend: LocalBackend,
  document: DesignDocument,
  options: { baseRevision: string | null; actor: DocumentActor; at: string; message?: string },
): Promise<SaveDesignResult> {
  // Only a document that will load again is stored.
  const source = serializeDesign(document);
  if (!parseDesign(source).ok)
    return {
      ok: false,
      code: 'INVALID_DOCUMENT',
      message: 'the design has errors and was not saved',
    };
  const save = async (): Promise<SaveDesignResult> => {
    const head = await headOf(backend, document.id);
    if ((head?.id ?? null) !== options.baseRevision)
      return {
        ok: false,
        code: 'REVISION_CONFLICT',
        message: 'someone else saved this design first; load it and apply your edit again',
        ...(head ? { head } : {}),
      };
    const hash = designHash(document);
    if (head && head.hash === hash && options.message === undefined)
      return { ok: true, revision: head, unchanged: true };
    const fields = {
      documentId: document.id,
      parent: head?.id ?? null,
      hash,
      actor: options.actor,
      at: options.at,
    };
    const meta: DesignRevision = {
      id: revisionIdOf(fields),
      ...fields,
      ...(options.message === undefined ? {} : { message: options.message }),
    };
    const record: Record_ = { format: FORMAT, meta, source };
    // `put`: a retry after an interrupted save writes the same revision again.
    await backend.put('snapshots', revisionKey(document.id, meta.id), record);
    await backend.put('snapshots', headKey(document.id), meta);
    return { ok: true, revision: meta, unchanged: false };
  };
  try {
    return await (backend.exclusive ? backend.exclusive(headKey(document.id), save) : save());
  } catch (error) {
    return storage(error);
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
    if (!isPlainObject(record))
      return { ok: false, code: 'NOT_FOUND', message: 'no such saved design' };
    const { source, meta } = record as unknown as Record_;
    const parsed = typeof source === 'string' ? parseDesign(source) : undefined;
    if (!parsed?.ok || designHash(parsed.document) !== meta.hash)
      return { ok: false, code: 'CORRUPT', message: 'the stored revision failed verification' };
    return { ok: true, document: parsed.document, revision: meta };
  } catch (error) {
    return storage(error);
  }
}

/** Saved revisions, oldest first. */
export async function listRevisions(
  backend: LocalBackend,
  documentId: string,
): Promise<DesignRevision[]> {
  const rows = await backend.list('snapshots', `akdesign-revision|${documentId}|`);
  return rows
    .map((row) => (row.value as Record_).meta)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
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
