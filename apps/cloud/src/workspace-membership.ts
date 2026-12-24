/**
 * Workspace membership, as AgentKit answers it (ADR 0006 requirements R1, R2
 * and R4). AK Render keeps no users, workspaces or roles of its own: this is
 * the only place it learns them, and the contract AgentKit has to serve is
 * written in docs/document-membership-contract.md. AgentKit does not serve it
 * yet, so no deployment configures a resolver and every Workspace operation is
 * refused.
 *
 * Fail closed: no configuration, a timeout, a non-200 status or a body this
 * module cannot read all mean "unknown", which authorizes nothing. An answer is
 * reused for at most 60 seconds per (workspace, user), so a removed member
 * loses access within that time on every authentication path.
 *
 * When AgentKit answers 429 or 503, no further lookup is sent until the time
 * its `Retry-After` names, at most 61 seconds. A lookup held back that way is
 * unknown like any other, so it refuses.
 *
 * No Node-only import: the Worker bundles this module.
 */

import type { Env } from './bindings.js';

export type MemberRole = 'viewer' | 'editor';

export interface WorkspacePolicy {
  /** What every current member gets on a Workspace-visible document. */
  memberRole: MemberRole;
  /** Whether Workspace documents may carry link shares (ADR 0006 owner decision 7). */
  linkShares: boolean;
  /** Whether a Viewer may export. */
  viewerExport: boolean;
  /** Whether a manager may move a document out to their Personal scope. */
  personalExport: boolean;
  /** Whether a Workspace Admin may delete and undelete documents. */
  adminMayDelete: boolean;
  /** Whether a Workspace Admin may appoint a document's manager. */
  adminMayAppointManagers: boolean;
}

export type Membership =
  | { member: false }
  | {
      member: true;
      admin: boolean;
      /** When the current membership began; grants older than this are void. */
      memberSince: string;
      policy: WorkspacePolicy;
    };

export interface MembershipResolver {
  /**
   * `undefined` means the answer is unknown, never "not a member". `admit` is
   * asked only before a call that would really reach AgentKit. `fresh` skips
   * the cached answer, for a decision that must not be a minute old.
   */
  lookup(
    workspaceId: string,
    userId: string,
    now: number,
    admit?: () => Promise<boolean>,
    fresh?: boolean,
  ): Promise<Membership | undefined>;
}

export const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
export const MEMBERSHIP_TTL_MS = 60_000;

/**
 * A user id that may name someone else: printable ASCII with no `@` (an e-mail
 * address) and no `/`, and not only dots, which would walk up the request path.
 */
export const isUserId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 128 &&
  /^(?!\.+$)[\x21-\x2e\x30-\x3f\x41-\x7e]+$/u.test(value);
const TIMEOUT_MS = 5_000;
const MAX_CACHED = 1_000;
const BACKOFF_DEFAULT_MS = 1_000;
/** AgentKit's limit window is a minute, so its `Retry-After` reaches 61 seconds. */
const BACKOFF_MAX_MS = 61_000;

/** Per service URL, the time before which no lookup is sent. */
const backoff = new Map<string, number>();
const cache = new Map<string, { value: Membership; expiresAt: number }>();

/** Tests call this so each starts with a cold isolate. */
export function clearMembershipCache(): void {
  cache.clear();
  backoff.clear();
}

/** `Retry-After` in seconds or as a date, as a delay between a second and the cap. */
function retryDelay(header: string | null, now: number): number {
  const value = header?.trim() ?? '';
  const delay = /^\d+$/u.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isNaN(delay)
    ? BACKOFF_DEFAULT_MS
    : Math.min(Math.max(delay, BACKOFF_DEFAULT_MS), BACKOFF_MAX_MS);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Read the contract's 200 body; anything else is unknown. */
export function parseMembership(body: unknown): Membership | undefined {
  if (!isRecord(body) || body.schemaVersion !== 1) return undefined;
  if (body.member === false) return { member: false };
  const { roles, memberSince } = body;
  if (body.member !== true || !Array.isArray(roles)) return undefined;
  if (typeof memberSince !== 'string' || Number.isNaN(Date.parse(memberSince))) return undefined;
  const policy = parsePolicy(body.policy);
  if (policy === undefined) return undefined;
  return { member: true, admin: roles.includes('admin'), memberSince, policy };
}

const DEFAULT_POLICY: WorkspacePolicy = {
  memberRole: 'viewer',
  linkShares: false,
  viewerExport: true,
  personalExport: false,
  adminMayDelete: false,
  adminMayAppointManagers: false,
};

/**
 * Only an absent policy or field takes its default. A value of the wrong type
 * is unreadable, never guessed at: `"false"` must not read as allowed.
 */
function parsePolicy(value: unknown): WorkspacePolicy | undefined {
  if (value === undefined) return DEFAULT_POLICY;
  if (!isRecord(value)) return undefined;
  const policy = { ...DEFAULT_POLICY };
  for (const name of Object.keys(DEFAULT_POLICY) as (keyof WorkspacePolicy)[]) {
    const given = value[name];
    if (given === undefined) continue;
    if (name === 'memberRole') {
      if (given !== 'viewer' && given !== 'editor') return undefined;
      policy.memberRole = given;
    } else {
      if (typeof given !== 'boolean') return undefined;
      policy[name] = given;
    }
  }
  return policy;
}

/** The resolver of this deployment, or `undefined` when none is configured. */
export function membershipResolver(env: Env): MembershipResolver | undefined {
  const base = env.WORKSPACE_MEMBERSHIP_URL?.trim().replace(/\/+$/u, '');
  const secret = env.WORKSPACE_MEMBERSHIP_SECRET;
  if (
    base === undefined ||
    !base.startsWith('https://') ||
    secret === undefined ||
    secret.length < 32
  ) {
    return undefined;
  }
  return {
    async lookup(workspaceId, userId, now, admit, fresh) {
      if (!WORKSPACE_ID_PATTERN.test(workspaceId) || !isUserId(userId)) return undefined;
      const key = `${base}\u0000${workspaceId}\u0000${userId}`;
      const known = cache.get(key);
      if (fresh !== true && known !== undefined && known.expiresAt > now) return known.value;
      // A lookup that gets no readable answer leaves the cached one to run out.
      if ((backoff.get(base) ?? 0) > now) return undefined;
      if (admit !== undefined && !(await admit())) return undefined;
      let value: Membership | undefined;
      try {
        const response = await fetch(
          `${base}/${workspaceId}/members/${encodeURIComponent(userId)}`,
          {
            headers: { authorization: `Bearer ${secret}`, accept: 'application/json' },
            redirect: 'manual',
            signal: AbortSignal.timeout(TIMEOUT_MS),
          },
        );
        if (response.status === 429 || response.status === 503) {
          backoff.set(base, now + retryDelay(response.headers.get('retry-after'), now));
        }
        if (response.status !== 200) return undefined;
        value = parseMembership(await response.json());
      } catch {
        return undefined;
      }
      if (value === undefined) return undefined;
      cache.delete(key);
      while (cache.size >= MAX_CACHED) {
        const oldest = cache.keys().next();
        if (oldest.done === true) break;
        cache.delete(oldest.value);
      }
      cache.set(key, { value, expiresAt: now + MEMBERSHIP_TTL_MS });
      return value;
    },
  };
}
