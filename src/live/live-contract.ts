/**
 * The live-preview session contract: one transport-neutral vocabulary for the
 * local loopback server, the local MCP `live` tool and the hosted Worker.
 *
 * A live session is a sequence of revisions of one Page Spec. Revision 0 is
 * the empty draft the session starts with; every accepted `update` commits the
 * next revision atomically, and every commit is described by ordered events
 * (monotonic `seq`) that carry ids, types and hashes, never a spec or an HTML
 * body. A viewer that falls behind the bounded event buffer is told to load
 * the latest snapshot instead.
 *
 * The final page a session finishes with is `compile(spec)` of its last
 * revision, byte for byte: live infrastructure never reaches the artifact.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

/** Wire schema names, versioned so a later shape is a new name. */
export const LIVE_EVENT_SCHEMA = 'ak-render.live-event/v1';
export const LIVE_SNAPSHOT_SCHEMA = 'ak-render.live-snapshot/v1';
export const LIVE_RECEIPT_SCHEMA = 'ak-render.live-receipt/v1';

/** Budgets every surface enforces. Hosted deployments may only lower them. */
export const LIVE_LIMITS = {
  /** Session lifetime from start; an idle or forgotten session expires. */
  ttlSeconds: 60 * 60,
  /** Events kept for replay; an older cursor falls back to the snapshot. */
  eventBuffer: 256,
  /** Operations in one update. Below the patch() ceiling on purpose. */
  opsPerUpdate: 64,
  /** Media status reports in one update. */
  mediaPerUpdate: 32,
  /** Idempotency keys a session remembers for update retries. */
  rememberedUpdates: 128,
  /** Open event streams per session (all viewers together). */
  streamsPerSession: 16,
  /** Active sessions one owner may hold at once (local registry). */
  sessionsPerOwner: 8,
  /** Updates one owner may send per window. */
  updatesPerWindow: 240,
  /** Session starts one owner may make per window. */
  startsPerWindow: 30,
  /** Rate window, seconds. */
  windowSeconds: 60,
  /** Longest idempotency key. */
  idempotencyKeyLength: 128,
  /** Longest session title. */
  titleLength: 200,
  /** Largest declared media dimension, in CSS pixels. */
  mediaDimension: 16_384,
  /** Largest local image a preview serves, in bytes. */
  assetImageBytes: 32 * 1024 * 1024,
  /** Largest local video or audio file a preview serves, in bytes. */
  assetMediaBytes: 2 * 1024 * 1024 * 1024,
} as const;

/** Where a session is in its life. Every state after `active` is terminal except `disabled`. */
export type LiveStatus =
  | 'active'
  | 'finalizing'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'disabled'
  | 'expired';

/** States that accept no further updates. */
export const TERMINAL_STATUSES: ReadonlySet<LiveStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
  'expired',
]);

/** Every event type a stream may carry, in no particular order. */
export const LIVE_EVENT_TYPES = [
  'session.started',
  'layout.planned',
  'block.committed',
  'block.replaced',
  'block.removed',
  'media.status',
  'session.finalizing',
  'session.completed',
  'session.failed',
  'session.cancelled',
] as const;

export type LiveEventType = (typeof LIVE_EVENT_TYPES)[number];

/**
 * Media lifecycle states a writer may report for a block that shows an image,
 * video or audio file:
 *
 * - `pending`: declared; the block's file is not there yet (nothing is claimed
 *   about any job);
 * - `processing`: a real media job is working on it, with its `stage` when the
 *   pipeline names one (never a percentage);
 * - `ready`: the file the spec names is there now; the preview loads it;
 * - `failed`, `blocked`: it will not arrive, with a typed `reason`.
 */
export const LIVE_MEDIA_STATES = ['pending', 'processing', 'ready', 'failed', 'blocked'] as const;
export type LiveMediaState = (typeof LIVE_MEDIA_STATES)[number];

/**
 * What a `processing` job is doing, when the media pipeline says so. A writer
 * may report any of them; hosted media jobs (`apps/cloud/src/live-media-jobs.ts`)
 * report `probing`, `transcoding` and `thumbnailing` themselves while they run.
 */
export const LIVE_MEDIA_STAGES = [
  'generating',
  'uploading',
  'probing',
  'transcoding',
  'thumbnailing',
] as const;
export type LiveMediaStage = (typeof LIVE_MEDIA_STAGES)[number];

/** Why media `failed` or is `blocked`: a category, never a URL, path or token. */
export const LIVE_MEDIA_REASONS = [
  'timeout',
  'unavailable',
  'unsupported',
  'too-large',
  'policy',
  'cancelled',
  'error',
] as const;
export type LiveMediaReason = (typeof LIVE_MEDIA_REASONS)[number];

/**
 * One media report in `update.media`, and the state a session keeps per key.
 * It never carries a URL: the asset reference lives in the spec, where the
 * network policy, provider allowlist and CSP already gate it.
 */
export interface LiveMediaReport {
  /** Block key: author `id` (any depth), or `#<index>` for a top-level block. */
  key: string;
  state: LiveMediaState;
  /** Only with `processing`. */
  stage?: LiveMediaStage;
  /** Only with `failed` or `blocked`. */
  reason?: LiveMediaReason;
  /** Declared intrinsic size, so the preview reserves the right box; both or neither. */
  width?: number;
  height?: number;
}

/** The media state a session keeps for one key (a report without its key). */
export type LiveMediaInfo = Omit<LiveMediaReport, 'key'>;

/** One block in the page outline: what a skeleton needs, never its content. */
export interface LiveOutlineEntry {
  /** The author id, or `#<index>` for a top-level block without one. */
  key: string;
  type: string;
}

/**
 * One event. `seq` increases by one per event across the whole session;
 * `revision` is the spec revision the event describes. Payload fields are
 * bounded metadata: ids, types, hashes and states.
 */
export interface LiveEvent {
  seq: number;
  type: LiveEventType;
  revision: number;
  /** ISO time the session recorded the event. */
  at: string;
  /** Block key for block.* and media.status. */
  key?: string;
  /** Block type for block.committed and block.replaced. */
  blockType?: string;
  /** Position of the block in the outline for block.committed and block.replaced. */
  index?: number;
  /** The ordered outline for layout.planned. */
  outline?: LiveOutlineEntry[];
  /** Media state for media.status. */
  media?: LiveMediaState;
  /** Processing stage for media.status, when the writer reported one. */
  stage?: LiveMediaStage;
  /** Declared intrinsic size for media.status, when the writer reported one. */
  width?: number;
  height?: number;
  /** Spec hash after the commit (`s-…`), for block.* and session.* events. */
  specHash?: string;
  /** Final HTML hash for session.completed. */
  hash?: string;
  /** Typed reason for session.failed, session.cancelled and a failed or blocked media.status. */
  reason?: string;
}

/** The two independent opt-outs. Both default on inside a live-capable workflow. */
export interface LiveToggles {
  live: boolean;
  motion: boolean;
}

/** Arguments of `live.start`. */
export interface LiveStartInput {
  title?: string;
  /** Theme preset name. */
  theme?: string;
  /** Only `private` is accepted: a live link never makes a page public. */
  visibility?: 'private';
  /** `false` opts out: no session, no stream, no preview URL. */
  live?: boolean;
  /** `false` turns compiler motion off in the preview (the final page is unchanged). */
  motion?: boolean;
  idempotencyKey?: string;
}

/** Arguments of `live.update`. */
export interface LiveUpdateInput {
  sessionId: string;
  /** The revision the ops were written against; any other current revision refuses them. */
  baseRevision: number;
  /** RFC 6902 operations, `/blocks/@<id>` pointers allowed. */
  ops: unknown;
  /** Required: a retry with the same key returns the first outcome. */
  idempotencyKey: string;
  /** Optional media lifecycle reports, applied after the commit. */
  media?: LiveMediaReport[] | undefined;
}

/** What `live.start` answers when a session exists. */
export interface LiveStarted {
  live: true;
  sessionId: string;
  /** Opens the preview shell; carries a viewer capability, never a writer credential. */
  previewUrl: string;
  revision: 0;
  expiresAt: string;
  status: LiveStatus;
  motion: boolean;
  /** True when the idempotency key matched an active session. */
  replayed: boolean;
}

/** What `live.start` answers when live is off: the ordinary render/publish path applies. */
export interface LiveDeclined {
  live: false;
  /** Which input turned it off. */
  source: PreferenceSource;
  next: string;
}

/** Where an effective preference came from. */
export type PreferenceSource = 'default' | 'saved' | 'request' | 'policy';

/** A refusal every surface reports the same way. */
export interface LiveFailure {
  ok: false;
  code: LiveErrorCode;
  message: string;
  /** Current revision on a conflict, so the caller can rebase. */
  revision?: number;
  diagnostics?: unknown[];
  retryAfterMs?: number;
}

export type LiveErrorCode =
  | 'LIVE_BAD_REQUEST'
  | 'LIVE_NOT_FOUND'
  | 'LIVE_CONFLICT'
  | 'LIVE_REJECTED'
  | 'LIVE_CLOSED'
  | 'LIVE_RATE_LIMITED'
  | 'LIVE_LIMIT'
  | 'LIVE_UNAVAILABLE'
  | 'LIVE_STORE_FAILED';

/** HTTP status for each refusal, shared by both HTTP surfaces. */
export const LIVE_ERROR_STATUS: Readonly<Record<LiveErrorCode, number>> = {
  LIVE_BAD_REQUEST: 400,
  LIVE_NOT_FOUND: 404,
  LIVE_CONFLICT: 409,
  LIVE_REJECTED: 422,
  LIVE_CLOSED: 409,
  LIVE_RATE_LIMITED: 429,
  LIVE_LIMIT: 429,
  LIVE_UNAVAILABLE: 503,
  LIVE_STORE_FAILED: 502,
};

export function liveFailure(
  code: LiveErrorCode,
  message: string,
  extra: Partial<Omit<LiveFailure, 'ok' | 'code' | 'message'>> = {},
): LiveFailure {
  return { ok: false, code, message, ...extra };
}

export function isLiveFailure(value: unknown): value is LiveFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { ok?: unknown }).ok === false &&
    typeof (value as { code?: unknown }).code === 'string'
  );
}
