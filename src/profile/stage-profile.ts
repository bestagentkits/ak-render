/**
 * Opt-in, bounded stage profiling for compose-to-publish.
 *
 * A profiler times named stages (`parse`, `compose`, `compile.body`, `store`, …)
 * and records counts and cache outcomes. It is off unless a caller creates one:
 * `compile()` and the tools take an optional profiler and never build one
 * themselves, so an unprofiled run pays nothing and emits nothing.
 *
 * The report can never carry user content, by construction rather than by
 * redaction: stage, count, cache and operation names come from closed
 * vocabularies below, every value is a number, and the request id is either
 * generated here or must match a short opaque-token pattern. No Page Spec,
 * HTML, title, path, credential or message text has a field to land in.
 *
 * The module uses only Web-standard APIs (`performance`, `crypto`), so the
 * Worker can import it. Memory is sampled through an injected function: Node
 * callers pass `nodeMemorySampler()`; the Worker has no memory API to pass.
 */

/**
 * Stages in pipeline order. `compile.*` are the compiler's own sub-stages.
 * Schema v1 only ever adds names here; a consumer must accept a stage it does
 * not know.
 */
export const PROFILE_STAGES = [
  'read',
  'parse',
  'compose',
  'validate',
  'repair',
  'patch',
  'compile',
  'compile.normalize',
  'compile.theme',
  'compile.verify-ir',
  'compile.assets',
  'compile.body',
  'compile.fonts',
  'compile.css',
  'compile.runtime',
  'compile.assemble',
  'compile.verify',
  'compile.hash',
  'budget',
  'audit',
  'export',
  'store',
  'share',
  'handoff',
] as const;
export type ProfileStage = (typeof PROFILE_STAGES)[number];

/** Size counts a report may carry: input nodes in, output features and bytes out. */
export const PROFILE_COUNTS = [
  'inputBytes',
  'inputNodes',
  'outputBytes',
  'outputFeatures',
  'warnings',
  'diagnostics',
] as const;
export type ProfileCount = (typeof PROFILE_COUNTS)[number];

/** Deterministic reusable assets whose cache outcome a report may carry. */
export const PROFILE_CACHES = ['theme-catalog'] as const;
export type ProfileCache = (typeof PROFILE_CACHES)[number];

export const STAGE_PROFILE_SCHEMA = 'ak-render.stage-profile/v1';

/** At most this many stage records; later distinct stages are counted as dropped. */
export const MAX_PROFILE_STAGES = PROFILE_STAGES.length;

export interface StageRecord {
  stage: ProfileStage;
  /** Number of times the stage ran in this request. */
  calls: number;
  /** Summed wall time across calls, milliseconds. */
  ms: number;
  /** Longest single call, milliseconds. */
  maxMs: number;
}

export interface StageProfileReport {
  schema: typeof STAGE_PROFILE_SCHEMA;
  requestId: string;
  /** The tool or command that ran: a fixed name, never an argument. */
  operation?: string;
  status: 'ok' | 'failed';
  /** The stage that threw, when the request failed inside one. */
  failedStage?: ProfileStage;
  totalMs: number;
  /** Stages in the order they first started, so an enclosing stage comes first. */
  stages: StageRecord[];
  counts: Partial<Record<ProfileCount, number>>;
  cache: Partial<Record<ProfileCache, { hits: number; misses: number }>>;
  memory: { source: 'node-heap' | 'unavailable'; peakHeapBytes?: number; peakRssBytes?: number };
}

export interface MemorySample {
  heapBytes: number;
  rssBytes?: number;
}

export interface StageProfilerOptions {
  /** Correlation id. Anything that is not a short opaque token is replaced. */
  requestId?: string;
  /** A fixed operation name (a tool or command), lower-case with dashes. */
  operation?: string;
  /** Clock in milliseconds; defaults to `performance.now()`. */
  now?: () => number;
  /** Samples memory at each stage boundary; omit where the platform has none. */
  memory?: () => MemorySample | undefined;
}

export interface StageProfiler {
  /** Time a synchronous stage. A throw is recorded as the failed stage and rethrown. */
  time<T>(stage: ProfileStage, run: () => T): T;
  /** Time an asynchronous stage. */
  timeAsync<T>(stage: ProfileStage, run: () => Promise<T>): Promise<T>;
  /**
   * Name the stage a request stopped in when that stage reported its failure
   * as a value instead of throwing. The first failure recorded wins.
   */
  fail(stage: ProfileStage): void;
  /** Set a count (last write wins); non-finite or negative values are ignored. */
  count(name: ProfileCount, value: number): void;
  /** Record one cache lookup for a deterministic reusable asset. */
  cache(name: ProfileCache, hit: boolean): void;
  /** Finish the request. Safe to call more than once; the last call wins. */
  report(status?: 'ok' | 'failed'): StageProfileReport;
}

const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const OPERATION = /^[a-z][a-z0-9-]{0,31}$/u;
const STAGES: ReadonlySet<string> = new Set(PROFILE_STAGES);
const COUNTS: ReadonlySet<string> = new Set(PROFILE_COUNTS);
const CACHES: ReadonlySet<string> = new Set(PROFILE_CACHES);

function generatedRequestId(): string {
  return globalThis.crypto.randomUUID();
}

function round(ms: number): number {
  return Math.round(ms * 1000) / 1000;
}

export function createStageProfiler(options: StageProfilerOptions = {}): StageProfiler {
  const now = options.now ?? (() => performance.now());
  const requestId =
    options.requestId !== undefined && REQUEST_ID.test(options.requestId)
      ? options.requestId
      : generatedRequestId();
  const operation =
    options.operation !== undefined && OPERATION.test(options.operation)
      ? options.operation
      : undefined;
  const started = now();
  const stages = new Map<ProfileStage, StageRecord>();
  const counts: Partial<Record<ProfileCount, number>> = {};
  const cache: Partial<Record<ProfileCache, { hits: number; misses: number }>> = {};
  let failedStage: ProfileStage | undefined;
  let peakHeap: number | undefined;
  let peakRss: number | undefined;

  const sample = (): void => {
    const taken = options.memory?.();
    if (taken === undefined) return;
    if (Number.isFinite(taken.heapBytes)) peakHeap = Math.max(peakHeap ?? 0, taken.heapBytes);
    if (taken.rssBytes !== undefined && Number.isFinite(taken.rssBytes)) {
      peakRss = Math.max(peakRss ?? 0, taken.rssBytes);
    }
  };
  // A stage is listed when it starts, so an enclosing stage precedes the
  // stages it contains; its time is added when it ends.
  const open = (stage: ProfileStage): void => {
    if (STAGES.has(stage) && !stages.has(stage) && stages.size < MAX_PROFILE_STAGES) {
      stages.set(stage, { stage, calls: 0, ms: 0, maxMs: 0 });
    }
  };
  const record = (stage: ProfileStage, elapsed: number): void => {
    const existing = stages.get(stage);
    if (existing === undefined) return;
    existing.calls += 1;
    existing.ms += elapsed;
    existing.maxMs = Math.max(existing.maxMs, elapsed);
  };
  const fail = (stage: ProfileStage): void => {
    // The innermost stage throws first, so it names where the request stopped.
    // An unknown name is ignored, like every other out-of-vocabulary input.
    if (failedStage === undefined && STAGES.has(stage)) failedStage = stage;
  };

  sample();
  return {
    time(stage, run) {
      open(stage);
      const begin = now();
      try {
        return run();
      } catch (error) {
        fail(stage);
        throw error;
      } finally {
        record(stage, now() - begin);
        sample();
      }
    },
    async timeAsync(stage, run) {
      open(stage);
      const begin = now();
      try {
        return await run();
      } catch (error) {
        fail(stage);
        throw error;
      } finally {
        record(stage, now() - begin);
        sample();
      }
    },
    fail,
    count(name, value) {
      if (COUNTS.has(name) && Number.isFinite(value) && value >= 0) counts[name] = value;
    },
    cache(name, hit) {
      if (!CACHES.has(name)) return;
      const entry = cache[name] ?? { hits: 0, misses: 0 };
      if (hit) entry.hits += 1;
      else entry.misses += 1;
      cache[name] = entry;
    },
    report(status) {
      sample();
      const resolved = status ?? (failedStage === undefined ? 'ok' : 'failed');
      return {
        schema: STAGE_PROFILE_SCHEMA,
        requestId,
        ...(operation === undefined ? {} : { operation }),
        status: resolved,
        ...(failedStage === undefined ? {} : { failedStage }),
        totalMs: round(now() - started),
        stages: [...stages.values()].map((entry) => ({
          stage: entry.stage,
          calls: entry.calls,
          ms: round(entry.ms),
          maxMs: round(entry.maxMs),
        })),
        counts: { ...counts },
        cache: Object.fromEntries(
          Object.entries(cache).map(([name, entry]) => [name, { ...entry }]),
        ) as StageProfileReport['cache'],
        memory:
          peakHeap === undefined
            ? { source: 'unavailable' }
            : {
                source: 'node-heap',
                peakHeapBytes: peakHeap,
                ...(peakRss === undefined ? {} : { peakRssBytes: peakRss }),
              },
      };
    },
  };
}

/** True for the values of `AK_RENDER_PROFILE` (or a Worker var) that turn profiling on. */
export function profilingRequested(value: string | undefined): boolean {
  return value === '1' || value === 'true';
}
