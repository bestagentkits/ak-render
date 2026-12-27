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

import { isCanvas } from './document-canvas.js';
import { isDeckSpec } from '../../../src/document/document-kind.js';
import { sha256Hex } from '../../../src/hash.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../../../src/json.js';
import type { Principal } from './auth.js';
import {
  type DocActor,
  type DocRefusal,
  DOCUMENT_EXPORT_SCHEMA,
  DOCUMENT_ID_PATTERN,
  DOCUMENT_LIMITS,
  type DocumentOwner,
  type DocumentsEnv,
  type DocumentVisibility,
  docRefusal,
  isDocRefusal,
  newDocumentId,
  publicRefusal,
  refusalStatus,
} from './document-contract.js';
import type { DocumentOp, InitRevision } from './document-object.js';
import { callOwnerIndex, ownerIndexName } from './document-owner-object.js';
import { authorizeCaller, type DocCaller } from './document-policy.js';
import { hashSpec, prepareSpec } from './document-spec.js';
import {
  asMember,
  badWorkspaceId,
  isWorkspaceId,
  lookupMembership,
  type Memberships,
  membershipKey,
} from './document-workspace.js';

export interface DocAnswer {
  status: number;
  body: unknown;
  /** The object never answered, so whether it committed is not known. */
  unknown?: true;
}

const answer = (refusal: DocRefusal): DocAnswer => ({
  status: refusalStatus(refusal),
  body: publicRefusal(refusal),
});

export type { DocumentOp };

/** The caller as the policy sees it, from an authenticated principal. */
export function callerOf(principal: Principal, surface: DocCaller['surface']): DocCaller {
  return {
    surface,
    ...(principal.userId === undefined ? {} : { userId: principal.userId }),
    ...(principal.tier === undefined ? {} : { tier: principal.tier }),
    ...(principal.delegated === true ? { delegated: true } : {}),
    ...(principal.scopes.includes('share') ? { share: true } : {}),
  };
}

/** The caller, one other party and the listed manager, plus retries after a concurrent change. */
const MEMBERSHIP_ROUNDS = 8;

/**
 * Changes that can let more people see a document. They turn on who is a member
 * now, not up to a minute ago, and a transfer cannot be taken back, so their
 * lookups skip the cache and are refused when the service cannot answer. A
 * visibility change asks for this itself, and only when it widens.
 */
const UNCACHED: ReadonlySet<DocumentOp | 'init'> = new Set([
  'transfer',
  'grant',
  'share',
  'confirm-share',
  'appoint-manager',
  // Brings a document back for everyone who could see it.
  'undelete',
]);

const unreachable = () => answer(docRefusal('DOC_UNAVAILABLE', 'document storage is unavailable; retry shortly'));

/**
 * One call to a document object. When it names a membership it needs, the
 * Worker resolves that one and calls again. `memberships` and
 * `membershipsFresh` are set here, after any request argument in `body`, so a
 * client cannot supply them.
 */
async function callDocument(
  env: DocumentsEnv,
  documentId: string,
  op: DocumentOp | 'init',
  body: Record<string, unknown>,
  now: number,
  resolved: Memberships = {},
): Promise<DocAnswer> {
  const memberships: Memberships = { ...resolved };
  const requester = (body.caller as DocCaller).userId ?? '';
  let fresh = UNCACHED.has(op);
  try {
    const stub = env.DOCUMENTS.get(env.DOCUMENTS.idFromName(documentId));
    for (let round = 0; round < MEMBERSHIP_ROUNDS; round += 1) {
      const response = await stub.fetch(
        new Request(`https://doc.internal/internal/${op}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...body, memberships, membershipsFresh: fresh }),
        }),
      );
      const value = (await response.json()) as { needsMembership?: { workspaceId: string; userId: string; fresh?: boolean } };
      const need = value.needsMembership;
      if (need === undefined) {
        return { status: response.status, body: isDocRefusal(value) ? publicRefusal(value) : value };
      }
      fresh ||= need.fresh === true;
      memberships[membershipKey(need.workspaceId, need.userId)] =
        (await lookupMembership(env, requester, need.workspaceId, need.userId, now, {
          fresh,
        })) ?? null;
    }
    return unreachable();
  } catch {
    return { ...unreachable(), unknown: true };
  }
}

/** Run one operation on an existing document. */
export async function documentOp(
  env: DocumentsEnv,
  caller: DocCaller,
  actor: DocActor | undefined,
  documentId: string,
  op: DocumentOp,
  args: Record<string, unknown>,
  now: number,
  resolved?: Memberships,
): Promise<DocAnswer> {
  // Gate the principal first: a license-only or free principal learns nothing
  // about ids. Then an id outside the grammar is a missing document.
  const gate = authorizeCaller(caller);
  if (!('userId' in gate)) return answer(gate);
  if (!DOCUMENT_ID_PATTERN.test(documentId)) return answer(docRefusal('DOC_NOT_FOUND', 'no such document'));
  const body = { ...args, caller, ...(actor === undefined ? {} : { actor }) };
  return callDocument(env, documentId, op, body, now, resolved);
}

/** The owner scope a create, import or list names, with the caller's membership checked. */
async function scopeOf(
  env: DocumentsEnv,
  userId: string,
  workspaceId: unknown,
  now: number,
): Promise<{ ok: true; owner: DocumentOwner; memberships: Memberships } | DocRefusal> {
  if (workspaceId === undefined) return { ok: true, owner: { kind: 'personal', userId }, memberships: {} };
  if (!isWorkspaceId(workspaceId)) return badWorkspaceId();
  const member = asMember(env, workspaceId, await lookupMembership(env, userId, workspaceId, userId, now));
  if (isDocRefusal(member)) return member;
  return {
    ok: true,
    owner: { kind: 'workspace', workspaceId },
    memberships: { [membershipKey(workspaceId, userId)]: member.membership },
  };
}

/**
 * A new Workspace document is restricted unless an interactive person asks for
 * `workspace` with the share grant: agents do not choose visibility (ADR 0006).
 */
function visibilityOf(caller: DocCaller, owner: DocumentOwner, value: unknown): DocumentVisibility | DocRefusal {
  if (value === undefined || value === 'restricted') return 'restricted';
  if (value !== 'workspace' || owner.kind !== 'workspace') {
    return docRefusal('DOC_BAD_REQUEST', 'visibility is "restricted", or "workspace" for a Workspace document');
  }
  if (caller.surface !== 'rest' || caller.delegated === true) {
    return docRefusal('DOC_FORBIDDEN', 'agent tools and OAuth client tokens create restricted documents only', {
      reason: 'agent_not_allowed',
    });
  }
  if (caller.share !== true) {
    return docRefusal('DOC_FORBIDDEN', 'Workspace visibility needs the share grant', { reason: 'scope' });
  }
  return 'workspace';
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
  caller: DocCaller & { userId: string },
  actor: DocActor,
  action: 'create' | 'import',
  revisions: InitRevision[],
  args: Record<string, unknown>,
  idempotencyKey: string | undefined,
  fingerprintSource: unknown,
  now: number,
): Promise<DocAnswer> {
  const scope = await scopeOf(env, caller.userId, args.workspaceId, now);
  if (isDocRefusal(scope)) return answer(scope);
  const { owner } = scope;
  const visibility = visibilityOf(caller, owner, args.visibility);
  if (isDocRefusal(visibility)) return answer(visibility);
  const ownerIndex = await ownerIndexName(owner);
  const fingerprint = await sha256Hex(
    canonicalStringify({
      action,
      source: fingerprintSource as JsonValue,
      // Personal fingerprints keep the shape already stored.
      ...(owner.kind === 'workspace' ? { visibility, userId: caller.userId } : {}),
    }),
  );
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
      // A Workspace index is shared, so each member's keys are kept apart.
      ...(idempotencyKey === undefined
        ? {}
        : {
            idempotencyKey,
            fingerprint,
            ...(owner.kind === 'workspace' ? { idempotencyScope: caller.userId } : {}),
          }),
    },
  );
  if (isDocRefusal(reserved)) return answer(reserved);
  const init = {
    caller,
    actor,
    documentId: reserved.documentId,
    owner,
    visibility,
    ownerIndex,
    fingerprint,
    revisions,
  };
  const result = await callDocument(env, reserved.documentId, 'init', init, now, scope.memberships);
  // The create may have committed: keep its slot, which init's own sync fills
  // in and which otherwise expires.
  if (result.unknown === true) {
    return answer(
      docRefusal(
        'DOC_UNAVAILABLE',
        'document storage did not answer, so the document may have been created: check your documents before retrying, or retry with the same idempotencyKey',
      ),
    );
  }
  // Forget the slot this call reserved: a fresh create, or a replay whose
  // earlier attempt failed and was forgotten, so the index reserved it again.
  // A replay of a document that has since moved holds no slot here either.
  const { moved, ...body } = result.body as { moved?: true };
  const failed = result.status >= 400 && (!reserved.replay || reserved.reserved === true);
  if (failed || (moved === true && reserved.reserved === true)) {
    await callOwnerIndex(env.DOCUMENT_OWNERS, ownerIndex, 'forget', { documentId: reserved.documentId });
  }
  return { status: result.status, body };
}

export async function createFromSpec(
  env: DocumentsEnv,
  caller: DocCaller,
  actor: DocActor,
  args: Record<string, unknown>,
  now: number,
): Promise<DocAnswer> {
  const gate = authorizeCaller(caller);
  if (!('userId' in gate)) return answer(gate);
  const summary = summaryOf(args.summary);
  if (isDocRefusal(summary)) return answer(summary);
  const key = keyOf(args.idempotencyKey);
  if (isDocRefusal(key)) return answer(key);
  if (isCanvas(args.spec) && (args.canvas !== true || caller.surface !== 'rest' || caller.delegated))
    return answer(docRefusal('DOC_FORBIDDEN', 'a person must explicitly upload a design with canvas cloud push'));
  if (args.canvas === true && !isCanvas(args.spec)) return answer(docRefusal('DOC_REJECTED','expected a design'));
  const prepared = await prepareSpec({ spec: args.spec });
  if (isDocRefusal(prepared)) return answer(prepared);
  return createDocument(
    env,
    { ...caller, userId: gate.userId },
    actor,
    'create',
    [{ spec: prepared.spec, summary, kind: 'edit' }],
    args,
    key,
    { specHash: prepared.specHash, summary },
    now,
  );
}

/**
 * Import an `ak-render.document-export/v1` bundle as a new document: every
 * revision in order, each body checked against its hash and compiled again.
 */
export async function importBundle(
  env: DocumentsEnv,
  caller: DocCaller,
  actor: DocActor,
  args: Record<string, unknown>,
  now: number,
): Promise<DocAnswer> {
  const gate = authorizeCaller(caller);
  if (!('userId' in gate)) return answer(gate);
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
    if (isCanvas(spec)) return answer(docRefusal('DOC_REJECTED', 'use canvas cloud push for a new design'));
    if (index > 0 && isDeckSpec(spec) !== isDeckSpec(revisions[0]?.spec)) {
      return answer(docRefusal('DOC_REJECTED', 'a document cannot mix pages and decks'));
    }
    const summary = summaryOf(isPlainObject(entry) ? entry.summary : undefined);
    if (isDocRefusal(summary)) return answer({ ...summary, message: `revisions[${index}]: ${summary.message}` });
    revisions.push({ spec, summary, kind: 'import' });
  }
  return createDocument(
    env,
    { ...caller, userId: gate.userId },
    actor,
    'import',
    revisions,
    args,
    key,
    { hashes, summaries: revisions.map((revision) => revision.summary) },
    now,
  );
}

export async function listDocuments(
  env: DocumentsEnv,
  caller: DocCaller,
  args: { cursor?: unknown; limit?: unknown; deleted?: unknown; workspaceId?: unknown },
  now: number,
): Promise<DocAnswer> {
  const allowed = authorizeCaller(caller);
  if (!('userId' in allowed)) return answer(allowed);
  if (args.cursor !== undefined && typeof args.cursor !== 'string') {
    return answer(docRefusal('DOC_BAD_REQUEST', 'cursor must come from a previous list answer'));
  }
  const limit = args.limit === undefined ? undefined : Number(args.limit);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    return answer(docRefusal('DOC_BAD_REQUEST', `limit must be 1 to ${DOCUMENT_LIMITS.pageMax}`));
  }
  const scope = await scopeOf(env, allowed.userId, args.workspaceId, now);
  if (isDocRefusal(scope)) return answer(scope);
  const { owner, memberships } = scope;
  const index = await ownerIndexName(owner);
  const page = (cursor: string | undefined, size: number | undefined) =>
    callOwnerIndex<{ documents: { documentId: string }[]; nextCursor?: string }>(env.DOCUMENT_OWNERS, index, 'list', {
      ...(cursor === undefined ? {} : { cursor }),
      ...(size === undefined ? {} : { limit: size }),
      deleted: args.deleted === true,
      excludeCanvas: caller.surface !== 'rest' || caller.delegated === true,
    });
  if (owner.kind === 'personal') {
    const listed = await page(args.cursor, limit);
    return isDocRefusal(listed) ? answer(listed) : { status: 200, body: { ok: true, ...listed } };
  }

  // The index is shared by the Workspace, so each document decides what this
  // caller sees of it. The index's own cursor names its last row, which may be
  // one the caller must not learn of; pages are built from visible rows only.
  const wanted = Math.min(limit ?? DOCUMENT_LIMITS.pageDefault, DOCUMENT_LIMITS.pageMax);
  const rows: { documentId: string; createdAt: string }[] = [];
  let cursor = args.cursor;
  do {
    const listed = await page(cursor, DOCUMENT_LIMITS.pageMax);
    if (isDocRefusal(listed)) return answer(listed);
    for (const entry of listed.documents) {
      const workspace = { workspaceId: owner.workspaceId };
      const seen = await documentOp(env, caller, undefined, entry.documentId, 'summary', workspace, now, memberships);
      const body = seen.body as { ok?: boolean; deleted?: boolean; row?: { documentId: string; createdAt: string } };
      if (body.ok === true) {
        if (body.row !== undefined && body.deleted === (args.deleted === true)) rows.push(body.row);
      } else if (seen.status >= 500) {
        return seen;
      }
      // One more than asked says whether there is a next page.
      if (rows.length > wanted) break;
    }
    cursor = listed.nextCursor;
  } while (cursor !== undefined && rows.length <= wanted);
  const documents = rows.slice(0, wanted);
  const last = documents[documents.length - 1];
  return {
    status: 200,
    body: {
      ok: true,
      documents,
      ...(rows.length > wanted && last !== undefined ? { nextCursor: `${last.createdAt}|${last.documentId}` } : {}),
    },
  };
}
