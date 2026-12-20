/**
 * Documents operations shared by the REST routes and the remote MCP
 * `document` tool, so both surfaces run one code path behind one policy
 * function (`authorizeDocument`). Each operation answers `{ status, body }`:
 * the success body, or a `DocRefusal`.
 *
 * The caller is authenticated before anything here runs. A principal without
 * a user, or on the free tier, is refused before any storage is touched; a
 * malformed or foreign document id answers like a missing document.
 */

import { sha256Hex } from '../../../src/hash.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../../../src/json.js';
import type { Principal } from './auth.js';
import {
  authorizeDocument,
  callerOf,
  type DocActor,
  type DocRefusal,
  DOCUMENT_EXPORT_SCHEMA,
  DOCUMENT_ID_PATTERN,
  DOCUMENT_LIMITS,
  type DocumentsEnv,
  docRefusal,
  isDocRefusal,
  newDocumentId,
  publicRefusal,
  refusalStatus,
} from './document-contract.js';
import type { InitRevision } from './document-object.js';
import { callOwnerIndex, ownerIndexName } from './document-owner-object.js';
import { hashSpec, prepareSpec } from './document-spec.js';

export interface DocAnswer {
  status: number;
  body: unknown;
}

const answer = (refusal: DocRefusal): DocAnswer => ({
  status: refusalStatus(refusal),
  body: publicRefusal(refusal),
});

/** Operations a document object answers. */
export type DocumentOp =
  | 'get'
  | 'history'
  | 'diff'
  | 'export'
  | 'write'
  | 'restore'
  | 'delete'
  | 'undelete';

async function callDocument(
  env: DocumentsEnv,
  documentId: string,
  op: DocumentOp | 'init',
  body: Record<string, unknown>,
): Promise<DocAnswer> {
  try {
    const stub = env.DOCUMENTS.get(env.DOCUMENTS.idFromName(documentId));
    const response = await stub.fetch(
      new Request(`https://doc.internal/internal/${op}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    const value = (await response.json()) as unknown;
    return { status: response.status, body: isDocRefusal(value) ? publicRefusal(value) : value };
  } catch {
    return answer(docRefusal('DOC_UNAVAILABLE', 'document storage is unavailable; retry shortly'));
  }
}

/** Run one operation on an existing document. */
export async function documentOp(
  env: DocumentsEnv,
  principal: Principal,
  actor: DocActor | undefined,
  documentId: string,
  op: DocumentOp,
  args: Record<string, unknown> = {},
): Promise<DocAnswer> {
  const caller = callerOf(principal);
  // Gate the principal first: a license-only or free principal learns nothing
  // about ids. Then an id outside the grammar is a missing document.
  const gate = authorizeDocument(caller, 'list');
  if (isDocRefusal(gate)) return answer(gate);
  if (!DOCUMENT_ID_PATTERN.test(documentId)) return answer(docRefusal('DOC_NOT_FOUND', 'no such document'));
  return callDocument(env, documentId, op, { ...args, caller, ...(actor === undefined ? {} : { actor }) });
}

function summaryOf(value: unknown): string | DocRefusal {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.trim().length > DOCUMENT_LIMITS.summaryChars) {
    return docRefusal('DOC_BAD_REQUEST', `summary must be a string of at most ${DOCUMENT_LIMITS.summaryChars} characters`);
  }
  return value.trim();
}

function keyOf(value: unknown): string | undefined | DocRefusal {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '' || value.length > DOCUMENT_LIMITS.idempotencyKeyChars) {
    return docRefusal('DOC_BAD_REQUEST', `idempotencyKey must be 1 to ${DOCUMENT_LIMITS.idempotencyKeyChars} characters`);
  }
  return value;
}

/**
 * Create (one revision) or import (several): validate every revision, reserve
 * the owner's slot and bytes, then initialise a fresh document object.
 */
async function createDocument(
  env: DocumentsEnv,
  principal: Principal,
  actor: DocActor,
  action: 'create' | 'import',
  revisions: InitRevision[],
  idempotencyKey: string | undefined,
  fingerprintSource: unknown,
): Promise<DocAnswer> {
  const allowed = authorizeDocument(callerOf(principal), action);
  if (isDocRefusal(allowed)) return answer(allowed);
  const ownerIndex = await ownerIndexName(allowed.userId);
  const fingerprint = await sha256Hex(canonicalStringify({ action, source: fingerprintSource as JsonValue }));
  const unique = new Map<string, number>();
  for (const revision of revisions) {
    const hashed = await hashSpec(revision.spec);
    unique.set(hashed.specHash, hashed.specBytes);
  }
  const bytes = [...unique.values()].reduce((sum, value) => sum + value, 0);
  const reserved = await callOwnerIndex<{ documentId: string; replay: boolean; reserved?: boolean }>(
    env.DOCUMENT_OWNERS,
    ownerIndex,
    'reserve',
    {
      documentId: newDocumentId(),
      bytes,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey, fingerprint }),
    },
  );
  if (isDocRefusal(reserved)) return answer(reserved);
  const result = await callDocument(env, reserved.documentId, 'init', {
    caller: callerOf(principal),
    actor,
    documentId: reserved.documentId,
    ownerIndex,
    fingerprint,
    revisions,
  });
  // Forget the slot this call reserved: a fresh create, or a replay whose
  // earlier attempt failed and was forgotten, so the index reserved it again.
  if (result.status >= 400 && (!reserved.replay || reserved.reserved === true)) {
    await callOwnerIndex(env.DOCUMENT_OWNERS, ownerIndex, 'forget', { documentId: reserved.documentId });
  }
  return result;
}

export async function createFromSpec(
  env: DocumentsEnv,
  principal: Principal,
  actor: DocActor,
  args: Record<string, unknown>,
): Promise<DocAnswer> {
  const gate = authorizeDocument(callerOf(principal), 'create');
  if (isDocRefusal(gate)) return answer(gate);
  const summary = summaryOf(args.summary);
  if (isDocRefusal(summary)) return answer(summary);
  const key = keyOf(args.idempotencyKey);
  if (isDocRefusal(key)) return answer(key);
  const prepared = await prepareSpec({ spec: args.spec });
  if (isDocRefusal(prepared)) return answer(prepared);
  return createDocument(
    env,
    principal,
    actor,
    'create',
    [{ spec: prepared.spec, summary, kind: 'edit' }],
    key,
    { specHash: prepared.specHash, summary },
  );
}

/**
 * Import an `ak-render.document-export/v1` bundle as a new document: every
 * revision in order, each body checked against its hash and compiled again.
 */
export async function importBundle(
  env: DocumentsEnv,
  principal: Principal,
  actor: DocActor,
  args: Record<string, unknown>,
): Promise<DocAnswer> {
  const gate = authorizeDocument(callerOf(principal), 'import');
  if (isDocRefusal(gate)) return answer(gate);
  const key = keyOf(args.idempotencyKey);
  if (isDocRefusal(key)) return answer(key);
  const bundle = args.bundle;
  if (!isPlainObject(bundle) || bundle.schema !== DOCUMENT_EXPORT_SCHEMA) {
    return answer(docRefusal('DOC_BAD_REQUEST', `bundle must be an ${DOCUMENT_EXPORT_SCHEMA} export`));
  }
  const listed = bundle.revisions;
  const bodies = bundle.bodies;
  if (!Array.isArray(listed) || listed.length === 0 || !isPlainObject(bodies)) {
    return answer(docRefusal('DOC_BAD_REQUEST', 'bundle needs revisions and bodies'));
  }
  if (listed.length > DOCUMENT_LIMITS.importRevisions) {
    return answer(
      docRefusal('DOC_QUOTA', `an import carries at most ${DOCUMENT_LIMITS.importRevisions} revisions`, { status: 429 }),
    );
  }
  const revisions: InitRevision[] = [];
  const hashes: string[] = [];
  const checked = new Map<string, JsonValue>();
  for (const [index, entry] of listed.entries()) {
    const specHash = isPlainObject(entry) ? entry.specHash : undefined;
    if (typeof specHash !== 'string' || !Object.hasOwn(bodies, specHash)) {
      return answer(docRefusal('DOC_BAD_REQUEST', `revisions[${index}] names no body in the bundle`));
    }
    hashes.push(specHash);
    let spec = checked.get(specHash);
    if (spec === undefined) {
      const prepared = await prepareSpec({ spec: bodies[specHash] });
      if (isDocRefusal(prepared)) return answer({ ...prepared, message: `revisions[${index}]: ${prepared.message}` });
      if (prepared.specHash !== specHash) {
        return answer(docRefusal('DOC_REJECTED', `revisions[${index}]: the body does not match its specHash`));
      }
      spec = prepared.spec;
      checked.set(specHash, spec);
    }
    const summary = summaryOf(isPlainObject(entry) ? entry.summary : undefined);
    if (isDocRefusal(summary)) return answer({ ...summary, message: `revisions[${index}]: ${summary.message}` });
    revisions.push({ spec, summary, kind: 'import' });
  }
  return createDocument(env, principal, actor, 'import', revisions, key, {
    hashes,
    summaries: revisions.map((revision) => revision.summary),
  });
}

export async function listDocuments(
  env: DocumentsEnv,
  principal: Principal,
  args: { cursor?: unknown; limit?: unknown; deleted?: unknown },
): Promise<DocAnswer> {
  const allowed = authorizeDocument(callerOf(principal), 'list');
  if (isDocRefusal(allowed)) return answer(allowed);
  if (args.cursor !== undefined && typeof args.cursor !== 'string') {
    return answer(docRefusal('DOC_BAD_REQUEST', 'cursor must come from a previous list answer'));
  }
  const limit = args.limit === undefined ? undefined : Number(args.limit);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    return answer(docRefusal('DOC_BAD_REQUEST', `limit must be 1 to ${DOCUMENT_LIMITS.pageMax}`));
  }
  const listed = await callOwnerIndex<{ documents: unknown[]; nextCursor?: string }>(
    env.DOCUMENT_OWNERS,
    await ownerIndexName(allowed.userId),
    'list',
    {
      ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
      ...(limit === undefined ? {} : { limit }),
      deleted: args.deleted === true,
    },
  );
  if (isDocRefusal(listed)) return answer(listed);
  return { status: 200, body: { ok: true, ...listed } };
}
