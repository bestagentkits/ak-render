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

import { CURRENT_SPEC_VERSION, compile, isRenderError, VERSION } from '../../../src/index.js';
import { type RenderSummary, renderSummary } from '../../../src/mcp/mcp-tool-definitions.js';
import type { Env } from './bindings.js';
import { checkNodes, checkOutputBytes, type BudgetViolation } from './config.js';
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

/** A spec declaring an integer schema version above the deployed compiler's. */
function isNewerContract(details: Record<string, unknown> | undefined): boolean {
  const declared = details?.['documentVersion'];
  return (
    typeof declared === 'number' && Number.isInteger(declared) && declared > CURRENT_SPEC_VERSION
  );
}

export function renderArtifact(payload: RenderPayload, _env: Env): RenderOutcome {
  if (payload.spec === undefined || payload.spec === null) {
    return { ok: false, status: 400, code: 'MISSING_SPEC', message: 'a Page Spec is required' };
  }
  let result: ReturnType<typeof compile>;
  try {
    result = compile(payload.spec, {
      ...(payload.theme === undefined ? {} : { theme: payload.theme }),
      ...(payload.themeToggle === undefined ? {} : { themeToggle: payload.themeToggle }),
      source: 'cloud',
    });
  } catch (error) {
    if (isRenderError(error)) {
      return {
        ok: false,
        status: 422,
        code: error.code,
        message: error.message,
        details: error.path,
        ...(error.path === '$.version' && isNewerContract(error.details)
          ? { contractMismatch: true as const }
          : {}),
      };
    }
    return {
      ok: false,
      status: 422,
      code: 'RENDER_FAILED',
      message: 'the spec could not be compiled',
    };
  }

  const violations: BudgetViolation[] = [];
  const output = checkOutputBytes(result.bytes);
  if (output !== undefined) violations.push(output);
  const nodes = checkNodes(result.ir.nodes.length);
  if (nodes !== undefined) violations.push(nodes);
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
