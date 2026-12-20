/**
 * One live-preview session as a Durable Object.
 *
 * The object owns everything that must be ordered: the revision, the commit
 * rule, the event sequence and the open viewer streams. It runs the same
 * `LiveSession` the local surface runs, so both answer identically. The
 * Worker authenticates the writer and forwards an internal request naming the
 * owner (`/internal/<op>`); the object is reachable only through its binding,
 * never from the internet directly. Viewer requests are forwarded unchanged and
 * checked here against the viewer token, because only the object knows the
 * session's current viewer epoch.
 *
 * Persisted per object: the session state (spec, revision, status, epoch,
 * remembered update keys) and the finish receipt. The event buffer lives in
 * memory only; after an eviction a reconnecting viewer gets a snapshot frame.
 * The object's alarm expires the session at its time and deletes its storage
 * after a grace period. A new session first takes one of its owner's slots in
 * the per-owner counter (`LiveOwnerObject`) and gives it back as soon as the
 * session is completed, cancelled, disabled or expired. The final page goes to private R2 through the same
 * artifact path `render` uses and is read back before the receipt says so.
 */

import {
  isLiveFailure,
  LIVE_ERROR_STATUS,
  LIVE_LIMITS,
  type LiveFailure,
  liveFailure,
  TERMINAL_STATUSES,
} from '../../../src/live/live-contract.js';
import { LIVE_RECEIPT_SCHEMA } from '../../../src/live/live-contract.js';
import { parseStartInput, refuseStartReplay, startFingerprint } from '../../../src/live/live-registry.js';
import { LiveSession, type LiveSessionState } from '../../../src/live/live-session.js';
import { handleViewerRoute, jsonResponse } from '../../../src/live/live-viewer-http.js';
import { signViewerToken } from '../../../src/live/live-viewer-token.js';
import { sha256Hex } from '../../../src/hash.js';
import { VERSION } from '../../../src/version.js';
import type { DurableObjectState, Env, LiveMediaBucket } from './bindings.js';
import { liveAssetType } from '../../../src/live/live-media.js';
import { type MediaJobAdapter, type MediaJobBudget, type MediaJobKind, type MediaJobRecord, MediaJobs } from './live-media-jobs.js';
import { HOSTED_MEDIA_LIMITS, type HostedMediaProbe, hostedByteBudget } from './live-media-probe.js';
import { acquireOwnerSlot, beginOwnerJob, beginOwnerUpload, endOwnerUpload, releaseOwnerSlot } from './live-owner-object.js';
import {
  checkUploadTarget,
  hostedMediaReader,
  MEDIA_INDEX_KEY,
  type MediaFile,
  type MediaIndex,
  overSessionBudget,
  pathDigest,
  planUpload,
  purgeHostedMedia,
  readBoundedBody,
  type UploadRefusal,
} from './live-media-store.js';
import { createArtifact, readStored } from './share.js';

const SESSION_KEY = 'session';
const RECEIPT_KEY = 'receipt';
/** Durable Object storage key of the session's media job records (live-media-jobs.ts). */
const JOBS_KEY = 'media-jobs';
/** How soon the alarm retries deleting hosted media after a failed purge. */
const MEDIA_PURGE_RETRY_MS = 30_000;
/** How long an owner's upload lease outlives the body-read deadline, for the probe and the put. */
const UPLOAD_STORE_MS = 60_000;

const BODY_READ_REFUSALS = {
  length: 'the body is not as long as its content-length header says',
  timeout: `the body did not arrive within ${HOSTED_MEDIA_LIMITS.uploadReadMs / 1000} s; retry the upload`,
  aborted: 'the upload ended before its body was read; retry the upload',
} as const;

/** What the Worker sends with every internal request. */
export interface LiveInternalBody {
  owner: string;
  /** Worker origin for preview and artifact URLs. */
  origin?: string;
  sessionId?: string;
  start?: unknown;
  motion?: boolean;
  update?: unknown;
  revision?: number;
  /** A media job to start (`/internal/jobs`). */
  job?: unknown;
  /** The job to read or cancel; absent to list them. */
  jobId?: string;
}

/** What a deployment, or a test, may plug into the session object. */
export interface LiveSessionObjectOptions {
  /** Runs thumbnail and transcode jobs; the default refuses them as unsupported. */
  mediaAdapter?: MediaJobAdapter;
  /** Per-kind job budgets; the default is `MEDIA_JOB_BUDGETS`. */
  mediaJobBudgets?: Readonly<Record<MediaJobKind, MediaJobBudget>>;
}

function answer(value: unknown, status = 200): Response {
  if (isLiveFailure(value)) {
    const headers: Record<string, string> =
      value.retryAfterMs === undefined ? {} : { 'retry-after': String(Math.ceil(value.retryAfterMs / 1000)) };
    return jsonResponse(LIVE_ERROR_STATUS[value.code], value, headers);
  }
  return jsonResponse(status, value);
}

export class LiveSessionObject {
  private session: LiveSession | undefined;
  /** The session's hosted media files (live-media-store.ts); undefined until the first upload. */
  private media: MediaIndex | undefined;
  private loaded = false;
  /** Whether an upload is reading or storing a body now; a second one is refused. */
  private uploading = false;
  private readonly streams = { open: 0 };
  /** Serializes the section that names, puts and settles a stored file, for uploads and job outputs alike. */
  private commitChain: Promise<unknown> = Promise.resolve();
  private jobsValue: MediaJobs | undefined;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
    private readonly clock: () => Date = () => new Date(),
    private readonly options: LiveSessionObjectOptions = {},
  ) {}

  /** Run `work` after every earlier commit section has ended. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.commitChain.then(work, work);
    this.commitChain = next.catch(() => undefined);
    return next;
  }

  /** The session's media job runner (live-media-jobs.ts), over this object's storage, bucket and owner counter. */
  private get jobs(): MediaJobs {
    this.jobsValue ??= new MediaJobs(
      {
        now: () => this.clock(),
        session: () => this.session,
        uploadSizes: async () => {
          const sizes = new Map<string, number>();
          const files = this.media?.files ?? {};
          for (const path of this.session?.localMediaPaths() ?? []) {
            const file = files[await pathDigest(path)];
            if (file !== undefined) sizes.set(path, file.bytes);
          }
          return sizes;
        },
        readUpload: async (path) => {
          const bucket = this.env.LIVE_MEDIA;
          const session = this.session;
          const file = this.media?.files[await pathDigest(path)];
          const type = liveAssetType(path);
          if (bucket === undefined || session === undefined || file === undefined || type === undefined) return undefined;
          const object = await bucket.get(file.key, { range: { offset: 0, length: file.bytes } });
          if (object === null) return undefined;
          return { bytes: new Uint8Array(await object.arrayBuffer()), contentType: type.contentType };
        },
        storeOutput: async (path, bytes, signal) => {
          const bucket = this.env.LIVE_MEDIA;
          const session = this.session;
          const type = liveAssetType(path);
          if (bucket === undefined || session === undefined || type === undefined) {
            return { ok: false, status: 503, message: 'hosted media is not enabled on this deployment' };
          }
          // A job's output is still wanted only while the job runs and the page still names its path.
          const wanted = (): UploadRefusal | undefined => {
            if (signal.aborted) {
              return { ok: false, status: LIVE_ERROR_STATUS.LIVE_CONFLICT, code: 'LIVE_CONFLICT', message: 'the job was stopped' };
            }
            if (!session.localMediaPaths().has(path)) {
              return {
                ok: false,
                status: LIVE_ERROR_STATUS.LIVE_CONFLICT,
                code: 'LIVE_CONFLICT',
                message: 'the current revision no longer references the output path',
              };
            }
            return undefined;
          };
          const stored = await this.exclusive(() =>
            this.commitBytes(session, bucket, path, hostedByteBudget(type), bytes, wanted),
          );
          return stored.ok
            ? { ok: true, contentType: stored.contentType, probe: stored.probe }
            : { ok: false, status: stored.status, message: stored.message };
        },
        lease: async (jobId, bytes, until) => {
          const owners = this.env.LIVE_OWNERS;
          const owner = this.session?.owner;
          if (owners === undefined || owner === undefined) {
            return liveFailure('LIVE_UNAVAILABLE', 'hosted media jobs are not enabled on this deployment');
          }
          return beginOwnerJob(owners, owner, jobId, bytes, until);
        },
        release: async (jobId) => {
          const owners = this.env.LIVE_OWNERS;
          const owner = this.session?.owner;
          if (owners !== undefined && owner !== undefined) await endOwnerUpload(owners, owner, jobId);
        },
        report: async (report) => {
          const session = this.session;
          // Only the session state is saved: a report never ends the session, so nothing else changes.
          if (session !== undefined && session.reportMedia(report, this.clock())) {
            await this.state.storage.put(SESSION_KEY, session.state());
          }
        },
        load: () => this.state.storage.get<MediaJobRecord[]>(JOBS_KEY),
        save: (records) => this.state.storage.put(JOBS_KEY, records),
      },
      this.options.mediaAdapter,
      this.options.mediaJobBudgets,
    );
    return this.jobsValue;
  }

  private async load(): Promise<LiveSession | undefined> {
    if (!this.loaded) {
      await this.state.blockConcurrencyWhile(async () => {
        if (this.loaded) return;
        const stored = await this.state.storage.get<LiveSessionState>(SESSION_KEY);
        if (stored !== undefined) this.session = LiveSession.restore(stored);
        this.media = await this.state.storage.get<MediaIndex>(MEDIA_INDEX_KEY);
        this.loaded = true;
      });
    }
    return this.session;
  }

  /**
   * Persist the session; once it no longer holds live resources (terminal or
   * disabled), give its owner's slot back. Release is idempotent.
   */
  private async persist(session: LiveSession): Promise<void> {
    await this.state.storage.put(SESSION_KEY, session.state());
    if (TERMINAL_STATUSES.has(session.status) || session.status === 'disabled') {
      await this.releaseSlot(session);
    }
    // Media jobs stop as soon as the session stops taking writes.
    if (session.status !== 'active' || !session.viewable()) await this.jobsValue?.stopAll();
    // Hosted media lives exactly as long as viewer access: cancel, disable and
    // expiry delete it now; a finished session keeps it until the grace period ends.
    if (!session.viewable()) await this.purgeMediaOrRetry(session);
  }

  /** Delete the session's uploaded files and their index. Idempotent; a no-op before any upload. */
  private async purgeMedia(session: LiveSession): Promise<void> {
    if (this.media === undefined || this.env.LIVE_MEDIA === undefined) return;
    await purgeHostedMedia(this.env.LIVE_MEDIA, session.id);
    this.media = undefined;
    await this.state.storage.delete(MEDIA_INDEX_KEY);
  }

  /**
   * Purge, and when storage fails, keep the change that already took effect
   * (the session is saved, viewers have lost access) and let the alarm retry
   * shortly instead of failing the caller. Only the error's name is logged.
   */
  private async purgeMediaOrRetry(session: LiveSession): Promise<void> {
    try {
      await this.purgeMedia(session);
    } catch (error) {
      console.log(
        JSON.stringify({
          event: 'ak-render.live-media-purge-failed',
          code: error instanceof Error ? error.name : 'unknown',
          retryInMs: MEDIA_PURGE_RETRY_MS,
        }),
      );
      await this.state.storage.setAlarm(this.clock().getTime() + MEDIA_PURGE_RETRY_MS);
    }
  }

  /**
   * One hosted media upload (`PUT /v1/live/:id/media/<path>`, forwarded by the
   * Worker as `/internal/media` with the owner and path in headers and the file
   * as the body). Every check happens here, where the session's owner, status
   * and current revision are known. One upload runs at a time per session, so
   * an object never holds more than one body in memory, and every upload holds
   * a lease on its owner's in-flight bytes (`LiveOwnerObject`), so the owner's
   * sessions together never read more than `ownerUploadBytes` at once. A body
   * must arrive within `uploadReadMs`, so a slow sender cannot hold its buffer.
   */
  private async upload(request: Request, session: LiveSession | undefined, now: Date): Promise<Response> {
    const bucket = this.env.LIVE_MEDIA;
    const owner = request.headers.get('x-live-owner') ?? '';
    if (session === undefined || session.owner !== owner || owner === '') {
      return answer(liveFailure('LIVE_NOT_FOUND', 'no such live session'));
    }
    if (bucket === undefined) {
      return answer(liveFailure('LIVE_UNAVAILABLE', 'hosted media is not enabled on this deployment'));
    }
    if (session.checkExpiry(now)) await this.persist(session);
    if (session.status !== 'active' || !session.viewable()) {
      return answer(liveFailure('LIVE_CLOSED', `the session is ${session.status}; uploads are refused`));
    }
    const lengthHeader = request.headers.get('content-length');
    const declared = lengthHeader !== null && /^\d{1,12}$/u.test(lengthHeader) ? Number(lengthHeader) : undefined;
    const target = checkUploadTarget(request.headers.get('x-live-path') ?? '', session.localMediaPaths(), declared);
    if (!target.ok) return jsonResponse(target.status, { ok: false, code: target.code, message: target.message });
    // Claimed synchronously, before the first await that reads the body.
    if (this.uploading) {
      await request.body?.cancel().catch(() => undefined);
      return answer(
        liveFailure('LIVE_LIMIT', 'another upload to this session is still running; retry when it ends', {
          retryAfterMs: 1000,
        }),
      );
    }
    this.uploading = true;
    try {
      const owners = this.env.LIVE_OWNERS;
      if (owners === undefined) {
        await request.body?.cancel().catch(() => undefined);
        return answer(liveFailure('LIVE_UNAVAILABLE', 'hosted media is not enabled on this deployment'));
      }
      const uploadId = crypto.randomUUID();
      const until = this.clock().getTime() + HOSTED_MEDIA_LIMITS.uploadReadMs + UPLOAD_STORE_MS;
      const refused = await beginOwnerUpload(owners, owner, uploadId, declared as number, until);
      if (refused !== undefined) {
        await request.body?.cancel().catch(() => undefined);
        return answer(refused);
      }
      try {
        return await this.store(request, session, bucket, target.path, target.budget, declared as number);
      } finally {
        await endOwnerUpload(owners, owner, uploadId);
      }
    } finally {
      this.uploading = false;
    }
  }

  /**
   * An object left pending by an upload that never settled (the object was
   * evicted during its put) is deleted before the next upload, so no orphan
   * outlives it uncounted. Answers a failure when the delete fails; the
   * pending key then stays named, so a purge still finds it.
   */
  private async dropLeftoverPending(bucket: LiveMediaBucket): Promise<Response | undefined> {
    const leftover = this.media?.pending;
    if (leftover === undefined) return undefined;
    try {
      await bucket.delete(leftover);
    } catch {
      return answer(liveFailure('LIVE_STORE_FAILED', 'clearing an earlier unfinished upload failed; retry the upload'));
    }
    await this.settlePending(undefined);
    console.log(JSON.stringify({ event: 'ak-render.live-media-leftover-deleted', count: 1 }));
    return undefined;
  }

  private async store(
    request: Request,
    session: LiveSession,
    bucket: LiveMediaBucket,
    path: string,
    budget: number,
    declared: number,
  ): Promise<Response> {
    const leftover = await this.exclusive(() => this.dropLeftoverPending(bucket));
    if (leftover !== undefined) {
      await request.body?.cancel().catch(() => undefined);
      return leftover;
    }
    const read = await readBoundedBody(request.body, declared, HOSTED_MEDIA_LIMITS.uploadReadMs);
    if (!read.ok) return answer(liveFailure('LIVE_BAD_REQUEST', BODY_READ_REFUSALS[read.reason]));
    const stored = await this.exclusive(() => this.commitBytes(session, bucket, path, budget, read.bytes));
    if (!stored.ok) return jsonResponse(stored.status, { ok: false, code: stored.code, message: stored.message });
    return jsonResponse(200, {
      ok: true,
      sessionId: session.id,
      path: stored.path,
      bytes: read.bytes.byteLength,
      contentType: stored.contentType,
      ...stored.probe,
      next: "Report it in update.media as { key: '<block key>', state: 'ready' }.",
    });
  }

  /**
   * Check and store one file's bytes under `path`, for an upload or a job's
   * output: the probe and budgets, the index naming the new key before the
   * object exists, the put, and the switch of the path to the new object.
   * Callers run it through `exclusive`, so only one file is pending at a time.
   */
  private async commitBytes(
    session: LiveSession,
    bucket: LiveMediaBucket,
    path: string,
    budget: number,
    bytes: Uint8Array,
    /** Re-checked right before and right after the put; a refusal stores nothing. */
    wanted: () => UploadRefusal | undefined = () => undefined,
  ): Promise<{ ok: true; path: string; contentType: string; probe: HostedMediaProbe } | UploadRefusal> {
    const plan = await planUpload(session.id, path, budget, bytes, this.media ?? { files: {} });
    if (!plan.ok) return plan;
    const closed = (): UploadRefusal => ({
      ok: false,
      status: LIVE_ERROR_STATUS.LIVE_CLOSED,
      code: 'LIVE_CLOSED',
      message: `the session is ${session.status}; uploads are refused`,
    });
    if (session.status !== 'active' || !session.viewable()) return closed();
    // Re-checked against the index as it is now: it may have changed while the body was read.
    const index: MediaIndex = this.media ?? { files: {} };
    const over = overSessionBudget(index, plan.digest, bytes.byteLength);
    if (over !== undefined) return over;
    const unwanted = wanted();
    if (unwanted !== undefined) return unwanted;
    // The index names the new key before the object exists, so a purge always finds it.
    index.pending = plan.key;
    this.media = index;
    await this.state.storage.put(MEDIA_INDEX_KEY, index);
    try {
      await bucket.put(plan.key, bytes.buffer as ArrayBuffer, {
        customMetadata: { session: session.id },
        httpMetadata: { contentType: plan.contentType },
      });
    } catch {
      await this.settlePending(undefined);
      await bucket.delete(plan.key).catch(() => undefined);
      return {
        ok: false,
        status: LIVE_ERROR_STATUS.LIVE_STORE_FAILED,
        code: 'LIVE_STORE_FAILED',
        message: 'storing the file failed; retry the upload',
      };
    }
    // Access, or the session's writability, may have ended while the object was
    // written. Only the new object goes: the index still names the file a
    // finished page shows, and a purge already took everything else.
    const refusal = session.status !== 'active' || !session.viewable() ? closed() : wanted();
    if (refusal !== undefined) {
      await this.settlePending(undefined);
      await bucket.delete(plan.key);
      return refusal;
    }
    const replaced = await this.settlePending({ digest: plan.digest, file: { bytes: bytes.byteLength, key: plan.key } });
    if (replaced !== undefined && replaced !== plan.key) await bucket.delete(replaced).catch(() => undefined);
    return { ok: true, path: plan.path, contentType: plan.contentType, probe: plan.probe };
  }

  /**
   * Clear the pending key and, for a stored file, point its path at the new
   * object. Answers the key the path named before. A no-op once a purge has
   * dropped the index.
   */
  private async settlePending(stored: { digest: string; file: MediaFile } | undefined): Promise<string | undefined> {
    const index = this.media;
    if (index === undefined) return undefined;
    delete index.pending;
    const previous = stored === undefined ? undefined : index.files[stored.digest]?.key;
    if (stored !== undefined) index.files[stored.digest] = stored.file;
    await this.state.storage.put(MEDIA_INDEX_KEY, index);
    return previous;
  }

  private async releaseSlot(session: LiveSession): Promise<void> {
    if (this.env.LIVE_OWNERS === undefined) return;
    await releaseOwnerSlot(this.env.LIVE_OWNERS, session.owner, session.id);
  }

  private get signingKey(): string {
    return this.env.LIVE_SIGNING_KEY ?? '';
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const now = this.clock();
    const session = await this.load();
    if (url.pathname.startsWith('/v1/live/')) {
      if (session === undefined) {
        return jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'no such live preview, or access ended' });
      }
      const subpath = url.pathname.replace(/^\/v1\/live\/[^/]+/u, '').replace(/\/$/u, '');
      const expired = session.checkExpiry(now);
      if (expired) await this.persist(session);
      const bucket = this.env.LIVE_MEDIA;
      return handleViewerRoute(request, {
        session,
        subpath,
        signingKey: this.signingKey,
        now,
        streams: this.streams,
        // Only with the opt-in bucket does the snapshot name an asset base and the frame read files.
        ...(bucket === undefined ? {} : { assets: hostedMediaReader(bucket, session.id, () => this.media) }),
      });
    }
    if (request.method !== 'POST' || !url.pathname.startsWith('/internal/')) {
      return jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'no such route' });
    }
    if (url.pathname === '/internal/media') return this.upload(request, session, now);
    if (url.pathname === '/internal/jobs' || url.pathname === '/internal/job' || url.pathname === '/internal/job-cancel') {
      return this.jobRoute(url.pathname, (await request.json()) as LiveInternalBody, session, now);
    }
    const body = (await request.json()) as LiveInternalBody;
    const op = url.pathname.slice('/internal/'.length);
    if (op === 'start') return answer(await this.start(body, now));
    // Every other operation needs this owner's session; anything else looks absent.
    if (session === undefined || session.owner !== body.owner) {
      return answer(liveFailure('LIVE_NOT_FOUND', 'no such live session'));
    }
    if (session.checkExpiry(now)) await this.persist(session);
    switch (op) {
      case 'update': {
        const outcome = session.update(body.update as Parameters<LiveSession['update']>[0], now);
        if (!isLiveFailure(outcome) && !outcome.replayed) await this.persist(session);
        return answer(outcome);
      }
      case 'snapshot':
        return answer(session.snapshot({ ...(body.revision === undefined ? {} : { revision: body.revision }), includeSpec: true }));
      case 'finish':
        return answer(await this.finish(session, body, now));
      case 'cancel': {
        const refused = session.cancel(now);
        if (refused === undefined) await this.persist(session);
        return answer(refused ?? { ok: true, sessionId: session.id, status: session.status });
      }
      case 'disable': {
        const refused = session.disable(now);
        if (refused === undefined) await this.persist(session);
        return answer(
          refused ?? {
            ok: true,
            sessionId: session.id,
            status: session.status,
            next: 'Live access is revoked. Call finish for an ordinary final page.',
          },
        );
      }
      default:
        return jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'no such operation' });
    }
  }

  /** Media jobs: only the session's owner, only with the bucket and the owner counter bound. */
  private async jobRoute(
    pathname: string,
    body: LiveInternalBody,
    session: LiveSession | undefined,
    now: Date,
  ): Promise<Response> {
    if (session === undefined || session.owner !== body.owner || body.owner === '') {
      return answer(liveFailure('LIVE_NOT_FOUND', 'no such live session'));
    }
    if (this.env.LIVE_MEDIA === undefined || this.env.LIVE_OWNERS === undefined) {
      return answer(liveFailure('LIVE_UNAVAILABLE', 'hosted media is not enabled on this deployment'));
    }
    if (session.checkExpiry(now)) await this.persist(session);
    const outcome =
      pathname === '/internal/jobs'
        ? await this.jobs.start(body.job)
        : pathname === '/internal/job-cancel'
          ? await this.jobs.cancel(body.jobId ?? '')
          : body.jobId === undefined
            ? await this.jobs.list()
            : await this.jobs.get(body.jobId);
    const result = outcome.body;
    const retry = isLiveFailure(result) && result.retryAfterMs !== undefined;
    return jsonResponse(
      outcome.status,
      result,
      retry ? { 'retry-after': String(Math.ceil((result.retryAfterMs ?? 0) / 1000)) } : {},
    );
  }

  private async start(body: LiveInternalBody, now: Date): Promise<unknown> {
    const input = parseStartInput(body.start);
    if ('ok' in input) return input;
    const fingerprint = startFingerprint(input);
    let session = this.session;
    let replayed = true;
    if (session !== undefined) {
      const refused = await this.refuseReplay(session, body.owner, fingerprint, now);
      if (refused !== undefined) return refused;
    } else {
      replayed = false;
      if (this.env.LIVE_OWNERS === undefined) {
        return liveFailure('LIVE_UNAVAILABLE', 'live preview is not enabled on this deployment; use render or publish');
      }
      const created = LiveSession.start({
        id: body.sessionId ?? '',
        owner: body.owner,
        now,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.theme === undefined ? {} : { theme: input.theme }),
        motion: body.motion !== false,
        startFingerprint: fingerprint,
      });
      // The per-owner cap: nothing is stored and no URL is handed out above it.
      const capped = await acquireOwnerSlot(this.env.LIVE_OWNERS, created.owner, created.id, created.expiresAt);
      if (capped !== undefined) return capped;
      // Input gate của Durable Object không giữ request khác lại trong lúc chờ
      // subrequest sang counter, nên một start cùng key có thể đã tạo phiên
      // trong lúc này. Khi đó request này là replay: không ghi đè phiên, không
      // trả slot (slot theo sessionId, dùng chung với phiên đã thắng).
      if (this.session !== undefined) {
        session = this.session;
        replayed = true;
        const refused = await this.refuseReplay(session, body.owner, fingerprint, now);
        if (refused !== undefined) return refused;
      } else {
        session = created;
        this.session = session;
        await this.persist(session);
        // Expire on time even when nobody calls again, then clean up after the grace period.
        await this.state.storage.setAlarm(Date.parse(session.expiresAt));
      }
    }
    const token = await signViewerToken(this.signingKey, session.id, session.viewerEpoch, new Date(session.expiresAt));
    return {
      live: true,
      sessionId: session.id,
      previewUrl: `${body.origin ?? ''}/v1/live/${session.id}#t=${token}`,
      revision: 0,
      expiresAt: session.expiresAt,
      status: session.status,
      motion: session.motion,
      replayed,
    };
  }

  /**
   * Start gặp phiên đã có trong object: owner khác thì coi như không có, tuỳ
   * chọn khác thì LIVE_CONFLICT, và chỉ ký token cho phiên còn active (cùng
   * quy tắc với local registry).
   */
  private async refuseReplay(
    session: LiveSession,
    owner: string,
    fingerprint: string,
    now: Date,
  ): Promise<LiveFailure | undefined> {
    if (session.owner !== owner) return liveFailure('LIVE_NOT_FOUND', 'no such live session');
    if (session.checkExpiry(now)) await this.persist(session);
    return refuseStartReplay(session, fingerprint);
  }

  private async finish(session: LiveSession, body: LiveInternalBody, now: Date): Promise<unknown> {
    const done = await this.state.storage.get<Record<string, unknown>>(RECEIPT_KEY);
    if (done !== undefined) return { ...done, replayed: true };
    const page = session.finalize(now);
    if ('ok' in page) return page;
    let location: string;
    try {
      const record = await createArtifact(
        this.env,
        { subject: session.owner, scopes: [] },
        { html: page.html, hash: page.hash, version: VERSION },
        now,
      );
      const back = await readStored(this.env, 'artifact', record.url.split('/').pop() ?? '', now);
      if (!back.ok || (await sha256Hex(back.html)) !== (await sha256Hex(page.html))) {
        session.failFinish(now, 'store-verify');
        await this.persist(session);
        return liveFailure('LIVE_STORE_FAILED', 'the stored page did not read back identically; retry finish');
      }
      location = `${body.origin ?? ''}${record.url}`;
    } catch {
      session.failFinish(now, 'store');
      await this.persist(session);
      return liveFailure('LIVE_STORE_FAILED', 'storing the final page failed; retry finish') satisfies LiveFailure;
    }
    const snapshot = session.snapshot();
    session.complete(now, page.hash);
    const receipt = {
      ok: true,
      schema: LIVE_RECEIPT_SCHEMA,
      sessionId: session.id,
      status: 'completed',
      revision: session.revision,
      specHash: 'specHash' in snapshot ? snapshot.specHash : '',
      hash: page.hash,
      bytes: page.bytes,
      stored: { location, verified: true },
      replayed: false,
    };
    await this.state.storage.put(RECEIPT_KEY, receipt);
    await this.persist(session);
    return receipt;
  }

  /**
   * Expire at the session's time; delete everything after the grace period.
   * Hosted media of a session viewers can no longer open is deleted on every
   * alarm, so a purge that failed earlier is retried.
   */
  async alarm(): Promise<void> {
    const session = await this.load();
    if (session === undefined) return;
    const now = this.clock();
    const graceEnd = Date.parse(session.expiresAt) + LIVE_LIMITS.ttlSeconds * 1000;
    if (now.getTime() >= graceEnd) {
      await this.releaseSlot(session);
      await this.purgeMedia(session);
      await this.state.storage.delete(JOBS_KEY);
      await this.state.storage.delete(SESSION_KEY);
      await this.state.storage.delete(RECEIPT_KEY);
      this.session = undefined;
      return;
    }
    const expiresAt = Date.parse(session.expiresAt);
    await this.state.storage.setAlarm(now.getTime() < expiresAt ? expiresAt : graceEnd);
    if (session.checkExpiry(now)) await this.persist(session);
    else if (!session.viewable()) await this.purgeMediaOrRetry(session);
  }
}
