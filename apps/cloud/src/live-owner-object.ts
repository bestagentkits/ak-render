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
 * The same object holds the owner's hosted media uploads in flight, each with
 * the bytes its body declares and a lease end. Each session runs one upload
 * at a time, but an owner holds several sessions, so this is where the bytes
 * every session of one owner is reading at once are capped
 * (`HOSTED_MEDIA_LIMITS.ownerUploadBytes`). A lease ends by `/upload-end`, or
 * on its own at its end time if the session object was evicted mid-upload.
 *
 * The object processes one request at a time (`blockConcurrencyWhile`), so
 * two concurrent starts can never both take the last slot, nor two uploads
 * the last bytes.
 *
 *   POST /acquire { sessionId, expiresAt }       → 200 { ok, added } | 429 LIVE_LIMIT
 *   POST /release { sessionId }                  → 200 { ok }
 *   POST /upload-begin { uploadId, bytes, until } → 200 { ok } | 429 LIVE_LIMIT
 *   POST /upload-end { uploadId }                → 200 { ok }
 *
 * A hosted media job (`live-media-jobs.ts`) takes the same lease with
 * `job: true`: its bytes count against the same in-flight budget, and at most
 * `MEDIA_JOB_LIMITS.ownerRunning` job leases are held at once.
 */

import { LIVE_ERROR_STATUS, LIVE_LIMITS, liveFailure } from '../../../src/live/live-contract.js';
import { jsonResponse } from '../../../src/live/live-viewer-http.js';
import { sha256Hex } from '../../../src/hash.js';
import type { DurableObjectNamespace, DurableObjectState, Env } from './bindings.js';
import { MEDIA_JOB_LIMITS } from './live-media-jobs.js';
import { HOSTED_MEDIA_LIMITS } from './live-media-probe.js';

const HELD_KEY = 'held';
const UPLOADS_KEY = 'uploads';

/**
 * Uploads and media jobs in flight: the bytes each holds in memory and the
 * lease end in epoch milliseconds. A media job's lease is marked `job`, so
 * the owner's running jobs are counted too.
 */
type Uploads = Record<string, { bytes: number; until: number; job?: true }>;

/** Open session ids of one owner, each with its expiry in epoch milliseconds. */
type Held = Record<string, number>;

/** The counter object's name for one subject: a digest, so no subject is stored as a name. */
export async function ownerCounterName(subject: string): Promise<string> {
  return `owner:${await sha256Hex(`live-owner\u0000${subject}`)}`;
}

async function call(
  namespace: DurableObjectNamespace,
  subject: string,
  op: 'acquire' | 'release' | 'upload-begin' | 'upload-end',
  body: { sessionId?: string; expiresAt?: string; uploadId?: string; bytes?: number; until?: number; job?: boolean },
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

/**
 * Reserve `bytes` of the owner's in-flight upload budget until `until`
 * (epoch ms). Returns undefined when granted, or the failure to answer with:
 * 429 at the cap, 503 when the counter fails (an unknown count refuses).
 */
export async function beginOwnerUpload(
  namespace: DurableObjectNamespace,
  subject: string,
  uploadId: string,
  bytes: number,
  until: number,
): Promise<ReturnType<typeof liveFailure> | undefined> {
  try {
    const response = await call(namespace, subject, 'upload-begin', { uploadId, bytes, until });
    if (response.ok) return undefined;
    const body = (await response.json()) as { code?: string };
    if (body.code === 'LIVE_LIMIT') {
      return liveFailure(
        'LIVE_LIMIT',
        `uploads of one owner may read at most ${HOSTED_MEDIA_LIMITS.ownerUploadBytes} bytes at once; retry when one ends`,
        { retryAfterMs: 1000 },
      );
    }
  } catch {
    // fall through
  }
  return liveFailure('LIVE_UNAVAILABLE', 'the live upload counter is unavailable; retry later');
}

/** End an upload's lease. Idempotent; a failure only leaves the lease until its end time. */
export async function endOwnerUpload(namespace: DurableObjectNamespace, subject: string, uploadId: string): Promise<void> {
  try {
    await call(namespace, subject, 'upload-end', { uploadId });
  } catch {
    // The lease's own end time still frees it.
  }
}

/**
 * Lease a media job's bytes and one of the owner's job slots until `until`.
 * Returns undefined when granted, or the failure to answer with (429 at
 * either cap, 503 when the counter fails). End it with `endOwnerUpload`.
 */
export async function beginOwnerJob(
  namespace: DurableObjectNamespace,
  subject: string,
  jobId: string,
  bytes: number,
  until: number,
): Promise<ReturnType<typeof liveFailure> | undefined> {
  try {
    const response = await call(namespace, subject, 'upload-begin', { uploadId: jobId, bytes, until, job: true });
    if (response.ok) return undefined;
    const body = (await response.json()) as { code?: string; message?: string };
    if (body.code === 'LIVE_LIMIT') {
      return liveFailure('LIVE_LIMIT', body.message ?? 'the owner is at its media job limit; retry when one ends', {
        retryAfterMs: 1000,
      });
    }
  } catch {
    // fall through
  }
  return liveFailure('LIVE_UNAVAILABLE', 'the live job counter is unavailable; retry later');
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

  private async uploads(now: number): Promise<Uploads> {
    const stored = (await this.state.storage.get<Uploads>(UPLOADS_KEY)) ?? {};
    const live: Uploads = {};
    for (const [id, lease] of Object.entries(stored)) if (lease.until > now) live[id] = lease;
    return live;
  }

  /** Store both sets (an empty one is deleted) and wake at the first expiry of either. */
  private async save(held: Held, uploads?: Uploads): Promise<void> {
    const current = uploads ?? (await this.uploads(this.clock().getTime()));
    const expiries = [...Object.values(held), ...Object.values(current).map((lease) => lease.until)];
    if (Object.keys(held).length === 0) await this.state.storage.delete(HELD_KEY);
    else await this.state.storage.put(HELD_KEY, held);
    if (Object.keys(current).length === 0) await this.state.storage.delete(UPLOADS_KEY);
    else await this.state.storage.put(UPLOADS_KEY, current);
    if (expiries.length > 0) await this.state.storage.setAlarm(Math.min(...expiries));
  }

  private async uploadOp(
    op: string,
    body: { uploadId?: unknown; bytes?: unknown; until?: unknown; job?: unknown },
  ): Promise<Response> {
    if (typeof body.uploadId !== 'string' || body.uploadId === '') {
      return jsonResponse(400, liveFailure('LIVE_BAD_REQUEST', 'uploadId is required'));
    }
    const uploadId = body.uploadId;
    return this.state.blockConcurrencyWhile(async () => {
      const now = this.clock().getTime();
      const held = await this.held(now);
      const uploads = await this.uploads(now);
      if (op === '/upload-end') {
        delete uploads[uploadId];
        await this.save(held, uploads);
        return jsonResponse(200, { ok: true });
      }
      const { bytes, until } = body;
      if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) {
        return jsonResponse(400, liveFailure('LIVE_BAD_REQUEST', 'bytes must be a whole number'));
      }
      if (typeof until !== 'number' || !Number.isFinite(until) || until <= now) {
        return jsonResponse(400, liveFailure('LIVE_BAD_REQUEST', 'until must be in the future'));
      }
      const reading = Object.entries(uploads).reduce((sum, [id, lease]) => sum + (id === uploadId ? 0 : lease.bytes), 0);
      if (reading + bytes > HOSTED_MEDIA_LIMITS.ownerUploadBytes) {
        await this.save(held, uploads);
        return jsonResponse(
          LIVE_ERROR_STATUS.LIVE_LIMIT,
          liveFailure('LIVE_LIMIT', `at most ${HOSTED_MEDIA_LIMITS.ownerUploadBytes} upload bytes in flight`),
        );
      }
      const job = body.job === true;
      const jobs = Object.entries(uploads).filter(([id, lease]) => id !== uploadId && lease.job === true).length;
      if (job && jobs >= MEDIA_JOB_LIMITS.ownerRunning) {
        await this.save(held, uploads);
        return jsonResponse(
          LIVE_ERROR_STATUS.LIVE_LIMIT,
          liveFailure('LIVE_LIMIT', `an owner runs at most ${MEDIA_JOB_LIMITS.ownerRunning} media jobs at once; retry when one ends`),
        );
      }
      uploads[uploadId] = job ? { bytes, until, job: true } : { bytes, until };
      await this.save(held, uploads);
      return jsonResponse(200, { ok: true });
    });
  }

  async fetch(request: Request): Promise<Response> {
    const op = new URL(request.url).pathname;
    const known = ['/acquire', '/release', '/upload-begin', '/upload-end'];
    if (request.method !== 'POST' || !known.includes(op)) {
      return jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'no such operation' });
    }
    if (op === '/upload-begin' || op === '/upload-end') return this.uploadOp(op, (await request.json()) as never);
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

  /** Drop expired slots and upload leases; forget everything once none is left. */
  async alarm(): Promise<void> {
    await this.state.blockConcurrencyWhile(async () => {
      const now = this.clock().getTime();
      await this.save(await this.held(now), await this.uploads(now));
    });
  }
}
