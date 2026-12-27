/**
 * `authorize(principal, action, document)` of ADR 0006: the only place that
 * decides what a caller may do with a document. REST routes and the MCP tool
 * reach documents through the Durable Object, which calls this before any
 * handler runs; no handler checks a permission of its own.
 *
 * Pure: membership is looked up by the caller of this function
 * (workspace-membership.ts) and passed in.
 */

import { type DocRefusal, type DocumentMeta, docRefusal } from './document-contract.js';
import type { Membership } from './workspace-membership.js';

/** Who is asking, as the Worker authenticated them. */
export interface DocCaller {
  userId?: string;
  tier?: 'free';
  /** `mcp` is an agent tool; only `rest` can be an interactive person. */
  surface: 'rest' | 'mcp';
  /** An OAuth access token: issued to a client app acting for the user. */
  delegated?: boolean;
  /** The bearer holds the `share` grant. */
  share?: boolean;
}

export type DocumentAction =
  | 'list'
  | 'create'
  | 'import'
  | 'read'
  | 'export'
  | 'review'
  | 'write'
  | 'restore'
  | 'delete'
  | 'share'
  | 'grant'
  | 'visibility'
  | 'transfer'
  | 'appoint'
  | 'audit'
  | 'open-share';

export type DocumentRole = 'viewer' | 'reviewer' | 'editor' | 'manager';

const RANK: Readonly<Record<DocumentRole, number>> = { viewer: 1, reviewer: 2, editor: 3, manager: 4 };

/** The least role that holds each action on a document's content. */
const REQUIRED: Readonly<Partial<Record<DocumentAction, DocumentRole>>> = {
  read: 'viewer',
  export: 'viewer',
  review: 'reviewer',
  write: 'editor',
  restore: 'editor',
  delete: 'manager',
  share: 'manager',
  grant: 'manager',
  visibility: 'manager',
  transfer: 'manager',
  audit: 'manager',
};

export const HUMAN_ACTIONS: ReadonlySet<DocumentAction> = new Set([
  'delete',
  'share',
  'grant',
  'visibility',
  'transfer',
  'appoint',
]);

/** Actions that widen who can reach content; they also need the `share` grant. */
const SHARING: ReadonlySet<DocumentAction> = new Set([
  'share',
  'grant',
  'visibility',
  'transfer',
  'appoint',
]);

export type Decision =
  | {
      ok: true;
      userId: string;
      /** Absent for a Workspace Admin who reaches metadata only. */
      role?: DocumentRole;
      access: 'content' | 'metadata';
    }
  | DocRefusal;

/** What a decision reads from the document. */
export type AuthorizedDocument = Pick<DocumentMeta, 'owner' | 'visibility' | 'grants' | 'managers'>;

const missing = () => docRefusal('DOC_NOT_FOUND', 'no such document');
const forbidden = (message: string, reason: string) =>
  docRefusal('DOC_FORBIDDEN', message, { reason });

/** The checks that need no document: they run before any lookup. */
export function authorizeCaller(caller: DocCaller): { ok: true; userId: string } | DocRefusal {
  if (caller.userId === undefined || caller.userId === '') {
    return docRefusal(
      'DOC_FORBIDDEN',
      'documents need a user account; a license-only credential cannot hold them',
    );
  }
  if (caller.tier === 'free') {
    return docRefusal('DOC_FORBIDDEN', 'documents need an active AgentKit kit');
  }
  return { ok: true, userId: caller.userId };
}

/**
 * The caller's role on the document: the owner or a designated manager, else
 * the strongest of their explicit grant and, on a Workspace-visible document,
 * the Workspace member role. A Workspace grant or designation older than the
 * current membership is void, so leaving a Workspace ends it for good.
 */
export function roleOn(
  userId: string,
  document: AuthorizedDocument,
  membership: Membership | undefined,
): DocumentRole | undefined {
  const { owner, visibility } = document;
  let since = 0;
  if (owner.kind === 'personal') {
    if (owner.userId === userId) return 'manager';
  } else {
    if (membership === undefined || !membership.member) return undefined;
    since = Date.parse(membership.memberSince);
    if (
      document.managers?.some((entry) => entry.userId === userId && Date.parse(entry.at) >= since)
    ) {
      return 'manager';
    }
  }
  const grant = document.grants?.find(
    (entry) => entry.userId === userId && entry.suspended !== true && Date.parse(entry.at) >= since,
  );
  let role: DocumentRole | undefined = grant?.review ? 'reviewer' : grant?.role;
  if (owner.kind === 'workspace' && visibility === 'workspace' && membership?.member === true) {
    const base = membership.policy.memberRole;
    if (role === undefined || RANK[base] > RANK[role]) role = base;
  }
  return role;
}

export function authorizeDocument(
  caller: DocCaller,
  action: DocumentAction,
  document?: AuthorizedDocument,
  membership?: Membership,
): Decision {
  const known = authorizeCaller(caller);
  if (!('userId' in known)) return known;
  const { userId } = known;
  if (document === undefined) {
    return action === 'list' || action === 'create' || action === 'import'
      ? { ok: true, userId, access: 'content' }
      : missing();
  }
  const role = roleOn(userId, document, membership);
  // A share is its own capability, checked against the share record.
  if (action === 'open-share')
    return { ok: true, userId, access: 'content', ...(role ? { role } : {}) };

  const member =
    document.owner.kind === 'workspace' && membership?.member === true ? membership : undefined;
  const admin = member?.admin === true;

  // Appointing is an Admin's act, whatever role they hold, and shows no content.
  if (action === 'appoint') {
    if (!admin)
      return role === undefined
        ? missing()
        : forbidden('only a Workspace Admin appoints a manager', 'role');
    if (!member.policy.adminMayAppointManagers) {
      return forbidden('the Workspace does not let an Admin appoint a document manager', 'policy');
    }
    return humanGate(caller, action) ?? { ok: true, userId, access: 'metadata' };
  }

  if (role === undefined) {
    // A Workspace Admin administers metadata without reading content.
    if (!admin) return missing();
    if (action === 'read' || action === 'audit') return { ok: true, userId, access: 'metadata' };
    if (action === 'delete' && member.policy.adminMayDelete) {
      return humanGate(caller, action) ?? { ok: true, userId, access: 'metadata' };
    }
    return forbidden(
      'a Workspace Admin administers this document without access to its content',
      'metadata_only',
    );
  }

  const required = REQUIRED[action];
  if (required === undefined) return missing();
  const adminDelete = action === 'delete' && admin && member.policy.adminMayDelete;
  const adminAudit = action === 'audit' && admin;
  if (RANK[role] < RANK[required] && !adminDelete && !adminAudit) {
    return forbidden(`this needs the ${required} role; you are ${role}`, 'role');
  }
  if (action === 'export' && (role === 'viewer' || role === 'reviewer')) {
    const allowed = member === undefined || member.policy.viewerExport;
    if (!allowed) return forbidden('the Workspace does not let viewers export', 'policy');
  }
  return humanGate(caller, action) ?? { ok: true, userId, role, access: 'content' };
}

function humanGate(caller: DocCaller, action: DocumentAction): DocRefusal | undefined {
  if (!HUMAN_ACTIONS.has(action)) return undefined;
  if (caller.surface !== 'rest' || caller.delegated === true) {
    return forbidden(
      `${action} is not available to agent tools or OAuth client tokens; use a personal API key or the AgentKit CLI session over REST`,
      'agent_not_allowed',
    );
  }
  if (SHARING.has(action) && caller.share !== true) {
    return forbidden(`${action} needs the share grant`, 'scope');
  }
  return undefined;
}
