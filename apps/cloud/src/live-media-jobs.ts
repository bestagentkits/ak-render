/**
 * Hosted media jobs for a live session (#334): probe, thumbnail and
 * transcode, each an explicit job with its own budget, never part of the
 * synchronous compiler or of an upload.
 *
 *   POST <base>/jobs                 start one job (writer, the session's owner)
 *   GET  <base>/jobs                 the session's job records
 *   GET  <base>/jobs/<jobId>         one record
 *   POST <base>/jobs/<jobId>/cancel  cancel a running job
 *
 * Scope. A job lives in its session's Durable Object and only its owner can
 * start, read or cancel it; another tenant's call looks like a missing
 * session. Its input is a file this session uploaded (the index names it
 * under the session's own prefix), and its output path must be one the
 * current revision references, stored through the same checks an upload
 * passes (type, first bytes, probe, budgets), so a job can never add a file
 * the page does not show or reach another session's files.
 *
 * Budgets (`MEDIA_JOB_BUDGETS`, per kind): input and output bytes, media
 * duration, header-probe steps, wall time and CPU time. Wall time is enforced
 * here with a timer that aborts the job. The Workers runtime freezes its
 * clocks while code runs, so the probe's CPU budget is its step cap
 * (`live-media-av-probe.ts`), and an adapter's CPU budget is passed to it and
 * checked against the usage it reports. Concurrency: at most
 * `sessionRunning` jobs per session, and at most `ownerRunning` across one
 * owner's sessions, each job leasing the bytes it holds in memory from the
 * owner's in-flight budget (`LiveOwnerObject`, shared with uploads).
 *
 * Adapters. The Workers runtime cannot run ffmpeg, so thumbnail and transcode
 * go through `MediaJobAdapter`. The default adapter (`refusingMediaAdapter`)
 * refuses every request with a typed `unsupported` outcome; nothing claims a
 * success it did not have. A deployment with a real media worker passes its
 * own adapter; the tests pass one that returns synthetic bytes. The probe
 * needs no adapter: it reads container headers for real.
 *
 * Reporting. A job that names a block `key` reports through the session's
 * `media.status` events, with the existing stage names: `processing` with
 * `probing` while it reads the input, then `transcoding` or `thumbnailing`
 * while the adapter runs; `ready` when the file the block waits for (the
 * output, or the probed input) is stored; `failed` with a typed reason
 * otherwise. Nothing is reported for a session that is no longer active.
 *
 * Nothing here logs a path, a body, a key or a message.
 */

import { LIVE_LIMITS, type LiveFailure, type LiveMediaReason, type LiveMediaReport, type LiveMediaStage, liveFailure } from '../../../src/live/live-contract.js';
import { liveAssetType, normalizeAssetPath } from '../../../src/live/live-media.js';
import type { LiveSession } from '../../../src/live/live-session.js';
import { AV_PROBE_STEPS } from './live-media-av-probe.js';
import { HOSTED_MEDIA_EXTENSIONS, HOSTED_MEDIA_LIMITS, type HostedMediaProbe, probeHostedMedia } from './live-media-probe.js';

export const MEDIA_JOB_KINDS = ['probe', 'thumbnail', 'transcode'] as const;
export type MediaJobKind = (typeof MEDIA_JOB_KINDS)[number];

export type MediaJobStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

/** What one job may spend. */
export interface MediaJobBudget {
  /** Largest input file, in bytes. */
  inputBytes: number;
  /** Largest output file, in bytes (0: the kind writes none). */
  outputBytes: number;
  /** Longest input play time, in milliseconds. */
  durationMs: number;
  /** Header reads the probe may make. */
  probeSteps: number;
  /** Longest the job may run, start to end, in milliseconds. */
  wallMs: number;
  /** CPU time an adapter may use, in milliseconds (checked against the usage it reports). */
  cpuMs: number;
}

export const MEDIA_JOB_BUDGETS: Readonly<Record<MediaJobKind, MediaJobBudget>> = {
  probe: {
    inputBytes: HOSTED_MEDIA_LIMITS.mediaBytes,
    outputBytes: 0,
    durationMs: HOSTED_MEDIA_LIMITS.durationMs,
    probeSteps: AV_PROBE_STEPS,
    wallMs: 15_000,
    cpuMs: 0,
  },
  thumbnail: {
    inputBytes: HOSTED_MEDIA_LIMITS.mediaBytes,
    outputBytes: 4 * 1024 * 1024,
    durationMs: HOSTED_MEDIA_LIMITS.durationMs,
    probeSteps: AV_PROBE_STEPS,
    wallMs: 30_000,
    cpuMs: 10_000,
  },
  transcode: {
    inputBytes: HOSTED_MEDIA_LIMITS.mediaBytes,
    outputBytes: 12 * 1024 * 1024,
    durationMs: HOSTED_MEDIA_LIMITS.durationMs,
    probeSteps: AV_PROBE_STEPS,
    wallMs: 120_000,
    cpuMs: 60_000,
  },
};

export const MEDIA_JOB_LIMITS = {
  /** Jobs running at once in one session. */
  sessionRunning: 2,
  /** Jobs running at once across one owner's sessions. */
  ownerRunning: 4,
  /** Job records a session keeps; the oldest finished ones go first. */
  retained: 32,
} as const;

/** Why a job failed, finer than the media reason it reports. */
export type MediaJobFailureCode =
  | 'unsupported'
  | 'input-missing'
  | 'input-unreadable'
  | 'out-of-range'
  | 'budget-bytes'
  | 'budget-duration'
  | 'budget-steps'
  | 'budget-wall'
  | 'budget-cpu'
  | 'output-rejected'
  | 'cancelled'
  | 'session-ended'
  | 'interrupted'
  | 'adapter-error';

const FAILURE_REASON: Readonly<Record<MediaJobFailureCode, LiveMediaReason>> = {
  unsupported: 'unsupported',
  'input-missing': 'unavailable',
  'input-unreadable': 'unsupported',
  'out-of-range': 'error',
  'budget-bytes': 'too-large',
  'budget-duration': 'too-large',
  'budget-steps': 'too-large',
  'budget-wall': 'timeout',
  'budget-cpu': 'timeout',
  'output-rejected': 'error',
  cancelled: 'cancelled',
  'session-ended': 'cancelled',
  interrupted: 'error',
  'adapter-error': 'error',
};

export interface MediaJobFailure {
  /** The media reason a report carries. */
  reason: LiveMediaReason;
  code: MediaJobFailureCode;
  message: string;
}

/** One job, as stored and as answered. */
export interface MediaJobRecord {
  jobId: string;
  kind: MediaJobKind;
  status: MediaJobStatus;
  /** What a running job is doing now. */
  stage?: LiveMediaStage;
  input: string;
  output?: string;
  key?: string;
  /** Thumbnail: the moment to take, in milliseconds from the start. */
  atMs?: number;
  idempotencyKey?: string;
  fingerprint: string;
  budget: MediaJobBudget;
  createdAt: string;
  endedAt?: string;
  /** What the probe read, and for an output, what was stored. */
  result?: HostedMediaProbe & { outputBytes?: number; contentType?: string };
  failure?: MediaJobFailure;
}

/** What a thumbnail or transcode adapter receives. */
export interface MediaAdapterRequest {
  kind: 'thumbnail' | 'transcode';
  input: { bytes: Uint8Array; contentType: string; probe: HostedMediaProbe };
  output: { extension: string; contentType: string };
  atMs?: number;
  budget: MediaJobBudget;
}

export type MediaAdapterOutcome =
  | { ok: true; bytes: Uint8Array; usage?: { cpuMs?: number } }
  | { ok: false; reason: 'unsupported' | 'error'; message: string };

/** Runs thumbnail and transcode jobs. It must stop when `signal` aborts. */
export interface MediaJobAdapter {
  run(request: MediaAdapterRequest, signal: AbortSignal): Promise<MediaAdapterOutcome>;
}

/** The default: this deployment has no media worker, and says so. */
export const refusingMediaAdapter: MediaJobAdapter = {
  async run(request) {
    return {
      ok: false,
      reason: 'unsupported',
      message: `this deployment has no ${request.kind} worker (the Workers runtime cannot run ffmpeg); make the file locally and upload it`,
    };
  },
};

/** What the session object lends the job runner. */
export interface MediaJobHost {
  now(): Date;
  session(): LiveSession | undefined;
  /** The bytes of a file this session uploaded, or undefined when it has none at that path. */
  readUpload(path: string): Promise<{ bytes: Uint8Array; contentType: string } | undefined>;
  /** The size of each file this session uploaded, by path, for the paths the current revision references. */
  uploadSizes(): Promise<Map<string, number>>;
  /**
   * Store an output through the upload checks; a refusal carries its HTTP status and message.
   * Right before and after the write it re-checks `signal` and that the current
   * revision still references `path`, so a stopped job or a dropped path stores nothing.
   */
  storeOutput(
    path: string,
    bytes: Uint8Array,
    signal: AbortSignal,
  ): Promise<{ ok: true; contentType: string; probe: HostedMediaProbe } | { ok: false; status: number; message: string }>;
  /** Lease bytes and a job slot from the owner; a failure answers why not. */
  lease(jobId: string, bytes: number, until: number): Promise<LiveFailure | undefined>;
  release(jobId: string): Promise<void>;
  /** Apply a report to the session and persist it. */
  report(report: LiveMediaReport): Promise<void>;
  load(): Promise<MediaJobRecord[] | undefined>;
  save(records: MediaJobRecord[]): Promise<void>;
}

const THUMBNAIL_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'webp']);

const extensionOf = (path: string): string => path.slice(path.lastIndexOf('.') + 1).toLowerCase();

interface JobRequest {
  kind: MediaJobKind;
  input: string;
  output?: string;
  key?: string;
  atMs?: number;
  idempotencyKey?: string;
  wait: boolean;
}

const REQUEST_KEYS: ReadonlySet<string> = new Set(['kind', 'input', 'output', 'key', 'atMs', 'idempotencyKey', 'wait']);

const bad = (message: string): LiveFailure => liveFailure('LIVE_BAD_REQUEST', message);

/** Check a start request's shape and the paths and key against the session as it is now. */
export function parseJobRequest(
  body: unknown,
  session: LiveSession,
  uploaded: (path: string) => number | undefined,
): JobRequest | LiveFailure {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return bad('a job is { kind, input, output?, key?, atMs?, idempotencyKey?, wait? }');
  }
  const value = body as Record<string, unknown>;
  const unknownKey = Object.keys(value).find((name) => !REQUEST_KEYS.has(name));
  if (unknownKey !== undefined) return bad(`a job takes no "${unknownKey}"`);
  const kind = value.kind;
  if (!(MEDIA_JOB_KINDS as readonly unknown[]).includes(kind)) {
    return bad(`kind is one of ${MEDIA_JOB_KINDS.join(', ')}`);
  }
  const referenced = session.localMediaPaths();
  const path = (field: string, raw: unknown): string | LiveFailure => {
    const normalized = typeof raw === 'string' && raw.length <= 1024 ? normalizeAssetPath(raw) : undefined;
    if (normalized === undefined) return bad(`${field} must be a relative media path, as the spec writes it`);
    if (!referenced.has(normalized)) {
      return bad(`${field} is not referenced by the current revision; commit the block that names it first`);
    }
    return normalized;
  };
  const input = path('input', value.input);
  if (typeof input !== 'string') return input;
  if (uploaded(input) === undefined) return bad('input names no file this session uploaded; upload it first');
  const request: JobRequest = { kind: kind as MediaJobKind, input, wait: value.wait === true };
  if (value.wait !== undefined && typeof value.wait !== 'boolean') return bad('wait is true or false');
  const inputType = liveAssetType(input);
  if (request.kind === 'probe') {
    if (value.output !== undefined || value.atMs !== undefined) return bad('a probe takes no output or atMs');
  } else {
    if (inputType?.kind !== 'media') return bad(`a ${request.kind} job reads a video or audio file`);
    const output = path('output', value.output);
    if (typeof output !== 'string') return output;
    if (output === input) return bad('output must differ from input');
    const extension = extensionOf(output);
    const outputType = liveAssetType(output);
    if (!HOSTED_MEDIA_EXTENSIONS.has(extension) || outputType === undefined) {
      return bad(`output must be one of ${[...HOSTED_MEDIA_EXTENSIONS].join(', ')}`);
    }
    if (request.kind === 'thumbnail' && !THUMBNAIL_EXTENSIONS.has(extension)) {
      return bad(`a thumbnail is written as ${[...THUMBNAIL_EXTENSIONS].join(', ')}`);
    }
    if (request.kind === 'transcode' && outputType.kind !== 'media') {
      return bad('a transcode writes a video or audio file');
    }
    request.output = output;
    if (value.atMs !== undefined) {
      if (request.kind !== 'thumbnail' || !Number.isInteger(value.atMs) || (value.atMs as number) < 0) {
        return bad('atMs is only for a thumbnail, a whole number of milliseconds from 0');
      }
      request.atMs = value.atMs as number;
    }
  }
  if (value.key !== undefined) {
    if (typeof value.key !== 'string' || !session.mediaKeys().has(value.key)) {
      return bad("key names no block with an image, video or audio reference in this revision; use the block's id (or #<index>)");
    }
    request.key = value.key;
  }
  if (value.idempotencyKey !== undefined) {
    if (
      typeof value.idempotencyKey !== 'string' ||
      value.idempotencyKey === '' ||
      value.idempotencyKey.length > LIVE_LIMITS.idempotencyKeyLength
    ) {
      return bad(`idempotencyKey must be a string of 1-${LIVE_LIMITS.idempotencyKeyLength} characters`);
    }
    request.idempotencyKey = value.idempotencyKey;
  }
  return request;
}

class JobStop extends Error {
  constructor(readonly failure: MediaJobFailure) {
    super(failure.code);
  }
}

const fail = (code: MediaJobFailureCode, message: string): JobStop =>
  new JobStop({ reason: FAILURE_REASON[code], code, message });

/** Why an abort happened: the owner cancelled, the wall clock ran out, or the session ended. */
type AbortCause = 'cancelled' | 'budget-wall' | 'session-ended';

const ABORT_MESSAGES: Readonly<Record<AbortCause, string>> = {
  cancelled: 'the job was cancelled',
  'budget-wall': 'the job ran past its wall-time budget',
  'session-ended': 'the session ended, so its jobs stopped',
};

/** How long an owner lease outlives the job's wall budget, for the output store. */
const LEASE_SLACK_MS = 60_000;

export type JobAnswer = { status: number; body: unknown };

export class MediaJobs {
  private records: MediaJobRecord[] | undefined;
  private readonly running = new Map<string, { controller: AbortController; done: Promise<void> }>();
  /** Starts past the concurrency check that have not stored their record yet. */
  private starting = 0;

  constructor(
    private readonly host: MediaJobHost,
    private readonly adapter: MediaJobAdapter = refusingMediaAdapter,
    private readonly budgets: Readonly<Record<MediaJobKind, MediaJobBudget>> = MEDIA_JOB_BUDGETS,
  ) {}

  /** Load the records; a job stored as running that no runner holds was interrupted by an eviction. */
  private async all(): Promise<MediaJobRecord[]> {
    if (this.records !== undefined) return this.records;
    const records = (await this.host.load()) ?? [];
    this.records = records;
    const orphans = records.filter((record) => record.status === 'running' && !this.running.has(record.jobId));
    for (const record of orphans) {
      await this.finish(record, {
        failure: { reason: 'error', code: 'interrupted', message: 'the job stopped when its session object restarted; start it again' },
      });
    }
    return records;
  }

  private async persist(): Promise<void> {
    if (this.records !== undefined) await this.host.save(this.records);
  }

  async list(): Promise<JobAnswer> {
    return { status: 200, body: { ok: true, jobs: await this.all() } };
  }

  async get(jobId: string): Promise<JobAnswer> {
    const record = (await this.all()).find((job) => job.jobId === jobId);
    if (record === undefined) return { status: 404, body: liveFailure('LIVE_NOT_FOUND', 'no such job in this session') };
    return { status: 200, body: { ok: true, job: record } };
  }

  async start(body: unknown): Promise<JobAnswer> {
    const session = this.host.session();
    if (session === undefined) return { status: 404, body: liveFailure('LIVE_NOT_FOUND', 'no such live session') };
    if (session.status !== 'active' || !session.viewable()) {
      return { status: 409, body: liveFailure('LIVE_CLOSED', `the session is ${session.status}; jobs are refused`) };
    }
    const records = await this.all();
    const sizes = await this.host.uploadSizes();
    const request = parseJobRequest(body, session, (path) => sizes.get(path));
    if ('ok' in request) return { status: 400, body: request };
    const fingerprint = JSON.stringify([request.kind, request.input, request.output ?? null, request.key ?? null, request.atMs ?? null]);
    if (request.idempotencyKey !== undefined) {
      const earlier = records.find((job) => job.idempotencyKey === request.idempotencyKey);
      if (earlier !== undefined) {
        if (earlier.fingerprint !== fingerprint) {
          return { status: 409, body: liveFailure('LIVE_CONFLICT', 'idempotencyKey was already used for a different job; use a new key') };
        }
        return { status: 200, body: { ok: true, job: earlier, replayed: true } };
      }
    }
    if (records.filter((job) => job.status === 'running').length + this.starting >= MEDIA_JOB_LIMITS.sessionRunning) {
      return {
        status: 429,
        body: liveFailure('LIVE_LIMIT', `a session runs at most ${MEDIA_JOB_LIMITS.sessionRunning} jobs at once; retry when one ends`, {
          retryAfterMs: 1000,
        }),
      };
    }
    const budget = this.budgets[request.kind];
    const inputBytes = sizes.get(request.input) ?? 0;
    if (inputBytes > budget.inputBytes) {
      return {
        status: 413,
        body: liveFailure('LIVE_LIMIT', `a ${request.kind} job reads at most ${budget.inputBytes} bytes`),
      };
    }
    const jobId = crypto.randomUUID();
    const now = this.host.now();
    // Claimed synchronously, before the first await, so two starts cannot both take the last slot.
    this.starting += 1;
    let refused: LiveFailure | undefined;
    try {
      refused = await this.host.lease(jobId, inputBytes + budget.outputBytes, now.getTime() + budget.wallMs + LEASE_SLACK_MS);
    } finally {
      this.starting -= 1;
    }
    if (refused !== undefined) return { status: refused.code === 'LIVE_LIMIT' ? 429 : 503, body: refused };
    // The session may have ended while the lease was taken; its jobs were stopped then.
    if (session.status !== 'active' || !session.viewable()) {
      await this.host.release(jobId);
      return { status: 409, body: liveFailure('LIVE_CLOSED', `the session is ${session.status}; jobs are refused`) };
    }
    const record: MediaJobRecord = {
      jobId,
      kind: request.kind,
      status: 'running',
      stage: 'probing',
      input: request.input,
      ...(request.output === undefined ? {} : { output: request.output }),
      ...(request.key === undefined ? {} : { key: request.key }),
      ...(request.atMs === undefined ? {} : { atMs: request.atMs }),
      ...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
      fingerprint,
      budget,
      createdAt: now.toISOString(),
    };
    records.push(record);
    this.trim();
    await this.persist();
    await this.reportStage(record);
    const controller = new AbortController();
    const done = this.execute(record, controller).finally(async () => {
      this.running.delete(jobId);
      // `finish` already gave the lease back; this covers a finish that threw first.
      if (record.status === 'running') await this.host.release(jobId);
    });
    this.running.set(jobId, { controller, done });
    if (request.wait) {
      await done;
      return { status: 200, body: { ok: true, job: record } };
    }
    return { status: 202, body: { ok: true, job: record, next: `Poll GET jobs/${jobId}, or watch media.status for the block.` } };
  }

  async cancel(jobId: string): Promise<JobAnswer> {
    const record = (await this.all()).find((job) => job.jobId === jobId);
    if (record === undefined) return { status: 404, body: liveFailure('LIVE_NOT_FOUND', 'no such job in this session') };
    const run = this.running.get(jobId);
    if (run !== undefined) {
      run.controller.abort('cancelled' satisfies AbortCause);
      await run.done;
    }
    return { status: 200, body: { ok: true, job: record } };
  }

  /** Stop every running job because the session ended; their records say so. */
  async stopAll(): Promise<void> {
    const runs = [...this.running.values()];
    for (const run of runs) run.controller.abort('session-ended' satisfies AbortCause);
    await Promise.all(runs.map((run) => run.done));
  }

  /** Keep at most `retained` records, dropping the oldest finished ones. */
  private trim(): void {
    const records = this.records ?? [];
    while (records.length > MEDIA_JOB_LIMITS.retained) {
      const index = records.findIndex((job) => job.status !== 'running');
      if (index === -1) return;
      records.splice(index, 1);
    }
  }

  private async reportStage(record: MediaJobRecord): Promise<void> {
    if (record.key === undefined || record.stage === undefined) return;
    const before = this.host.session()?.mediaState(record.key);
    await this.host.report({
      key: record.key,
      state: 'processing',
      stage: record.stage,
      ...(before?.width === undefined || before.height === undefined ? {} : { width: before.width, height: before.height }),
    });
  }

  private async setStage(record: MediaJobRecord, stage: LiveMediaStage): Promise<void> {
    record.stage = stage;
    await this.persist();
    await this.reportStage(record);
  }

  private async finish(
    record: MediaJobRecord,
    outcome: { result: NonNullable<MediaJobRecord['result']> } | { failure: MediaJobFailure },
  ): Promise<void> {
    // Give the owner lease back before the record reads as ended, so a caller
    // that sees the job end can start the next one at once. A job interrupted by
    // an eviction gives its lease back here too, instead of waiting out its end time.
    await this.host.release(record.jobId);
    delete record.stage;
    record.endedAt = this.host.now().toISOString();
    if ('result' in outcome) {
      record.status = 'succeeded';
      record.result = outcome.result;
    } else {
      record.status = outcome.failure.reason === 'cancelled' ? 'cancelled' : 'failed';
      record.failure = outcome.failure;
    }
    await this.persist();
    if (record.key === undefined) return;
    if ('result' in outcome) {
      const before = this.host.session()?.mediaState(record.key);
      const declared = before?.width !== undefined && before.height !== undefined;
      const { width, height } = outcome.result;
      const measured =
        width !== undefined && height !== undefined && width <= LIVE_LIMITS.mediaDimension && height <= LIVE_LIMITS.mediaDimension;
      await this.host.report({
        key: record.key,
        state: 'ready',
        ...(declared ? { width: before.width as number, height: before.height as number } : measured ? { width, height } : {}),
      });
    } else {
      await this.host.report({ key: record.key, state: 'failed', reason: outcome.failure.reason });
    }
  }

  private async execute(record: MediaJobRecord, controller: AbortController): Promise<void> {
    const { signal } = controller;
    const budget = record.budget;
    const timer = setTimeout(() => controller.abort('budget-wall' satisfies AbortCause), budget.wallMs);
    const aborted = new Promise<never>((_, reject) => {
      const stop = (): void => {
        const cause = (signal.reason as AbortCause | undefined) ?? 'cancelled';
        reject(fail(cause, ABORT_MESSAGES[cause] ?? 'the job was stopped'));
      };
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    });
    aborted.catch(() => undefined);
    /** Wait for `work`, unless the job is aborted first. */
    const guard = <T>(work: Promise<T>): Promise<T> => Promise.race([work, aborted]);
    try {
      const input = await guard(this.host.readUpload(record.input));
      if (input === undefined) throw fail('input-missing', 'the input file is no longer stored; upload it again');
      if (input.bytes.byteLength > budget.inputBytes) {
        throw fail('budget-bytes', `the input is larger than a ${record.kind} job reads (${budget.inputBytes} bytes)`);
      }
      const probed = probeHostedMedia(extensionOf(record.input), input.bytes, { steps: budget.probeSteps });
      await guard(Promise.resolve());
      if (!probed.ok) {
        const code: MediaJobFailureCode =
          probed.status !== 413 ? 'input-unreadable' : probed.over === 'steps' ? 'budget-steps' : probed.over === 'duration' ? 'budget-duration' : 'budget-bytes';
        throw fail(code, probed.message);
      }
      if ((probed.probe.durationMs ?? 0) > budget.durationMs) {
        throw fail('budget-duration', `the input plays longer than a ${record.kind} job takes (${budget.durationMs} ms)`);
      }
      if (record.kind === 'probe') {
        await this.finish(record, { result: { ...probed.probe } });
        return;
      }
      const output = record.output as string;
      const outputType = liveAssetType(output);
      if (outputType === undefined) throw fail('output-rejected', 'the output type is not served');
      if (record.atMs !== undefined && probed.probe.durationMs !== undefined && record.atMs > probed.probe.durationMs) {
        throw fail('out-of-range', `atMs is past the end of the input (${probed.probe.durationMs} ms)`);
      }
      await guard(this.setStage(record, record.kind === 'thumbnail' ? 'thumbnailing' : 'transcoding'));
      const outcome = await guard(
        this.adapter.run(
          {
            kind: record.kind,
            input: { bytes: input.bytes, contentType: input.contentType, probe: probed.probe },
            output: { extension: extensionOf(output), contentType: outputType.contentType },
            ...(record.atMs === undefined ? {} : { atMs: record.atMs }),
            budget,
          },
          signal,
        ),
      );
      if (!outcome.ok) {
        throw fail(outcome.reason === 'unsupported' ? 'unsupported' : 'adapter-error', outcome.message);
      }
      if ((outcome.usage?.cpuMs ?? 0) > budget.cpuMs) {
        throw fail('budget-cpu', `the job used more CPU time than its budget (${budget.cpuMs} ms)`);
      }
      if (outcome.bytes.byteLength === 0 || outcome.bytes.byteLength > budget.outputBytes) {
        throw fail('budget-bytes', `the output must be 1 to ${budget.outputBytes} bytes`);
      }
      const stored = await guard(this.host.storeOutput(output, outcome.bytes, signal));
      if (!stored.ok) {
        throw stored.status === 413 ? fail('budget-bytes', stored.message) : fail('output-rejected', stored.message);
      }
      await this.finish(record, {
        result: { ...stored.probe, outputBytes: outcome.bytes.byteLength, contentType: stored.contentType },
      });
    } catch (error) {
      const failure =
        error instanceof JobStop
          ? error.failure
          : { reason: 'error' as const, code: 'adapter-error' as const, message: 'the job failed unexpectedly' };
      if (failure.code === 'adapter-error' && !(error instanceof JobStop)) {
        console.log(JSON.stringify({ event: 'ak-render.live-media-job-failed', kind: record.kind, code: error instanceof Error ? error.name : 'unknown' }));
      }
      await this.finish(record, { failure });
    } finally {
      clearTimeout(timer);
    }
  }
}
