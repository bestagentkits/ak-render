/**
 * Who can reach a document (ADR 0006): visibility, grants, transfer, link
 * shares and the audit view. Every handler runs after `authorizeDocument`
 * allowed its operation's action (see OPERATIONS in document-object.ts); what
 * is checked here is the arguments, the Workspace policy and the other party's
 * membership.
 */

import { compileDeck } from '../../../src/deck/html/compile.js';
import { isDeckSpec } from '../../../src/document/document-kind.js';
import { sha256Hex } from '../../../src/hash.js';
import { outlineOf } from '../../../src/live/live-outline.js';
import { type AuditAction, appendAudit, readAudit } from './document-audit.js';
import {
  DOCUMENT_LIMITS,
  type DocumentGrant,
  type DocumentMeta,
  type DocumentOwner,
  type DocumentShare,
  docRefusal,
  isDocRefusal,
  metadataViewOf,
  viewOf,
} from './document-contract.js';
import { META_KEY, type OperationContext } from './document-object.js';
import { callOwnerIndex, ownerIndexName } from './document-owner-object.js';
import { roleOn } from './document-policy.js';
import { refuse, reply, unavailable, wholeNumber } from './document-reply.js';
import {
  asMember,
  badWorkspaceId,
  isWorkspaceId,
  MembershipNeeded,
  membershipUnavailable,
  resolvedMembership,
} from './document-workspace.js';
import { isUserId, type Membership } from './workspace-membership.js';

const bad = (message: string) => refuse(docRefusal('DOC_BAD_REQUEST', message));
const noShare = () => refuse(docRefusal('DOC_NOT_FOUND', 'no such document'));

/** Widening access needs an explicit `confirm: true`. */
function unconfirmed(context: OperationContext): Response | undefined {
  return context.body.confirm === true
    ? undefined
    : bad('send confirm: true to confirm this change of access');
}

/** Record `action`, committing the `state` it changed with it. */
async function record(
  context: OperationContext,
  action: AuditAction,
  target: string,
  state: Record<string, unknown> = {},
  alarm?: number,
): Promise<void> {
  const actor = {
    userId: context.userId,
    via: context.body.caller.surface === 'mcp' ? 'agent' : 'user',
  } as const;
  await appendAudit(
    context.storage,
    { at: context.now.toISOString(), actor, action, target },
    state,
    alarm,
  );
}

function userIdOf(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.length <= DOCUMENT_LIMITS.userIdChars &&
    /^[\x21-\x7e]+$/u.test(value)
    ? value
    : undefined;
}

export async function visibility(context: OperationContext): Promise<Response> {
  const { meta } = context;
  const value = context.body.visibility;
  if (value !== 'restricted' && value !== 'workspace')
    return bad('visibility is "restricted" or "workspace"');
  if (meta.owner.kind !== 'workspace')
    return bad('a Personal document is always restricted; share it with grants');
  const missing = unconfirmed(context);
  if (missing !== undefined) return missing;
  if (meta.visibility === value) return reply({ ok: true, document: viewOf(meta) });
  // Narrowing is revocation and takes the cached answer. Widening turns on who
  // is a member now; decided here, on the stored value and under the lock.
  if (value === 'workspace' && context.body.membershipsFresh !== true)
    throw new MembershipNeeded(meta.owner.workspaceId, context.userId, true);
  const next: DocumentMeta = { ...meta, visibility: value, updatedAt: context.now.toISOString() };
  await record(context, 'visibility', value, { [META_KEY]: next });
  return reply({ ok: true, document: viewOf(next) });
}

function shownGrant({ review, ...grant }: DocumentGrant) {
  return { ...grant, role: review ? 'reviewer' : grant.role };
}

export async function listGrants(context: OperationContext): Promise<Response> {
  return reply({
    ok: true,
    grants: (context.meta.grants ?? []).map(shownGrant),
    managers: context.meta.managers ?? [],
  });
}

export async function grant(context: OperationContext): Promise<Response> {
  const { meta, env, now } = context;
  const userId = context.body.userId;
  const role = context.body.role;
  if (!isUserId(userId)) return bad('userId must be an AgentKit user id, not an address or a path');
  // A manager grants below their own role, so a grant never makes a manager.
  if (role !== 'viewer' && role !== 'reviewer' && role !== 'editor')
    return bad('role is "viewer", "reviewer" or "editor"');
  if (role === 'reviewer' && !meta.deck && !meta.canvas) return bad('only a deck has slide reviewers');
  const missing = unconfirmed(context);
  if (missing !== undefined) return missing;
  let since = 0;
  if (meta.owner.kind === 'workspace') {
    const target = resolvedMembership(context.body.memberships, meta.owner.workspaceId, userId);
    if (target === undefined) return refuse(membershipUnavailable(env));
    if (!target.member) return bad('that user is not a member of this Workspace');
    since = Date.parse(target.memberSince);
  }
  // Asking again for a grant that already holds changes nothing.
  const held = meta.grants?.find((entry) => entry.userId === userId);
  if (held && shownGrant(held).role === role && held.suspended !== true && Date.parse(held.at) >= since) {
    return reply({ ok: true, grant: shownGrant(held) });
  }
  const others = (meta.grants ?? []).filter((entry) => entry.userId !== userId);
  if (others.length >= DOCUMENT_LIMITS.grantsPerDocument) {
    return refuse(
      docRefusal(
        'DOC_QUOTA',
        `a document holds at most ${DOCUMENT_LIMITS.grantsPerDocument} grants`,
        { status: 429 },
      ),
    );
  }
  const entry: DocumentGrant = {
    userId,
    ...(role === 'reviewer' ? { role: 'viewer', review: true } : { role }),
    at: now.toISOString(),
    by: context.userId,
  };
  await record(context, 'grant', `${role}:${userId}`, {
    [META_KEY]: { ...meta, grants: [...others, entry] },
  });
  return reply({ ok: true, grant: shownGrant(entry) });
}

export async function revokeGrant(context: OperationContext): Promise<Response> {
  const userId = userIdOf(context.body.userId);
  if (userId === undefined) return bad('userId must name the grant to revoke');
  const grants = context.meta.grants ?? [];
  const rest = grants.filter((entry) => entry.userId !== userId);
  if (rest.length === grants.length) return refuse(docRefusal('DOC_NOT_FOUND', 'no such grant'));
  await record(context, 'grant.revoke', userId, { [META_KEY]: { ...context.meta, grants: rest } });
  return reply({ ok: true });
}

/**
 * Why the document is not up for appointment, if it is not. It is orphaned
 * only when no listed manager holds the role. A former one who has rejoined
 * holds nothing, but cannot be passed over: only they can be appointed. (The
 * acting Admin cannot be appointed, so their own lapsed designation is not in
 * the way.) An unknown membership refuses.
 */
function stillManaged(
  context: OperationContext,
  workspaceId: string,
  userId: string,
): Response | undefined {
  const returned: string[] = [];
  for (const entry of context.meta.managers ?? []) {
    const listed = resolvedMembership(context.body.memberships, workspaceId, entry.userId);
    if (listed === undefined) return refuse(membershipUnavailable(context.env));
    if (!listed.member) continue;
    if (Date.parse(entry.at) >= Date.parse(listed.memberSince)) return managed();
    if (entry.userId !== context.userId) returned.push(entry.userId);
  }
  return returned.length === 0 || returned.includes(userId) ? undefined : managed();
}

const managed = () =>
  refuse(
    docRefusal('DOC_FORBIDDEN', 'the document still has a manager who is a member', {
      reason: 'managed',
    }),
  );

/**
 * A Workspace Admin gives an orphaned document a manager again. Never
 * themself, and the answer is metadata. Nothing is awaited between the check
 * and the write, and the Worker asks AgentKit afresh for this operation.
 */
export async function appointManager(context: OperationContext): Promise<Response> {
  const { meta, env, now } = context;
  const userId = context.body.userId;
  if (!isUserId(userId)) return bad('userId must be an AgentKit user id, not an address or a path');
  if (userId === context.userId) {
    return refuse(
      docRefusal('DOC_FORBIDDEN', 'an Admin cannot appoint themself', { reason: 'self' }),
    );
  }
  const missing = unconfirmed(context);
  if (missing !== undefined) return missing;
  if (meta.owner.kind !== 'workspace')
    return bad('only a Workspace document has appointed managers');
  const target = resolvedMembership(context.body.memberships, meta.owner.workspaceId, userId);
  if (target === undefined) return refuse(membershipUnavailable(env));
  if (!target.member) return bad('that user is not a member of this Workspace');
  const refused = stillManaged(context, meta.owner.workspaceId, userId);
  if (refused !== undefined) return refused;
  // The lapsed designations are void for good; the appointee replaces them.
  const next: DocumentMeta = { ...meta, managers: [{ userId, at: now.toISOString() }] };
  await record(context, 'manager.appoint', userId, { [META_KEY]: next });
  return reply({ ok: true, access: 'metadata', document: metadataViewOf(next) });
}

// --- transfer -----------------------------------------------------------------

export async function transfer(context: OperationContext): Promise<Response> {
  const { meta, env, now, userId } = context;
  const target = context.body.owner as { kind?: unknown; workspaceId?: unknown } | undefined;
  if (target?.kind !== 'personal' && target?.kind !== 'workspace') {
    return bad('owner is { kind: "personal" } or { kind: "workspace", workspaceId }');
  }
  if (target.kind === meta.owner.kind) {
    return bad(
      'a document moves between your Personal scope and a Workspace, not within one kind of scope',
    );
  }
  const missing = unconfirmed(context);
  if (missing !== undefined) return missing;
  let owner: DocumentOwner;
  if (target.kind === 'workspace') {
    if (!isWorkspaceId(target.workspaceId)) return refuse(badWorkspaceId());
    const membership = resolvedMembership(context.body.memberships, target.workspaceId, userId);
    const member = asMember(env, target.workspaceId, membership);
    if (isDocRefusal(member)) return refuse(member);
    owner = { kind: 'workspace', workspaceId: member.workspaceId };
  } else {
    // Out of a Workspace only to the calling manager, and only if policy lets it leave.
    if (context.membership?.member !== true || !context.membership.policy.personalExport) {
      return refuse(
        docRefusal(
          'DOC_FORBIDDEN',
          'the Workspace does not let documents move to a Personal scope',
          {
            reason: 'policy',
          },
        ),
      );
    }
    owner = { kind: 'personal', userId };
  }
  const owners = env.DOCUMENT_OWNERS;
  if (owners === undefined) return refuse(unavailable());
  const ownerIndex = await ownerIndexName(owner);
  // The new owner's slot and byte quota are taken before ownership moves. Owed
  // first: a reservation no commit follows is given back by the alarm.
  await context.owners.record(
    await context.owners.owed(meta.documentId, meta, { forget: [ownerIndex] }),
  );
  const reserved = await callOwnerIndex(owners, ownerIndex, 'reserve', {
    documentId: meta.documentId,
    bytes: meta.storedBytes,
  });
  if (isDocRefusal(reserved)) {
    await context.owners.sync(meta);
    return refuse(reserved);
  }
  const { managers: _managers, ...rest } = meta;
  const next: DocumentMeta = {
    ...rest,
    owner,
    ownerIndex,
    // Access is re-evaluated: restricted, and nothing carries over unconfirmed.
    visibility: 'restricted',
    updatedAt: now.toISOString(),
    grants: (meta.grants ?? []).map((entry) => ({ ...entry, suspended: true })),
    shares: (meta.shares ?? []).map((entry) => ({ ...entry, suspended: true })),
    ...(owner.kind === 'workspace' ? { managers: [{ userId, at: now.toISOString() }] } : {}),
  };
  // Recorded before ownership moves: the old entry goes only once the new one is written.
  const owed = await context.owners.owed(meta.documentId, next, { forget: [meta.ownerIndex] });
  await record(
    context,
    'transfer',
    owner.kind === 'workspace' ? `workspace:${owner.workspaceId}` : 'personal',
    { [META_KEY]: next, ...owed.entries },
    owed.alarm,
  );
  await context.owners.sync(next);
  return reply({ ok: true, document: viewOf(next) });
}

// --- link shares --------------------------------------------------------------

// Older Workers serve a revision's source on the original link format.
// Their parser rejects an audience-only link, even after a rollback.
const SHARE_ID = /^(?:deck-)?[0-9a-f]{32}$/u;

/** What the audit log names a share by: never the capability itself. */
const shareRef = async (id: string) => (await sha256Hex(`doc-share\u0000${id}`)).slice(0, 23);

/** A Workspace document is shareable by link only where its policy says so. */
function sharesRefused(context: OperationContext): Response | undefined {
  if (context.meta.owner.kind === 'personal') return undefined;
  return context.membership?.member === true && context.membership.policy.linkShares
    ? undefined
    : refuse(
        docRefusal('DOC_FORBIDDEN', 'the Workspace does not allow link shares', {
          reason: 'policy',
        }),
      );
}

const shownShare = ({ createdBy: _createdBy, ...share }: DocumentShare) => share;

export async function listShares(context: OperationContext): Promise<Response> {
  return reply({ ok: true, shares: (context.meta.shares ?? []).map(shownShare) });
}

export async function createShare(context: OperationContext): Promise<Response> {
  const { meta, now } = context;
  const refused = unconfirmed(context) ?? sharesRefused(context);
  if (refused !== undefined) return refused;
  const revision =
    context.body.revision === undefined ? meta.headRevision : wholeNumber(context.body.revision);
  if (revision === undefined || revision < 1 || revision > meta.headRevision) {
    return bad(`revision must be 1 to ${meta.headRevision}`);
  }
  const days =
    context.body.expiresInDays === undefined
      ? DOCUMENT_LIMITS.shareDaysDefault
      : wholeNumber(context.body.expiresInDays);
  if (days === undefined || days < 1 || days > DOCUMENT_LIMITS.shareDaysMax) {
    return bad(`expiresInDays must be 1 to ${DOCUMENT_LIMITS.shareDaysMax}`);
  }
  // Revoked and expired shares are dropped here; the audit chain keeps them.
  const live = (meta.shares ?? []).filter(
    (entry) => entry.revokedAt === undefined && Date.parse(entry.expiresAt) > now.getTime(),
  );
  if (live.length >= DOCUMENT_LIMITS.sharesPerDocument) {
    return refuse(
      docRefusal(
        'DOC_QUOTA',
        `a document holds at most ${DOCUMENT_LIMITS.sharesPerDocument} live shares`,
        {
          status: 429,
        },
      ),
    );
  }
  const random = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const id = meta.deck ? `deck-${random}` : random;
  const share: DocumentShare = {
    id,
    revision,
    createdBy: context.userId,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + days * 86_400_000).toISOString(),
  };
  await record(context, 'share.create', await shareRef(id), {
    [META_KEY]: { ...meta, shares: [...live, share] },
  });
  return reply({ ok: true, share: shownShare(share) }, 201);
}

/** Confirm (after a transfer) or revoke one share. */
export async function changeShare(
  context: OperationContext,
  change: 'confirm' | 'revoke',
): Promise<Response> {
  const { meta, now } = context;
  const share = meta.shares?.find(
    (entry) => entry.id === context.body.shareId && entry.revokedAt === undefined,
  );
  if (share === undefined) return refuse(docRefusal('DOC_NOT_FOUND', 'no such share'));
  if (change === 'confirm') {
    const refused = unconfirmed(context) ?? sharesRefused(context);
    if (refused !== undefined) return refused;
  }
  if (change === 'confirm' && vouched(context, share)) return reply({ ok: true });
  const { suspended: _suspended, ...rest } = share;
  const next: DocumentShare =
    change === 'revoke'
      ? { ...share, revokedAt: now.toISOString() }
      : { ...rest, createdBy: context.userId, confirmedAt: now.toISOString() };
  const shares = (meta.shares ?? []).map((entry) => (entry.id === share.id ? next : entry));
  await record(context, `share.${change}`, await shareRef(share.id), {
    [META_KEY]: { ...meta, shares },
  });
  return reply({ ok: true });
}

/** Made or confirmed during the voucher's current membership. */
const vouchedSince = (share: DocumentShare, membership: Membership | undefined) =>
  membership?.member !== true ||
  Date.parse(share.confirmedAt ?? share.createdAt) >= Date.parse(membership.memberSince);

/** The caller already stands behind the share, so confirming changes nothing. */
const vouched = (context: OperationContext, share: DocumentShare) =>
  share.suspended !== true &&
  share.createdBy === context.userId &&
  vouchedSince(share, context.membership);

/**
 * Open a share: any signed-in user holding the id reads that one revision. It
 * lives only while its creator still manages the document and, for a Workspace
 * document, the policy still allows links. Every refusal answers alike.
 */
export async function openShare(context: OperationContext): Promise<Response> {
  const id = context.body.shareId;
  if (typeof id !== 'string' || !SHARE_ID.test(id)) return noShare();
  const share = openable(context, context.meta, id);
  if (share instanceof Response) return share;
  const at = await context.specAt(share.revision);
  if (isDocRefusal(at)) return refuse(at);
  // A link to a deck is an audience artifact. Only a document grant opens
  // the source. Build before the final access check, outside the mutex.
  const html = isDeckSpec(at.spec) ? compileDeck(at.spec, { allowOverflow: true }).html : undefined;
  const ref = await shareRef(id);
  // R2 took a while: the share is checked again as the document is now.
  return context.locked(async (meta) => {
    if (meta === undefined || meta.deletedAt !== undefined) return noShare();
    const still = openable(context, meta, id);
    if (still instanceof Response) return still;
    await record(context, 'share.open', ref);
    if (html !== undefined) return reply({ ok: true, html, expiresAt: still.expiresAt });
    return reply({
      ok: true,
      documentId: meta.documentId,
      revision: still.revision,
      specHash: at.record.specHash,
      expiresAt: still.expiresAt,
      outline: outlineOf(at.spec).map(({ key, type }) => ({ key, type })),
      spec: at.spec,
    });
  });
}

/** The share `id` of `meta` if it opens now, else the refusal to answer. */
function openable(
  context: OperationContext,
  meta: DocumentMeta,
  id: string,
): DocumentShare | Response {
  const { env, now } = context;
  const share = meta.shares?.find((entry) => entry.id === id);
  if (
    share === undefined ||
    share.revokedAt !== undefined ||
    share.suspended === true ||
    Date.parse(share.expiresAt) <= now.getTime()
  ) {
    return noShare();
  }
  let membership: Membership | undefined;
  if (meta.owner.kind === 'workspace') {
    membership = resolvedMembership(
      context.body.memberships,
      meta.owner.workspaceId,
      share.createdBy,
    );
    if (membership === undefined) return refuse(membershipUnavailable(env));
    if (!membership.member || !membership.policy.linkShares) return noShare();
    // Leaving ends a share for good: rejoining does not bring it back.
    if (!vouchedSince(share, membership)) return noShare();
  }
  return roleOn(share.createdBy, meta, membership) === 'manager' ? share : noShare();
}

export async function auditTrail(context: OperationContext): Promise<Response> {
  const limit = Math.min(
    wholeNumber(context.body.limit) ?? DOCUMENT_LIMITS.pageDefault,
    DOCUMENT_LIMITS.pageMax,
  );
  if (limit < 1) return bad('limit must be at least 1');
  const before = context.body.cursor === undefined ? undefined : Number(context.body.cursor);
  if (before !== undefined && !Number.isSafeInteger(before))
    return bad('cursor must come from a previous audit answer');
  return reply({
    ok: true,
    documentId: context.meta.documentId,
    ...(await readAudit(context.storage, limit, before)),
  });
}
