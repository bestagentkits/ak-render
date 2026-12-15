/**
 * The per-owner live-session counter, as a Durable Object.
 *
 * Each live session is its own `LiveSessionObject`, so no session object can
 * see how many sessions its owner holds. One `LiveOwnerObject` per owner
 * (named by a digest of the subject, never the subject itself) holds the set
 * of that owner's open session ids, each with its expiry. A session object
 * acquires a slot before it creates a session and releases it when the
 * session finishes, is cancelled, is disabled or expires. A slot whose expiry
 * has passed is dropped on the next call and by the object's alarm, so a
 * session object that never runs again cannot hold a slot past its TTL.
 *
 * The object processes one request at a time (`blockConcurrencyWhile`), so
 * two concurrent starts can never both take the last slot.
 *
 *   POST /acquire { sessionId, expiresAt }  → 200 { ok, added } | 429 LIVE_LIMIT
 *   POST /release { sessionId }             → 200 { ok }
 */

import { LIVE_ERROR_STATUS, LIVE_LIMITS, liveFailure } from '../../../src/live/live-contract.js';
import { jsonResponse } from '../../../src/live/live-viewer-http.js';
import { sha256Hex } from '../../../src/hash.js';
import type { DurableObjectNamespace, DurableObjectState, Env } from './bindings.js';

const HELD_KEY = 'held';

/** Open session ids of one owner, each with its expiry in epoch milliseconds. */
type Held = Record<string, number>;

/** The counter object's name for one subject: a digest, so no subject is stored as a name. */
export async function ownerCounterName(subject: string): Promise<string> {
  return `owner:${await sha256Hex(`live-owner\u0000${subject}`)}`;
}

async function call(
  namespace: DurableObjectNamespace,
  subject: string,
  op: 'acquire' | 'release',
  body: { sessionId: string; expiresAt?: string },
): Promise<Response> {
  const stub = namespace.get(namespace.idFromName(await ownerCounterName(subject)));
  return stub.fetch(
    new Request(`https://live-owner.internal/${op}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

/**
 * Take a slot for a new session. Returns undefined when it was granted, or
 * the response to answer with (429 at the cap, 503 when the counter fails:
 * a start is refused rather than let past an unknown count).
 */
export async function acquireOwnerSlot(
  namespace: DurableObjectNamespace,
  subject: string,
  sessionId: string,
  expiresAt: string,
): Promise<ReturnType<typeof liveFailure> | undefined> {
  try {
    const response = await call(namespace, subject, 'acquire', { sessionId, expiresAt });
    if (response.ok) return undefined;
    const body = (await response.json()) as { code?: string };
    if (body.code === 'LIVE_LIMIT') {
      return liveFailure(
        'LIVE_LIMIT',
        `at most ${LIVE_LIMITS.sessionsPerOwner} open live sessions; finish or cancel one first`,
      );
    }
  } catch {
    // fall through: an unknown count refuses the start
  }
  return liveFailure('LIVE_UNAVAILABLE', 'the live session counter is unavailable; retry later');
}

/** Give a slot back. Idempotent; a failure only leaves the slot until its expiry. */
export async function releaseOwnerSlot(
  namespace: DurableObjectNamespace,
  subject: string,
  sessionId: string,
): Promise<void> {
  try {
    await call(namespace, subject, 'release', { sessionId });
  } catch {
    // The slot's own expiry still frees it.
  }
}

export class LiveOwnerObject {
  constructor(
    private readonly state: DurableObjectState,
    _env: Env,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private async held(now: number): Promise<Held> {
    const stored = (await this.state.storage.get<Held>(HELD_KEY)) ?? {};
    const live: Held = {};
    for (const [id, expires] of Object.entries(stored)) if (expires > now) live[id] = expires;
    return live;
  }

  private async save(held: Held): Promise<void> {
    const expiries = Object.values(held);
    if (expiries.length === 0) {
      await this.state.storage.delete(HELD_KEY);
      return;
    }
    await this.state.storage.put(HELD_KEY, held);
    await this.state.storage.setAlarm(Math.min(...expiries));
  }

  async fetch(request: Request): Promise<Response> {
    const op = new URL(request.url).pathname;
    if (request.method !== 'POST' || (op !== '/acquire' && op !== '/release')) {
      return jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'no such operation' });
    }
    const body = (await request.json()) as { sessionId?: unknown; expiresAt?: unknown };
    if (typeof body.sessionId !== 'string' || body.sessionId === '') {
      return jsonResponse(400, liveFailure('LIVE_BAD_REQUEST', 'sessionId is required'));
    }
    const sessionId = body.sessionId;
    return this.state.blockConcurrencyWhile(async () => {
      const now = this.clock().getTime();
      const held = await this.held(now);
      if (op === '/release') {
        delete held[sessionId];
        await this.save(held);
        return jsonResponse(200, { ok: true });
      }
      const expires = typeof body.expiresAt === 'string' ? Date.parse(body.expiresAt) : Number.NaN;
      if (!Number.isFinite(expires) || expires <= now) {
        return jsonResponse(400, liveFailure('LIVE_BAD_REQUEST', 'expiresAt must be in the future'));
      }
      if (held[sessionId] !== undefined) return jsonResponse(200, { ok: true, added: false });
      if (Object.keys(held).length >= LIVE_LIMITS.sessionsPerOwner) {
        await this.save(held);
        return jsonResponse(
          LIVE_ERROR_STATUS.LIVE_LIMIT,
          liveFailure('LIVE_LIMIT', `at most ${LIVE_LIMITS.sessionsPerOwner} open live sessions`),
        );
      }
      held[sessionId] = expires;
      await this.save(held);
      return jsonResponse(200, { ok: true, added: true });
    });
  }

  /** Drop expired slots; forget everything once none is left. */
  async alarm(): Promise<void> {
    await this.state.blockConcurrencyWhile(async () => {
      await this.save(await this.held(this.clock().getTime()));
    });
  }
}
