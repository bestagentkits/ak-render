/**
 * One live-preview session: the ordered, atomic revision history of one Page
 * Spec, its events, and its lifecycle.
 *
 * The session is storage- and transport-neutral. A surface (the local
 * registry, the hosted Durable Object) owns persistence, auth and streaming;
 * this class owns ordering and the commit rule:
 *
 * - an update applies only against the current revision (`baseRevision`),
 * - its operations go through `patch()` all-or-nothing,
 * - the patched spec must validate and compile before anything is committed,
 * - a commit bumps the revision once and appends its events in order,
 * - an update retried under the same idempotency key returns the first
 *   outcome and commits nothing twice.
 *
 * The final page is `compile(spec)` of the last revision. The preview's
 * motion-off variant is compiled from a copy with the theme `motion-policy`
 * forced to `none`; it never reaches the final page.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import type { Diagnostic } from '../diagnostics.js';
import { isRenderError } from '../errors.js';
import { stableHash } from '../hash.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../json.js';
import { DEFAULT_REGISTRY } from '../registry/registry.js';
import { liveBlockKeys } from '../render/live-frame.js';
import { type CompileResult, compile, type RenderOptions } from '../render/render.js';
import { patch, specHash } from '../spec/patch.js';
import {
  LIVE_LIMITS,
  LIVE_SNAPSHOT_SCHEMA,
  type LiveEvent,
  type LiveFailure,
  type LiveMediaInfo,
  type LiveMediaReport,
  type LiveOutlineEntry,
  type LiveStatus,
  type LiveUpdateInput,
  liveFailure,
  TERMINAL_STATUSES,
} from './live-contract.js';
import { LiveEventLog } from './live-event-log.js';
import {
  checkMediaReports,
  localMediaReferences,
  mediaInfo,
  mediaTargets,
  sameMediaInfo,
} from './live-media.js';
import { diffEvents, outlineOf } from './live-outline.js';

/** Everything a surface must persist to restore a session after a restart. */
export interface LiveSessionState {
  id: string;
  owner: string;
  status: LiveStatus;
  revision: number;
  spec: JsonValue;
  motion: boolean;
  createdAt: string;
  expiresAt: string;
  /** Bumped when viewer access is revoked; viewer tokens name the epoch they were issued in. */
  viewerEpoch: number;
  /** Last event sequence, so numbering continues after a restart. */
  seq: number;
  /** Remembered update outcomes, oldest first: [idempotencyKey, fingerprint, outcome]. */
  updates: [string, string, LiveCommitted][];
  /** Final HTML hash once completed. */
  finalHash?: string;
  /**
   * Set once `disable` revoked live publication. Viewer access never comes
   * back, not even after `finish` turns the session `completed`.
   */
  liveRevoked?: boolean;
  /** Canonical hash of the start options, so a reused start key with other options conflicts. */
  startFingerprint?: string;
  /**
   * The last media state reported per key, for keys the current revision still
   * has. Viewers read it from the snapshot, so a reconnect shows the truth.
   */
  media?: Record<string, LiveMediaInfo>;
}

export interface LiveCommitted {
  ok: true;
  sessionId: string;
  revision: number;
  specHash: string;
  /** False when the operations left the spec unchanged; nothing was committed. */
  changed: boolean;
  /** Sequence of the last event this update produced. */
  seq: number;
  /** Warnings and infos the patched spec carries; errors never commit. */
  warnings: number;
  replayed: boolean;
}

export interface LiveSnapshot {
  schema: typeof LIVE_SNAPSHOT_SCHEMA;
  sessionId: string;
  revision: number;
  status: LiveStatus;
  specHash: string;
  /** Hash of the compiled page at this revision; null before the first commit. */
  hash: string | null;
  outline: LiveOutlineEntry[];
  latestSeq: number;
  expiresAt: string;
  motion: boolean;
  /** Media state per block key (states only, never a URL). */
  media: Record<string, LiveMediaInfo>;
  /** Present only for the writer. */
  spec?: JsonValue;
}

export type LiveListener = (event: LiveEvent | { type: 'closed' }) => void;

export interface LiveSessionInit {
  id: string;
  owner: string;
  now: Date;
  title?: string;
  theme?: string;
  motion?: boolean;
  ttlSeconds?: number;
  eventBuffer?: number;
  /** Compile options a surface supplies (theme catalog, asset resolvers). */
  compileOptions?: RenderOptions;
  /** Hash of the start options (see `startFingerprint`), when the start carried a key. */
  startFingerprint?: string;
}

const MAX_DIAGNOSTICS = 20;

/** The spec revision 0 holds: a titled page with no blocks yet. */
export function initialSpec(title: string, theme?: string): JsonValue {
  const spec: Record<string, JsonValue> = { version: 1, meta: { title } };
  if (theme !== undefined) spec.theme = { preset: theme };
  spec.blocks = [];
  return spec;
}

/** The same spec with the theme's motion-policy forced to `none`. */
export function withMotionOff(spec: JsonValue): JsonValue {
  if (!isPlainObject(spec)) return spec;
  const copy = JSON.parse(JSON.stringify(spec)) as Record<string, JsonValue>;
  const theme = copy.theme;
  if (typeof theme === 'string') {
    copy.theme = { extends: theme, preset: theme, tokens: { 'motion-policy': 'none' } };
  } else if (isPlainObject(theme)) {
    const tokens = isPlainObject(theme.tokens) ? theme.tokens : {};
    copy.theme = { ...theme, tokens: { ...tokens, 'motion-policy': 'none' } };
  } else {
    copy.theme = { tokens: { 'motion-policy': 'none' } };
  }
  return copy;
}

/** Live choreography frames kept per revision. */
const LIVE_FRAME_CACHE = 4;

export class LiveSession {
  private stateValue: LiveSessionState;
  private readonly log: LiveEventLog;
  private readonly listeners = new Set<LiveListener>();
  private readonly compileOptions: RenderOptions;
  /** Compiled pages of the current revision, by variant. */
  private compiled: {
    revision: number;
    final?: CompileResult;
    still?: CompileResult;
    /** Live choreography frames, by their marks; a few at most per revision. */
    live?: Map<string, CompileResult>;
  } = {
    revision: -1,
  };

  private constructor(state: LiveSessionState, eventBuffer: number, compileOptions: RenderOptions) {
    this.stateValue = state;
    this.log = new LiveEventLog(eventBuffer, state.seq);
    this.compileOptions = compileOptions;
  }

  static start(init: LiveSessionInit): LiveSession {
    const ttl = init.ttlSeconds ?? LIVE_LIMITS.ttlSeconds;
    const spec = initialSpec(init.title ?? 'Live preview', init.theme);
    const session = new LiveSession(
      {
        id: init.id,
        owner: init.owner,
        status: 'active',
        revision: 0,
        spec,
        motion: init.motion !== false,
        createdAt: init.now.toISOString(),
        expiresAt: new Date(init.now.getTime() + ttl * 1000).toISOString(),
        viewerEpoch: 0,
        seq: 0,
        updates: [],
        ...(init.startFingerprint === undefined ? {} : { startFingerprint: init.startFingerprint }),
      },
      init.eventBuffer ?? LIVE_LIMITS.eventBuffer,
      init.compileOptions ?? {},
    );
    session.emit(init.now, { type: 'session.started' });
    session.emit(init.now, { type: 'layout.planned', outline: [] });
    return session;
  }

  /** Rebuild from persisted state. The event buffer itself is not persisted: readers reset. */
  static restore(state: LiveSessionState, compileOptions: RenderOptions = {}): LiveSession {
    return new LiveSession(structuredClone(state), LIVE_LIMITS.eventBuffer, compileOptions);
  }

  get id(): string {
    return this.stateValue.id;
  }

  get owner(): string {
    return this.stateValue.owner;
  }

  get status(): LiveStatus {
    return this.stateValue.status;
  }

  get revision(): number {
    return this.stateValue.revision;
  }

  get viewerEpoch(): number {
    return this.stateValue.viewerEpoch;
  }

  get expiresAt(): string {
    return this.stateValue.expiresAt;
  }

  get motion(): boolean {
    return this.stateValue.motion;
  }

  get startFingerprint(): string | undefined {
    return this.stateValue.startFingerprint;
  }

  get events(): LiveEventLog {
    return this.log;
  }

  /** A copy of the persistable state. */
  state(): LiveSessionState {
    return structuredClone({ ...this.stateValue, seq: this.log.latestSeq });
  }

  subscribe(listener: LiveListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }

  /** True when viewers may still read this session; never again once live was disabled. */
  viewable(): boolean {
    if (this.stateValue.liveRevoked === true) return false;
    return (
      this.stateValue.status === 'active' ||
      this.stateValue.status === 'finalizing' ||
      this.stateValue.status === 'completed'
    );
  }

  /** Expire the session when its time is up. Returns true when it just expired. */
  checkExpiry(now: Date): boolean {
    if (TERMINAL_STATUSES.has(this.stateValue.status)) return false;
    if (now.getTime() < Date.parse(this.stateValue.expiresAt)) return false;
    this.close(now, 'expired', 'expired');
    return true;
  }

  update(input: LiveUpdateInput, now: Date): LiveCommitted | LiveFailure {
    this.checkExpiry(now);
    const refused = this.refuseWrite('update');
    if (refused !== undefined) return refused;
    const key = input.idempotencyKey;
    if (typeof key !== 'string' || key === '' || key.length > LIVE_LIMITS.idempotencyKeyLength) {
      return liveFailure(
        'LIVE_BAD_REQUEST',
        `idempotencyKey must be a string of 1-${LIVE_LIMITS.idempotencyKeyLength} characters`,
      );
    }
    const fingerprint = stableHash(
      canonicalStringify({
        baseRevision: input.baseRevision,
        ops: (input.ops ?? null) as JsonValue,
        media: (input.media ?? null) as JsonValue,
      }),
    );
    const remembered = this.stateValue.updates.find(([known]) => known === key);
    if (remembered !== undefined) {
      if (remembered[1] !== fingerprint) {
        return liveFailure(
          'LIVE_CONFLICT',
          'idempotencyKey was already used for a different update; use a new key',
          { revision: this.stateValue.revision },
        );
      }
      return { ...remembered[2], replayed: true };
    }
    if (!Number.isInteger(input.baseRevision) || input.baseRevision !== this.stateValue.revision) {
      return liveFailure(
        'LIVE_CONFLICT',
        `baseRevision ${String(input.baseRevision)} is stale; the session is at revision ${this.stateValue.revision}. Read the snapshot and rebase.`,
        { revision: this.stateValue.revision },
      );
    }
    if (!Array.isArray(input.ops) || input.ops.length > LIVE_LIMITS.opsPerUpdate) {
      return liveFailure(
        'LIVE_BAD_REQUEST',
        `ops must be an array of at most ${LIVE_LIMITS.opsPerUpdate} JSON Patch operations`,
      );
    }
    const media = checkMediaReports(input.media);
    if (!Array.isArray(media)) return media;

    const patched = patch(this.stateValue.spec, input.ops);
    if (!patched.applied || patched.errors > 0) {
      return liveFailure(
        'LIVE_REJECTED',
        'the update was not committed: fix the diagnostics and resend',
        {
          revision: this.stateValue.revision,
          diagnostics: errorsFirst(patched.diagnostics),
        },
      );
    }
    const before = this.stateValue.spec;
    const changed = patched.hash !== specHash(before);
    let compiled: CompileResult | undefined;
    if (changed) {
      try {
        compiled = compile(patched.spec, this.compileOptions);
      } catch (error) {
        if (!isRenderError(error)) throw error;
        return liveFailure('LIVE_REJECTED', `the update does not compile: ${error.message}`, {
          revision: this.stateValue.revision,
          diagnostics: [
            {
              code: error.code,
              severity: 'error',
              message: error.message,
              path: error.path ?? '$',
            },
          ],
        });
      }
    }
    // Reports name blocks of the revision this update leaves behind.
    let targets = new Set<string>();
    const result = compiled ?? this.page('final');
    if (media.length > 0 && result !== undefined) {
      targets = mediaTargets(
        patched.spec,
        result.ir,
        this.compileOptions.registry ?? DEFAULT_REGISTRY,
        liveBlockKeys(patched.spec, result.ir),
      );
    }
    const unknown = media.find((report) => !targets.has(report.key));
    if (unknown !== undefined) {
      return liveFailure(
        'LIVE_BAD_REQUEST',
        `media key "${unknown.key}" names no block with an image, video or audio reference in this revision; use the block's id (or #<index> for a top-level block without one)`,
        { revision: this.stateValue.revision },
      );
    }
    if (changed && compiled !== undefined) {
      this.stateValue.revision += 1;
      this.stateValue.spec = patched.spec;
      this.compiled = { revision: this.stateValue.revision, final: compiled };
      for (const event of diffEvents(before, patched.spec)) this.emit(now, event);
      this.pruneMedia();
    }
    this.applyMedia(media, now);

    const outcome: LiveCommitted = {
      ok: true,
      sessionId: this.stateValue.id,
      revision: this.stateValue.revision,
      specHash: patched.hash,
      changed,
      seq: this.log.latestSeq,
      warnings: patched.diagnostics.filter((d) => d.severity !== 'error').length,
      replayed: false,
    };
    this.stateValue.updates.push([key, fingerprint, outcome]);
    if (this.stateValue.updates.length > LIVE_LIMITS.rememberedUpdates)
      this.stateValue.updates.shift();
    return outcome;
  }

  /** Store reports and emit one `media.status` per changed state; a repeated report adds none. */
  private applyMedia(media: readonly LiveMediaReport[], now: Date): void {
    this.stateValue.media ??= {};
    const stored = this.stateValue.media;
    for (const report of media) {
      const info = mediaInfo(report);
      if (sameMediaInfo(stored[report.key], info)) continue;
      stored[report.key] = info;
      this.emit(now, {
        type: 'media.status',
        key: report.key,
        media: report.state,
        ...withoutState(info),
      });
    }
  }

  /** The block keys a media report may name in the current revision. */
  mediaKeys(): Set<string> {
    const page = this.page('final');
    if (page === undefined) return new Set();
    return mediaTargets(
      this.stateValue.spec,
      page.ir,
      this.compileOptions.registry ?? DEFAULT_REGISTRY,
      liveBlockKeys(this.stateValue.spec, page.ir),
    );
  }

  /** The stored media state of one key, if any. */
  mediaState(key: string): LiveMediaInfo | undefined {
    const info = this.stateValue.media?.[key];
    return info === undefined ? undefined : structuredClone(info);
  }

  /**
   * A report from the host's own media pipeline (a hosted media job), not
   * from the writer: no revision, no idempotency key. Only while the session
   * is active, and only for keys the current revision still shows; anything
   * else is skipped (a block that left the page has no state to report), and
   * the answer says whether it was applied.
   */
  reportMedia(report: LiveMediaReport, now: Date): boolean {
    this.checkExpiry(now);
    if (this.stateValue.status !== 'active') return false;
    const checked = checkMediaReports([report]);
    if (!Array.isArray(checked) || !this.mediaKeys().has(report.key)) return false;
    this.applyMedia(checked, now);
    return true;
  }

  /** Metadata of the current revision; `spec` only when the writer asks. */
  snapshot(options: { revision?: number; includeSpec?: boolean } = {}): LiveSnapshot | LiveFailure {
    if (options.revision !== undefined && options.revision !== this.stateValue.revision) {
      return liveFailure(
        'LIVE_CONFLICT',
        `only the current revision ${this.stateValue.revision} is kept; request it or omit revision`,
        { revision: this.stateValue.revision },
      );
    }
    const page = this.page('final');
    const snapshot: LiveSnapshot = {
      schema: LIVE_SNAPSHOT_SCHEMA,
      sessionId: this.stateValue.id,
      revision: this.stateValue.revision,
      status: this.stateValue.status,
      specHash: specHash(this.stateValue.spec),
      hash: page?.hash ?? null,
      outline: outlineOf(this.stateValue.spec).map(({ key, type }) => ({ key, type })),
      latestSeq: this.log.latestSeq,
      expiresAt: this.stateValue.expiresAt,
      motion: this.stateValue.motion,
      media: structuredClone(this.stateValue.media ?? {}),
    };
    if (options.includeSpec === true) snapshot.spec = structuredClone(this.stateValue.spec);
    return snapshot;
  }

  /**
   * The compiled page of the current revision: `final` is exactly
   * `compile(spec)`, `still` the motion-off preview. Undefined before the
   * first commit.
   */
  page(variant: 'final' | 'still'): CompileResult | undefined {
    if (this.stateValue.revision === 0) return undefined;
    if (this.compiled.revision !== this.stateValue.revision) {
      this.compiled = { revision: this.stateValue.revision };
    }
    if (variant === 'final') {
      this.compiled.final ??= compile(this.stateValue.spec, this.compileOptions);
      return this.compiled.final;
    }
    this.compiled.still ??= compile(withMotionOff(this.stateValue.spec), this.compileOptions);
    return this.compiled.still;
  }

  /**
   * The motion-on preview frame of the current revision with the live
   * choreography (`motion/live-motion.ts`): `enter` blocks reveal from their
   * skeleton, `change` blocks replay their accents, every other block holds
   * still. Keys not in the current outline are dropped, so a viewer that
   * skipped revisions cannot name anything else. `replay` reveals every block:
   * the cosmetic replay of a finished page. Never the final page.
   */
  livePage(
    marks: { enter: readonly string[]; change: readonly string[] },
    replay = false,
    still = false,
  ): CompileResult | undefined {
    if (this.stateValue.revision === 0) return undefined;
    if (this.compiled.revision !== this.stateValue.revision) {
      this.compiled = { revision: this.stateValue.revision };
    }
    const outline = outlineOf(this.stateValue.spec).map((block) => block.key);
    const known = new Set(outline);
    // A motion-off frame plays nothing, so every block holds still in it.
    const enter = still ? [] : replay ? outline : marks.enter.filter((key) => known.has(key));
    const change =
      still || replay ? [] : marks.change.filter((key) => known.has(key) && !enter.includes(key));
    const key = `${still ? 'still' : ''}\u0000${enter.join(',')}\u0000${change.join(',')}`;
    const cache = this.compiled.live ?? new Map<string, CompileResult>();
    this.compiled.live = cache;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const page = compile(still ? withMotionOff(this.stateValue.spec) : this.stateValue.spec, {
      ...this.compileOptions,
      livePreview: { enter, change },
    });
    if (cache.size >= LIVE_FRAME_CACHE) cache.delete(cache.keys().next().value as string);
    cache.set(key, page);
    return page;
  }

  /**
   * Begin finishing: the final page of the current revision. A disabled
   * session may still finish, as an ordinary final render.
   */
  finalize(now: Date): CompileResult | LiveFailure {
    this.checkExpiry(now);
    const status = this.stateValue.status;
    if (status !== 'active' && status !== 'disabled' && status !== 'finalizing') {
      return liveFailure('LIVE_CLOSED', `the session is ${status}; nothing can be finished`);
    }
    const page = this.page('final');
    if (page === undefined) {
      return liveFailure(
        'LIVE_REJECTED',
        'nothing was committed yet: send at least one update first',
        {
          revision: 0,
        },
      );
    }
    if (status === 'active') {
      this.stateValue.status = 'finalizing';
      this.emit(now, { type: 'session.finalizing', specHash: specHash(this.stateValue.spec) });
    }
    return page;
  }

  /** The final page was stored and read back (or there was nothing to store). */
  complete(now: Date, hash: string): void {
    const wasLive = this.stateValue.status === 'finalizing';
    this.stateValue.finalHash = hash;
    this.stateValue.status = 'completed';
    if (wasLive) this.emit(now, { type: 'session.completed', hash });
    this.notifyClosed();
  }

  /** Finishing failed: the session stays open so the caller may retry `finish`. */
  failFinish(now: Date, reason: string): void {
    if (this.stateValue.status !== 'finalizing') return;
    this.stateValue.status = 'active';
    this.emit(now, { type: 'session.failed', reason });
  }

  cancel(now: Date): LiveFailure | undefined {
    this.checkExpiry(now);
    if (TERMINAL_STATUSES.has(this.stateValue.status)) {
      return liveFailure('LIVE_CLOSED', `the session is already ${this.stateValue.status}`);
    }
    this.close(now, 'cancelled', 'cancelled');
    return undefined;
  }

  /**
   * Stop live publication: viewers lose access, no further update commits,
   * but `finish` still produces an ordinary final page.
   */
  disable(now: Date): LiveFailure | undefined {
    this.checkExpiry(now);
    const status = this.stateValue.status;
    if (status === 'disabled') return undefined;
    if (status !== 'active') return liveFailure('LIVE_CLOSED', `the session is already ${status}`);
    this.stateValue.liveRevoked = true;
    this.close(now, 'disabled', 'disabled');
    return undefined;
  }

  /**
   * Normalized local image and media paths the current revision references:
   * the only files a surface's asset route may serve for this session.
   */
  localMediaPaths(): Set<string> {
    const page = this.page('final');
    if (page === undefined) return new Set();
    return localMediaReferences(page.ir, this.compileOptions.registry ?? DEFAULT_REGISTRY);
  }

  /** Drop media states whose block left the page. */
  private pruneMedia(): void {
    const stored = this.stateValue.media;
    if (stored === undefined || Object.keys(stored).length === 0) return;
    const keep = this.mediaKeys();
    for (const key of Object.keys(stored)) if (!keep.has(key)) delete stored[key];
  }

  private close(now: Date, status: LiveStatus, reason: string): void {
    this.stateValue.status = status;
    this.stateValue.viewerEpoch += 1;
    this.emit(now, { type: 'session.cancelled', reason });
    this.notifyClosed();
  }

  private notifyClosed(): void {
    for (const listener of [...this.listeners]) listener({ type: 'closed' });
    this.listeners.clear();
  }

  private refuseWrite(action: string): LiveFailure | undefined {
    const status = this.stateValue.status;
    if (status === 'active') return undefined;
    if (status === 'disabled') {
      return liveFailure(
        'LIVE_CLOSED',
        `live is disabled for this session; ${action} is refused. Call finish for an ordinary final page.`,
      );
    }
    return liveFailure('LIVE_CLOSED', `the session is ${status}; ${action} is refused`);
  }

  private emit(now: Date, event: Omit<LiveEvent, 'seq' | 'at' | 'revision'>): void {
    const stored = this.log.append({
      ...event,
      revision: this.stateValue.revision,
      at: now.toISOString(),
      ...(event.type.startsWith('block.') && event.specHash === undefined
        ? { specHash: specHash(this.stateValue.spec) }
        : {}),
    });
    for (const listener of [...this.listeners]) listener(stored);
  }
}

function errorsFirst(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return [...diagnostics]
    .sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'))
    .slice(0, MAX_DIAGNOSTICS);
}

/** The event fields of a stored media state other than the state itself. */
function withoutState(info: LiveMediaInfo): Omit<LiveMediaInfo, 'state'> {
  const { state: _state, ...rest } = info;
  return rest;
}
