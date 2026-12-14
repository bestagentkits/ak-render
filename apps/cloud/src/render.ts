/**
 * Compile a Page Spec with the same package code the local CLI uses.
 *
 * The cloud renderer is a transport, not a second implementation: it calls the
 * published compiler, so cloud output and local output are identical for the
 * same spec, version, and options. The parity test asserts exactly that.
 *
 * Every hosted surface compiles here: the REST routes and the remote MCP
 * `render` tool alike. A REST render response is never stored; a share, and the
 * short-lived artifact a remote MCP render returns a URL for, are the only
 * things persisted, and the caller must hold the matching scope for each.
 */

import {
  compile,
  createStageProfiler,
  isRenderError,
  profilingRequested,
  type StageProfiler,
  VERSION,
} from '../../../src/index.js';
import { type RenderSummary, renderSummary } from '../../../src/mcp/mcp-tool-definitions.js';
import type { Env } from './bindings.js';
import { checkNodes, checkOutputBytes, type BudgetViolation } from './config.js';
import { isNewerContract } from './failure-classify.js';
import type { RetainedSpec } from './share.js';

export interface RenderPayload {
  /** A Page Spec as an object (JSON) or a string (YAML or JSON text). */
  spec: unknown;
  theme?: unknown;
  themeToggle?: boolean;
}

export interface RenderedArtifact {
  html: string;
  bytes: number;
  hash: string;
  nodes: number;
  version: string;
  /** The compact summary MCP returns in place of the HTML. */
  summary: RenderSummary;
}

export type RenderOutcome =
  | { ok: true; artifact: RenderedArtifact }
  | { ok: false; status: 400 | 413; code: string; message: string; details?: unknown }
  | {
      ok: false;
      status: 422;
      code: string;
      message: string;
      details?: unknown;
      /** Set only when the spec declares a newer schema than this compiler. */
      contractMismatch?: true;
    };

/**
 * One hosted request's stage profile. With `AK_RENDER_PROFILE=1` it times the
 * compile, the budget check and the R2 write (`store` or `share`), then logs
 * one redacted line when the request ends: stage names, counts, the outcome,
 * the failure code and the request id that also answers the caller in the
 * failure envelope and `x-request-id`, never the spec, the HTML or the
 * caller. Without the var every method runs its work plainly and logs nothing.
 */
export interface RenderProfile {
  /** The compile-time profiler, or undefined when profiling is off. */
  readonly profiler: StageProfiler | undefined;
  /** Time an asynchronous stage such as the R2 write or the export browser. */
  time<T>(stage: 'store' | 'share' | 'export', run: () => Promise<T>): Promise<T>;
  /**
   * Log the line once. A failure code marks the request failed; `stage` names
   * where it stopped when that stage returned its failure instead of throwing.
   */
  finish(code?: string, stage?: 'export'): void;
}

export function renderProfile(env: Env, requestId: string, operation: string): RenderProfile {
  if (!profilingRequested(env.AK_RENDER_PROFILE)) {
    return { profiler: undefined, time: (_stage, run) => run(), finish: () => undefined };
  }
  const profiler = createStageProfiler({ operation, requestId });
  let finished = false;
  return {
    profiler,
    time: (stage, run) => profiler.timeAsync(stage, run),
    finish(code, stage) {
      if (finished) return;
      finished = true;
      if (code !== undefined && stage !== undefined) profiler.fail(stage);
      const report = profiler.report(code === undefined ? 'ok' : 'failed');
      console.log(
        JSON.stringify({
          event: 'ak-render.stage-profile',
          ...report,
          ...(code === undefined ? {} : { code }),
        }),
      );
    },
  };
}

/**
 * Compile one payload, profiled through `profile` when one is on. A failed
 * compile ends the profile with its code; a successful one leaves the profile
 * open for the caller to time storage and finish it.
 */
export function renderArtifact(payload: RenderPayload, profile?: RenderProfile): RenderOutcome {
  const outcome = compileArtifact(payload, profile?.profiler);
  if (!outcome.ok) profile?.finish(outcome.code);
  return outcome;
}

function compileArtifact(payload: RenderPayload, profiler?: StageProfiler): RenderOutcome {
  if (payload.spec === undefined || payload.spec === null) {
    return { ok: false, status: 400, code: 'MISSING_SPEC', message: 'a Page Spec is required' };
  }
  const build = () =>
    compile(payload.spec, {
      ...(profiler === undefined ? {} : { profiler }),
      ...(payload.theme === undefined ? {} : { theme: payload.theme }),
      ...(payload.themeToggle === undefined ? {} : { themeToggle: payload.themeToggle }),
      source: 'cloud',
    });
  let result: ReturnType<typeof compile>;
  try {
    result = profiler === undefined ? build() : profiler.time('compile', build);
  } catch (error) {
    if (isRenderError(error)) {
      return {
        ok: false,
        status: 422,
        code: error.code,
        message: error.message,
        details: error.path,
        ...(isNewerContract(error) ? { contractMismatch: true as const } : {}),
      };
    }
    return {
      ok: false,
      status: 422,
      code: 'RENDER_FAILED',
      message: 'the spec could not be compiled',
    };
  }

  const compiled = result;
  const check = (): BudgetViolation[] =>
    [checkOutputBytes(compiled.bytes), checkNodes(compiled.ir.nodes.length)].filter(
      (violation): violation is BudgetViolation => violation !== undefined,
    );
  const violations = profiler === undefined ? check() : profiler.time('budget', check);
  if (violations.length > 0) {
    profiler?.fail('budget');
    const first = violations[0];
    return {
      ok: false,
      status: 413,
      code: 'BUDGET_EXCEEDED',
      message: `the artifact exceeds the ${first?.budget ?? 'output'} budget`,
      details: violations,
    };
  }

  return {
    ok: true,
    artifact: {
      html: result.html,
      bytes: result.bytes,
      hash: result.hash,
      nodes: result.ir.nodes.length,
      version: VERSION,
      summary: renderSummary(result),
    },
  };
}

/**
 * The spec source to keep for `retainSpec`, as the caller sent it: text stays
 * byte for byte (JSON when it opens with `{`, YAML otherwise), and a parsed
 * object is written back as indented JSON, which the compiler reads the same.
 */
export function retainedSpec(spec: unknown): RetainedSpec {
  if (typeof spec === 'string') {
    return { source: spec, format: spec.trimStart().startsWith('{') ? 'json' : 'yaml' };
  }
  return { source: `${JSON.stringify(spec, null, 2)}\n`, format: 'json' };
}
