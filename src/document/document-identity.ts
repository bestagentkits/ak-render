/**
 * Document and revision identity.
 *
 * Ids are derived, never random, so the same inputs name the same document
 * or revision in every store and on every platform (`stableHash` is 32-bit
 * integer math, identical in Node, a browser and the Worker).
 */

import { stableHash } from '../hash.js';
import type { DocumentActor, DocumentId, DocumentViewState } from './document-types.js';

const DOCUMENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export function isDocumentId(value: unknown): value is DocumentId {
  return typeof value === 'string' && DOCUMENT_ID.test(value);
}

/**
 * A document id from a seed the caller controls, such as a file's first path
 * or an import key: `doc-` and 14 base36 characters. The same seed gives the
 * same id. Use a stored id, not a new seed, once a document exists.
 */
export function documentIdFrom(seed: string): DocumentId {
  return `doc-${stableHash(`document|${seed}`)}`;
}

/** The id of a revision: a hash of everything the revision records. */
export function revisionIdOf(fields: {
  documentId: DocumentId;
  parent: string | null;
  hash: string;
  actor: DocumentActor;
  at: string;
}): string {
  const actor = `${fields.actor.kind}:${fields.actor.name ?? ''}`;
  return `r-${stableHash([fields.documentId, fields.parent ?? '', fields.hash, actor, fields.at].join('|'))}`;
}

const MODES = new Set(['read', 'edit', 'review']);

/**
 * A clean view state from untrusted input (a URL fragment, local storage).
 * Unknown keys are dropped and a bad mode falls back to `read`, so restoring
 * view state can never inject authored content.
 */
export function viewStateOf(input: unknown): DocumentViewState {
  const record =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const mode = typeof record.mode === 'string' && MODES.has(record.mode) ? record.mode : 'read';
  const state: DocumentViewState = { mode: mode as DocumentViewState['mode'] };
  if (typeof record.focus === 'string' && DOCUMENT_ID.test(record.focus))
    state.focus = record.focus;
  if (Array.isArray(record.collapsed)) {
    state.collapsed = record.collapsed
      .filter((id): id is string => typeof id === 'string' && DOCUMENT_ID.test(id))
      .slice(0, 500);
  }
  if (typeof record.scroll === 'number' && Number.isFinite(record.scroll) && record.scroll >= 0) {
    state.scroll = Math.round(record.scroll);
  }
  return state;
}
