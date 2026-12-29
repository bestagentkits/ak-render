/**
 * `ak-render.document/v1`: persistent documents with immutable revisions
 * (ADR 0006). Shared by the REST routes, the remote MCP `document` tool and
 * the two Durable Object classes, so every surface answers the same shapes.
 *
 * Experimental documents require `DOCUMENTS_ENABLED=1` and the document
 * bindings (see `documentsState`). Local compilation never
 * needs it; any revision can be exported and compiled offline.
 *
 * No Node-only import: the Worker bundles this module.
 */

import type { DurableObjectNamespace, Env, R2Bucket } from './bindings.js';
import { MAX_REQUEST_BYTES } from './config.js';

export const DOCUMENT_SCHEMA = 'ak-render.document/v1';
export const DOCUMENT_EXPORT_SCHEMA = 'ak-render.document-export/v1';

/**
 * Quota and retention defaults (owner decision 5 of ADR 0006 leaves them to
 * this issue). Checked before anything is written.
 */
export const DOCUMENT_LIMITS = {
  /** Canonical JSON of one revision's spec, the same ceiling as a request body. */
  specBytes: MAX_REQUEST_BYTES,
  /** Documents one Personal owner holds, deleted ones included until purged. */
  documentsPerOwner: 100,
  /** Unique spec bodies one owner stores, across all documents and revisions. */
  storedBytesPerOwner: 50 * 1024 * 1024,
  /** Revisions one document holds. Revisions are never pruned while it lives. */
  revisionsPerDocument: 1000,
  /** Characters of a revision summary. */
  summaryChars: 200,
  /** Characters of a document title (taken from the spec's `title`). */
  titleChars: 200,
  /** Page size of `list` and `history`. */
  pageDefault: 20,
  pageMax: 100,
  /** An export bundle's spec bodies, so a reply stays a reasonable size. */
  exportBytes: 8 * 1024 * 1024,
  /** Revisions an import may carry; each one is validated and compiled. */
  importRevisions: 100,
  /** Soft-delete restore window; the document is purged after it. */
  softDeleteDays: 30,
  /** Idempotency keys remembered per document (and per owner for create). */
  idempotencyKeys: 64,
  /** How long an idempotency key replays its first outcome. */
  idempotencyHours: 24,
  /** Characters of an idempotency key. */
  idempotencyKeyChars: 128,
  /** Explicit grants and live link shares one document holds. */
  grantsPerDocument: 50,
  /** A separate, bounded conversation in the document object, never a revision. */
  reviewChars: 1000,
  reviewsPerDocument: 200,
  reviewBytes: 96 * 1024,
  /** Events that reading alone can add to one document's audit chain. */
  readerAuditEvents: 1_000,
  sharesPerDocument: 20,
  shareDaysDefault: 30,
  shareDaysMax: 365,
  /** Characters of a user id named in a grant. */
  userIdChars: 128,
  /** Changed block ids a conflict answer names, at most. */
  conflictBlocks: 100,
} as const;

export const DOC_ERROR_STATUS = {
  DOC_BAD_REQUEST: 400,
  DOC_FORBIDDEN: 403,
  DOC_NOT_FOUND: 404,
  DOC_CONFLICT: 409,
  DOC_REJECTED: 422,
  DOC_QUOTA: 413,
  DOC_UNAVAILABLE: 503,
} as const;

export type DocErrorCode = keyof typeof DOC_ERROR_STATUS;

/** The refusal every documents surface answers, live-preview style. */
export interface DocRefusal {
  ok: false;
  code: DocErrorCode;
  message: string;
  /** DOC_CONFLICT: the head the caller must re-read. */
  currentRevision?: number;
  /** DOC_CONFLICT: top-level block keys changed since `baseRevision`. */
  changedBlocks?: string[];
  /** DOC_CONFLICT: blocks inside other blocks that changed since `baseRevision`. */
  changedNested?: string[];
  /** DOC_CONFLICT: something outside `blocks` (title, theme, policy) changed too. */
  changedFrame?: boolean;
  /** DOC_REJECTED: what the compiler or validator found. */
  diagnostics?: unknown[];
  /** A machine-readable cause, where one code covers several. */
  reason?: string;
  /** Overrides the status for a count quota (429) versus a size quota (413). */
  status?: number;
}

export function docRefusal(
  code: DocErrorCode,
  message: string,
  extra: Omit<DocRefusal, 'ok' | 'code' | 'message'> = {},
): DocRefusal {
  return { ok: false, code, message, ...extra };
}

export function isDocRefusal(value: unknown): value is DocRefusal {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { ok?: unknown }).ok === false &&
    typeof (value as { code?: unknown }).code === 'string' &&
    (value as { code: string }).code in DOC_ERROR_STATUS
  );
}

export function refusalStatus(refusal: DocRefusal): number {
  return refusal.status ?? DOC_ERROR_STATUS[refusal.code];
}

/** A refusal without its internal status override, as callers see it. */
export function publicRefusal(refusal: DocRefusal): Omit<DocRefusal, 'status'> {
  const { status: _status, ...rest } = refusal;
  return rest;
}

// --- identity ---------------------------------------------------------------

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';

/** `doc_` + 128 random bits in Crockford base32 (26 characters, lower case). */
export const DOCUMENT_ID_PATTERN = /^doc_[0-9abcdefghjkmnpqrstvwxyz]{26}$/u;

export function newDocumentId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let out = '';
  // 26 symbols × 5 bits = 130 bits: the top two bits are always zero.
  for (let index = 25; index >= 0; index -= 1) {
    out += CROCKFORD[Number((bits >> BigInt(index * 5)) & 31n)];
  }
  return `doc_${out}`;
}

/** Who made a revision. `via` is the surface: REST is a user, MCP an agent. */
export interface DocActor {
  userId: string;
  via: 'user' | 'agent';
  client?: 'rest' | 'mcp';
}

export type RevisionKind = 'edit' | 'restore' | 'import';

/** One immutable revision's metadata. The spec body lives in R2 under `specHash`. */
export interface RevisionRecord {
  revision: number;
  baseRevision: number;
  actor: DocActor;
  at: string;
  summary: string;
  /** `sha256:<hex>` of the canonical JSON spec. */
  specHash: string;
  specBytes: number;
  kind: RevisionKind;
  /** restore: the revision whose body this one reuses. */
  restoredFrom?: number;
  /** Top-level block keys this revision changed against the previous one. */
  changedBlocks: string[];
  /** Whether it changed anything outside `blocks` (title, theme, policy…). */
  changedFrame: boolean;
}

export type DocumentOwner = { kind: 'personal'; userId: string } | { kind: 'workspace'; workspaceId: string };

/** `restricted`: explicit grants only. `workspace`: every current member reads. */
export type DocumentVisibility = 'restricted' | 'workspace';

export interface DocumentGrant {
  userId: string;
  role: 'viewer' | 'editor';
  /** Kept as an extension of viewer so a rolled-back Worker can still rank the grant. */
  review?: true;
  at: string;
  by: string;
  /** A transfer suspends every grant until the new manager confirms it again. */
  suspended?: boolean;
}

export interface DocumentShare {
  /** The capability. Never written to the audit log. */
  id: string;
  revision: number;
  createdBy: string;
  createdAt: string;
  /** When a manager last vouched for it, by confirming. */
  confirmedAt?: string;
  expiresAt: string;
  revokedAt?: string;
  suspended?: boolean;
}

/**
 * One document's head metadata, kept in its Durable Object. The optional fields
 * arrived with ownership (#298): a record written before has none of them and
 * reads as a Personal, restricted document with no grants.
 */
export interface DocumentMeta {
  schema: 1;
  documentId: string;
  owner: DocumentOwner;
  visibility: DocumentVisibility;
  title: string;
  createdAt: string;
  updatedAt: string;
  headRevision: number;
  /** Bytes of the unique spec bodies this document stored. */
  storedBytes: number;
  deletedAt?: string;
  /** Owner index object name, so the document can report to it. */
  ownerIndex: string;
  /** Fingerprint of the create or import call, for its idempotent replay. */
  createFingerprint: string;
  deck?: true;
  canvas?: true;
  grants?: DocumentGrant[];
  /** Designated managers of a Workspace-owned document. */
  managers?: { userId: string; at: string }[];
  shares?: DocumentShare[];
}

/** What a Workspace Admin without content access sees: no title, spec or summary. */
export interface DocumentMetadataView {
  documentId: string;
  owner: { kind: 'personal' } | { kind: 'workspace'; workspaceId: string };
  visibility: DocumentVisibility;
  createdAt: string;
  updatedAt: string;
  headRevision: number;
  storedBytes: number;
  deletedAt?: string;
}

/** What `get`, `create` and every write answer about a document. */
export interface DocumentView extends DocumentMetadataView {
  canvas?: true;
  title: string;
}

export function metadataViewOf(meta: DocumentMeta): DocumentMetadataView {
  return {
    documentId: meta.documentId,
    // A Personal owner's user id is the caller's own or private; never echoed.
    owner:
      meta.owner.kind === 'personal' ? { kind: 'personal' } : { kind: 'workspace', workspaceId: meta.owner.workspaceId },
    visibility: meta.visibility,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    headRevision: meta.headRevision,
    storedBytes: meta.storedBytes,
    ...(meta.deletedAt === undefined ? {} : { deletedAt: meta.deletedAt }),
  };
}

export function viewOf(meta: DocumentMeta): DocumentView {
  return { ...metadataViewOf(meta), title: meta.title, ...(meta.canvas ? {canvas: true} : {}) };
}

/** The R2 key of one spec body: content-addressed under its document. */
export function bodyKey(documentId: string, specHash: string): string {
  return `doc/${documentId}/spec/${specHash.replace(/^sha256:/u, '')}.json`;
}

// --- availability -----------------------------------------------------------

export type DocumentsEnv = Env & {
  DOCUMENTS: DurableObjectNamespace;
  DOCUMENT_OWNERS: DurableObjectNamespace;
  DOCUMENT_BODIES: R2Bucket;
};

/**
 * `off`: the flag is not `1`, so routes are 404 and the tool is not listed.
 * `unbound`: the flag is on but a binding is missing, so every
 * call answers DOC_UNAVAILABLE. `on`: served.
 */
export function documentsState(env: Env): 'off' | 'unbound' | 'on' {
  if (!documentsListed(env)) return 'off';
  return env.DOCUMENTS !== undefined && env.DOCUMENT_OWNERS !== undefined && env.DOCUMENT_BODIES !== undefined
    ? 'on'
    : 'unbound';
}

/** Whether the flag is on, so `/mcp` lists the `document` tool. */
export function documentsListed(env: Pick<Env, 'DOCUMENTS_ENABLED'>): boolean {
  return env.DOCUMENTS_ENABLED === '1';
}

export function documentsAvailable(env: Env): env is DocumentsEnv {
  return documentsState(env) === 'on';
}
