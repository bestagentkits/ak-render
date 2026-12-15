/**
 * An in-memory set of live sessions with owners, caps, rate limits and
 * idempotent starts: the writer API of the local loopback surface, and the
 * reference behavior the hosted Durable Object mirrors per session.
 *
 * Every writer call names an owner. A session another owner holds answers
 * exactly like a session that does not exist, so ids cannot be probed.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import { sha256Hex, stableHash } from '../hash.js';
import { canonicalStringify } from '../json.js';
import type { RenderOptions } from '../render/render.js';
import {
  LIVE_LIMITS,
  LIVE_RECEIPT_SCHEMA,
  type LiveDeclined,
  type LiveFailure,
  type LiveStarted,
  type LiveStartInput,
  type LiveUpdateInput,
  liveFailure,
  TERMINAL_STATUSES,
} from './live-contract.js';
import {
  type LivePolicy,
  resolveLivePreferences,
  type SavedLivePreferences,
} from './live-preferences.js';
import { type LiveCommitted, LiveSession, type LiveSnapshot } from './live-session.js';
import { signViewerToken } from './live-viewer-token.js';

/** Where a finished page goes. The registry reads it back before it reports success. */
export interface LiveFinalStore {
  put(sessionId: string, html: string): Promise<{ location: string }>;
  read(location: string): Promise<string | null>;
}

export interface LiveReceipt {
  ok: true;
  schema: typeof LIVE_RECEIPT_SCHEMA;
  sessionId: string;
  status: 'completed';
  revision: number;
  specHash: string;
  /** The compiler's hash of the final page: identical to `compile(spec).hash`. */
  hash: string;
  bytes: number;
  /** Where the page was stored and verified, or null when the caller stored nothing. */
  stored: { location: string; verified: true } | null;
  replayed: boolean;
}

export interface LiveRegistryOptions {
  /** HMAC key for viewer tokens; per process locally, a secret when hosted. */
  signingKey: string;
  /** Origin the preview URL points at, e.g. `http://127.0.0.1:43117`. */
  origin: () => string;
  clock?: () => Date;
  compileOptions?: RenderOptions;
  /** A user's saved preferences, where a preference store exists. */
  savedPreferences?: (owner: string) => SavedLivePreferences | undefined;
  policy?: LivePolicy;
  ttlSeconds?: number;
  newId?: () => string;
}

/** 22 URL-safe characters of randomness (132 bits). */
export function newSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(17));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '').slice(0, 22);
}

export const LIVE_DECLINED_NEXT =
  'Live preview is off: no session, stream or preview URL was created. Use render or publish as usual.';

/** Check `live.start` arguments. Unknown keys are refused so typos are not silent. */
export function parseStartInput(value: unknown): LiveStartInput | LiveFailure {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    return liveFailure('LIVE_BAD_REQUEST', 'start takes an object');
  }
  const input: LiveStartInput = {};
  for (const [key, entry] of Object.entries(value)) {
    switch (key) {
      case 'title':
        if (
          typeof entry !== 'string' ||
          entry.trim() === '' ||
          entry.length > LIVE_LIMITS.titleLength
        ) {
          return liveFailure(
            'LIVE_BAD_REQUEST',
            `title must be 1-${LIVE_LIMITS.titleLength} characters`,
          );
        }
        input.title = entry;
        break;
      case 'theme':
        if (typeof entry !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(entry)) {
          return liveFailure('LIVE_BAD_REQUEST', 'theme must be a preset name');
        }
        input.theme = entry;
        break;
      case 'visibility':
        if (entry !== 'private') {
          return liveFailure(
            'LIVE_BAD_REQUEST',
            'a live preview is always private; share the finished page instead',
          );
        }
        input.visibility = 'private';
        break;
      case 'live':
      case 'motion':
        if (typeof entry !== 'boolean')
          return liveFailure('LIVE_BAD_REQUEST', `${key} must be a boolean`);
        input[key] = entry;
        break;
      case 'idempotencyKey':
        if (
          typeof entry !== 'string' ||
          entry === '' ||
          entry.length > LIVE_LIMITS.idempotencyKeyLength
        ) {
          return liveFailure(
            'LIVE_BAD_REQUEST',
            `idempotencyKey must be 1-${LIVE_LIMITS.idempotencyKeyLength} characters`,
          );
        }
        input.idempotencyKey = entry;
        break;
      default:
        return liveFailure('LIVE_BAD_REQUEST', `unknown start option "${key}"`);
    }
  }
  return input;
}

/**
 * Canonical hash of a start's options, without its idempotency key. A start
 * replayed under the same key must carry the same options, or it conflicts.
 */
export function startFingerprint(input: LiveStartInput): string {
  return stableHash(
    canonicalStringify({
      title: input.title ?? null,
      theme: input.theme ?? null,
      visibility: input.visibility ?? null,
      live: input.live ?? null,
      motion: input.motion ?? null,
    }),
  );
}

/**
 * The answer to a start replayed under a known key: a conflict when the
 * options differ, a refusal when the session is no longer active (a viewer
 * token is only ever signed for an active session), otherwise undefined.
 */
export function refuseStartReplay(
  session: LiveSession,
  fingerprint: string,
): LiveFailure | undefined {
  if (session.startFingerprint !== fingerprint) {
    return liveFailure(
      'LIVE_CONFLICT',
      'idempotencyKey was already used to start a session with other options; use a new key',
    );
  }
  if (session.status !== 'active') {
    return liveFailure(
      'LIVE_CLOSED',
      `this idempotencyKey belongs to a ${session.status} session; use a new key`,
    );
  }
  return undefined;
}

class WindowCounter {
  private readonly counts = new Map<string, { window: number; count: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}
  take(key: string, now: Date): number | undefined {
    const window = Math.floor(now.getTime() / this.windowMs);
    const entry = this.counts.get(key);
    const current = entry !== undefined && entry.window === window ? entry : { window, count: 0 };
    if (current.count >= this.limit) return (window + 1) * this.windowMs - now.getTime();
    current.count += 1;
    this.counts.set(key, current);
    return undefined;
  }
}

export class LiveRegistry {
  private readonly sessions = new Map<string, LiveSession>();
  private readonly starts = new Map<string, string>();
  private readonly receipts = new Map<string, LiveReceipt>();
  private readonly streams = new Map<string, { open: number }>();
  private readonly startLimit = new WindowCounter(
    LIVE_LIMITS.startsPerWindow,
    LIVE_LIMITS.windowSeconds * 1000,
  );
  private readonly updateLimit = new WindowCounter(
    LIVE_LIMITS.updatesPerWindow,
    LIVE_LIMITS.windowSeconds * 1000,
  );
  private readonly clock: () => Date;
  private readonly newId: () => string;

  constructor(private readonly options: LiveRegistryOptions) {
    this.clock = options.clock ?? (() => new Date());
    this.newId = options.newId ?? newSessionId;
  }

  get signingKey(): string {
    return this.options.signingKey;
  }

  /** The registry's clock, so viewer routes judge expiry by the same time writers do. */
  now(): Date {
    return this.clock();
  }

  /** Viewer-side lookup by id alone; the viewer route checks the token. */
  viewerSession(id: string): { session: LiveSession; streams: { open: number } } | undefined {
    const session = this.sessions.get(id);
    if (session === undefined) return undefined;
    let streams = this.streams.get(id);
    if (streams === undefined) {
      streams = { open: 0 };
      this.streams.set(id, streams);
    }
    return { session, streams };
  }

  async start(owner: string, raw: unknown): Promise<LiveStarted | LiveDeclined | LiveFailure> {
    const input = parseStartInput(raw);
    if ('ok' in input) return input;
    const now = this.clock();
    const effective = resolveLivePreferences({
      ...(this.options.savedPreferences === undefined
        ? {}
        : { saved: this.options.savedPreferences(owner) }),
      requested: {
        ...(input.live === undefined ? {} : { live: input.live }),
        ...(input.motion === undefined ? {} : { motion: input.motion }),
      },
      ...(this.options.policy === undefined ? {} : { policy: this.options.policy }),
    });
    if (!effective.live.enabled) {
      return { live: false, source: effective.live.source, next: LIVE_DECLINED_NEXT };
    }
    const startKey =
      input.idempotencyKey === undefined ? undefined : `${owner}\u0000${input.idempotencyKey}`;
    const fingerprint = startFingerprint(input);
    if (startKey !== undefined) {
      const known = this.sessions.get(this.starts.get(startKey) ?? '');
      if (known !== undefined) {
        known.checkExpiry(now);
        return refuseStartReplay(known, fingerprint) ?? this.started(known, true);
      }
    }
    const limited = this.startLimit.take(owner, now);
    if (limited !== undefined) {
      return liveFailure('LIVE_RATE_LIMITED', 'too many live sessions started; wait and retry', {
        retryAfterMs: limited,
      });
    }
    this.sweep(now);
    const held = [...this.sessions.values()].filter(
      (session) => session.owner === owner && !TERMINAL_STATUSES.has(session.status),
    ).length;
    if (held >= LIVE_LIMITS.sessionsPerOwner) {
      return liveFailure(
        'LIVE_LIMIT',
        `at most ${LIVE_LIMITS.sessionsPerOwner} open live sessions; finish or cancel one first`,
      );
    }
    const session = LiveSession.start({
      id: this.newId(),
      owner,
      now,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.theme === undefined ? {} : { theme: input.theme }),
      motion: effective.motion.enabled,
      ...(startKey === undefined ? {} : { startFingerprint: fingerprint }),
      ...(this.options.ttlSeconds === undefined ? {} : { ttlSeconds: this.options.ttlSeconds }),
      ...(this.options.compileOptions === undefined
        ? {}
        : { compileOptions: this.options.compileOptions }),
    });
    this.sessions.set(session.id, session);
    if (startKey !== undefined) this.starts.set(startKey, session.id);
    return this.started(session, false);
  }

  private async started(session: LiveSession, replayed: boolean): Promise<LiveStarted> {
    const token = await signViewerToken(
      this.options.signingKey,
      session.id,
      session.viewerEpoch,
      new Date(session.expiresAt),
    );
    return {
      live: true,
      sessionId: session.id,
      previewUrl: `${this.options.origin()}/v1/live/${session.id}#t=${token}`,
      revision: 0,
      expiresAt: session.expiresAt,
      status: session.status,
      motion: session.motion,
      replayed,
    };
  }

  private owned(owner: string, sessionId: unknown): LiveSession | LiveFailure {
    const session = typeof sessionId === 'string' ? this.sessions.get(sessionId) : undefined;
    if (session === undefined || session.owner !== owner) {
      return liveFailure('LIVE_NOT_FOUND', 'no such live session');
    }
    return session;
  }

  update(owner: string, input: LiveUpdateInput): LiveCommitted | LiveFailure {
    const session = this.owned(owner, input.sessionId);
    if (!(session instanceof LiveSession)) return session;
    const now = this.clock();
    const limited = this.updateLimit.take(owner, now);
    if (limited !== undefined) {
      return liveFailure('LIVE_RATE_LIMITED', 'too many live updates; wait and retry', {
        retryAfterMs: limited,
        revision: session.revision,
      });
    }
    return session.update(input, now);
  }

  snapshot(owner: string, sessionId: unknown, revision?: number): LiveSnapshot | LiveFailure {
    const session = this.owned(owner, sessionId);
    if (!(session instanceof LiveSession)) return session;
    session.checkExpiry(this.clock());
    return session.snapshot({ ...(revision === undefined ? {} : { revision }), includeSpec: true });
  }

  /**
   * Compile the last revision, store it when a store is given, read it back,
   * and only then report `completed`. A replay returns the first receipt.
   */
  async finish(
    owner: string,
    sessionId: unknown,
    store?: LiveFinalStore,
  ): Promise<LiveReceipt | LiveFailure> {
    const session = this.owned(owner, sessionId);
    if (!(session instanceof LiveSession)) return session;
    const done = this.receipts.get(session.id);
    if (done !== undefined) return { ...done, replayed: true };
    const now = this.clock();
    const page = session.finalize(now);
    if ('ok' in page) return page;
    let stored: LiveReceipt['stored'] = null;
    if (store !== undefined) {
      try {
        const { location } = await store.put(session.id, page.html);
        const back = await store.read(location);
        if (back === null || (await sha256Hex(back)) !== (await sha256Hex(page.html))) {
          session.failFinish(now, 'store-verify');
          return liveFailure(
            'LIVE_STORE_FAILED',
            'the stored page did not read back identically; retry finish',
          );
        }
        stored = { location, verified: true };
      } catch {
        session.failFinish(now, 'store');
        return liveFailure('LIVE_STORE_FAILED', 'storing the final page failed; retry finish');
      }
    }
    const snapshot = session.snapshot();
    session.complete(now, page.hash);
    const receipt: LiveReceipt = {
      ok: true,
      schema: LIVE_RECEIPT_SCHEMA,
      sessionId: session.id,
      status: 'completed',
      revision: session.revision,
      specHash: 'specHash' in snapshot ? snapshot.specHash : '',
      hash: page.hash,
      bytes: page.bytes,
      stored,
      replayed: false,
    };
    this.receipts.set(session.id, receipt);
    return receipt;
  }

  cancel(
    owner: string,
    sessionId: unknown,
  ): { ok: true; sessionId: string; status: string } | LiveFailure {
    const session = this.owned(owner, sessionId);
    if (!(session instanceof LiveSession)) return session;
    const refused = session.cancel(this.clock());
    return refused ?? { ok: true, sessionId: session.id, status: session.status };
  }

  disable(
    owner: string,
    sessionId: unknown,
  ): { ok: true; sessionId: string; status: string; next: string } | LiveFailure {
    const session = this.owned(owner, sessionId);
    if (!(session instanceof LiveSession)) return session;
    const refused = session.disable(this.clock());
    return (
      refused ?? {
        ok: true,
        sessionId: session.id,
        status: session.status,
        next: 'Live access is revoked. Call finish for an ordinary final page.',
      }
    );
  }

  /** Expire sessions past their time and forget terminal ones after a grace period. */
  sweep(now: Date = this.clock()): void {
    for (const [id, session] of this.sessions) {
      session.checkExpiry(now);
      const graceOver =
        now.getTime() > Date.parse(session.expiresAt) + LIVE_LIMITS.ttlSeconds * 1000;
      if (TERMINAL_STATUSES.has(session.status) && graceOver) {
        this.sessions.delete(id);
        this.receipts.delete(id);
        this.streams.delete(id);
      }
    }
    for (const [key, id] of this.starts) if (!this.sessions.has(id)) this.starts.delete(key);
  }
}
