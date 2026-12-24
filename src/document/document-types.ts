/**
 * Document identity, revisions and the store contract.
 *
 * A document is a Page Spec with a stable identity and a revision history.
 * The spec is the only authored state: what a person or an agent saves is a
 * spec, and a revision records who saved which content on top of which
 * revision. Transient view state (the editor mode, the selection, the scroll
 * position, which panels are open) is not authored state; it never enters a
 * spec, a revision or a content hash (`DocumentViewState`).
 *
 * `DocumentStore` is the one load/save/revision interface the HTML editor, a
 * local studio and a cloud service share. Saves are optimistic: each names
 * the revision it was made on (`baseRevision`), and a store refuses a save
 * whose base is no longer the head with a typed conflict instead of
 * overwriting someone else's edit.
 */

import type { Diagnostic } from '../diagnostics.js';
import type { JsonValue } from '../json.js';

/** A document id: lowercase letters, digits and dashes, 1 to 64 characters. */
export type DocumentId = string;

/** Who made a revision. */
export interface DocumentActor {
  kind: 'person' | 'agent' | 'system';
  /** A display name or handle; never a secret. */
  name?: string;
}

/** One saved revision of a document. Immutable once written. */
/** How to go on after a write that the folder refused. */
export const NOT_WRITABLE_NEXT =
  'nothing was written. Make the folder writable; then read the document again and repeat the change';

/** The same where a copy of the file elsewhere would take the change: it carries no history. */
export const NOT_WRITABLE_OR_COPY_NEXT =
  'nothing was written. Make the folder writable, or copy the file to a folder you can write in; then read the document again and repeat the change';

export interface RevisionMeta {
  /** Revision id, derived from the fields below, so it is stable across stores. */
  id: string;
  documentId: DocumentId;
  /** The revision this one was saved on; null for the first. */
  parent: string | null;
  /** `specHash` of the saved spec: content identity, independent of key order. */
  hash: string;
  /** Page Spec schema version the saved spec is written in. */
  specVersion: number;
  /** The schema version the input arrived in, when the save migrated it. */
  migratedFrom?: number;
  actor: DocumentActor;
  /** ISO 8601 timestamp of the save. */
  at: string;
  /** Optional one-line note, such as "updated Q3 figures". */
  message?: string;
  /**
   * Set on what a store shows of a file it could not record, such as in a
   * folder that cannot be written. No save can be based on it.
   */
  unrecorded?: true;
}

/** A document at one revision. */
export interface DocumentSnapshot {
  id: DocumentId;
  spec: JsonValue;
  revision: RevisionMeta;
}

export interface SaveRequest {
  id: DocumentId;
  /** The Page Spec to save, as text (YAML or JSON) or parsed. */
  spec: unknown;
  /**
   * The head revision this edit was made on; null to create the document.
   * A different current head refuses the save with `REVISION_CONFLICT`.
   */
  baseRevision: string | null;
  actor: DocumentActor;
  /** Timestamp to record; the store's clock when omitted. */
  at?: string;
  message?: string;
}

export type StoreErrorCode =
  /** No document has this id, or no revision has this id. */
  | 'DOCUMENT_NOT_FOUND'
  /** The save names a base revision that is not the head (or creates an existing document). */
  | 'REVISION_CONFLICT'
  /** The spec or the request does not validate; `diagnostics` holds paths. */
  | 'INVALID_DOCUMENT';

export interface StoreError {
  ok: false;
  code: StoreErrorCode;
  message: string;
  diagnostics: Diagnostic[];
  /** With `REVISION_CONFLICT`: the current head, so the caller can re-read and rebase. */
  head?: RevisionMeta;
}

export type LoadResult =
  | {
      ok: true;
      document: DocumentSnapshot;
      /**
       * Hash of `document.spec` as returned. It equals `document.revision.hash`
       * (the hash of the spec as stored) unless `migrated` is not empty: a
       * revision saved in an older schema version is upgraded on load, and its
       * stored history and hash are never rewritten. Compare against this hash.
       */
      hash: string;
      /** Migrations applied while loading a spec saved in an older schema version. */
      migrated: string[];
    }
  | StoreError;

export type SaveResult =
  | {
      ok: true;
      document: DocumentSnapshot;
      /** True when the content equals the head: no new revision was written. */
      unchanged: boolean;
      /** Non-error diagnostics of the saved spec. */
      diagnostics: Diagnostic[];
    }
  | StoreError;

export interface ListRevisionsOptions {
  /** At most this many revisions, newest first. Default 50. */
  limit?: number;
  /** Only revisions older than this revision id, for paging. */
  before?: string;
}

export type ListRevisionsResult = { ok: true; revisions: RevisionMeta[] } | StoreError;

/**
 * The storage seam. An in-memory store (`createMemoryDocumentStore`) is the
 * reference implementation; a file, IndexedDB or cloud adapter implements the
 * same contract and passes the same tests.
 */
export interface DocumentStore {
  /** The head revision, or the revision named by `revision`. */
  load(id: DocumentId, options?: { revision?: string }): Promise<LoadResult>;
  /** Validate and save a new revision on `baseRevision`. */
  save(request: SaveRequest): Promise<SaveResult>;
  /** Revision metadata, newest first. */
  revisions(id: DocumentId, options?: ListRevisionsOptions): Promise<ListRevisionsResult>;
  /**
   * Every block, slide and object id any revision has held, so a new node never
   * takes one. Kept by the store, so an edit does not reread the history. A
   * store without it reserves only the previous revision's ids.
   */
  usedIds?(id: DocumentId): Promise<ReadonlySet<string>>;
}

/** Editor modes. */
export type DocumentMode = 'read' | 'edit' | 'review';

/**
 * Transient view state of an open document. It belongs to one viewer and one
 * session: stores never receive it, and it never changes a spec or a hash.
 */
export interface DocumentViewState {
  mode: DocumentMode;
  /** The focused block, by id. */
  focus?: string;
  /** Collapsed block ids in the editor outline. */
  collapsed?: string[];
  /** Vertical scroll position in CSS pixels. */
  scroll?: number;
}
