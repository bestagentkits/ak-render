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
 * Compile one payload. With `AK_RENDER_PROFILE=1` the compile is profiled and
 * one redacted line is logged: stage names, counts, the outcome and the
 * request id, never the spec, the HTML or the caller. `requestId` correlates
 * that line with the caller's request; one is generated when none is passed.
 */
export function renderArtifact(
  payload: RenderPayload,
  env: Env,
  requestId?: string,
): RenderOutcome {
  if (!profilingRequested(env.AK_RENDER_PROFILE)) return compileArtifact(payload);
  const profiler = createStageProfiler({
    operation: 'render',
    ...(requestId === undefined ? {} : { requestId }),
  });
  const outcome = compileArtifact(payload, profiler);
  const report = profiler.report(outcome.ok ? 'ok' : 'failed');
  console.log(
    JSON.stringify({
      event: 'ak-render.stage-profile',
      ...report,
      ...(outcome.ok ? {} : { code: outcome.code }),
    }),
  );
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
