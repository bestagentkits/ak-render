/**
 * Membership for Workspace documents, with the typed refusals every surface
 * answers. Only the Worker asks AgentKit, once per request: a document object
 * that needs an answer it was not given says which (`MembershipNeeded`), the
 * Worker resolves it and asks again, and the object then authorizes the
 * document as it is at that moment, with nothing to wait for in between.
 */

import type { Env } from './bindings.js';
import { type DocRefusal, docRefusal } from './document-contract.js';
import { checkRateLimit } from './rate-limit.js';
import {
  type Membership,
  membershipResolver,
  WORKSPACE_ID_PATTERN,
} from './workspace-membership.js';

/** What the Worker resolved for this request; `null` is an unknown answer. */
export type Memberships = Record<string, Membership | null>;

export const membershipKey = (workspaceId: string, userId: string) =>
  `${workspaceId}\u0000${userId}`;

/** Thrown inside a document object, before anything is written. */
export class MembershipNeeded extends Error {
  constructor(
    readonly workspaceId: string,
    readonly userId: string,
    /** A cached answer will not do. */
    readonly fresh = false,
  ) {
    super('a Workspace membership has to be resolved');
  }
}

/** The answer the Worker sent; `undefined` means unknown, never "not a member". */
export function resolvedMembership(
  memberships: unknown,
  workspaceId: string,
  userId: string,
): Membership | undefined {
  const known = (memberships ?? {}) as Memberships;
  const key = membershipKey(workspaceId, userId);
  if (!Object.hasOwn(known, key)) throw new MembershipNeeded(workspaceId, userId);
  return known[key] ?? undefined;
}

export function membershipUnavailable(env: Env): DocRefusal {
  return membershipResolver(env) === undefined
    ? docRefusal(
        'DOC_UNAVAILABLE',
        'Workspace documents are not available: no AgentKit membership service is configured',
        {
          reason: 'workspace_membership_unconfigured',
        },
      )
    : docRefusal('DOC_UNAVAILABLE', 'Workspace membership could not be checked; retry shortly', {
        reason: 'workspace_membership_unknown',
      });
}

/**
 * Worker only. Lookups that reach AgentKit count against the user who caused
 * them (`requester`), on the limiter class for upstream lookups, under a key of
 * their own: one user naming Workspaces at random cannot use up the service
 * for everyone. Over the limit, or with no working limiter, the answer is
 * unknown.
 */
export async function lookupMembership(
  env: Env,
  requester: string,
  workspaceId: string,
  userId: string,
  now: number,
  options: { fresh?: boolean } = {},
): Promise<Membership | undefined> {
  // Fresh lookups (changes that let more people in) are counted apart, so they
  // cannot use up what revoking needs.
  const bucket = options.fresh === true ? 'membership-change' : 'membership';
  const admit = async () => (await checkRateLimit(env, 'auth-ip', `${bucket}:${requester}`)).ok;
  return membershipResolver(env)?.lookup(workspaceId, userId, now, admit, options.fresh);
}

export interface WorkspaceMember {
  ok: true;
  workspaceId: string;
  membership: Membership & { member: true };
}

export const badWorkspaceId = () =>
  docRefusal('DOC_BAD_REQUEST', 'workspaceId must be 1 to 64 letters, digits, "-" or "_"');

export const isWorkspaceId = (value: unknown): value is string =>
  typeof value === 'string' && WORKSPACE_ID_PATTERN.test(value);

/**
 * The caller's own membership, required. A non-member gets the same answer
 * whether the Workspace exists or not.
 */
export function asMember(
  env: Env,
  workspaceId: string,
  membership: Membership | undefined,
): WorkspaceMember | DocRefusal {
  if (membership === undefined) return membershipUnavailable(env);
  if (!membership.member) {
    return docRefusal('DOC_FORBIDDEN', 'you are not a member of that Workspace', {
      reason: 'not_member',
    });
  }
  return { ok: true, workspaceId, membership };
}
