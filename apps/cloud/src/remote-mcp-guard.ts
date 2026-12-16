/**
 * Authorization, metering and failure reporting for remote MCP tools, shared
 * by the endpoint and the tools that live in their own modules.
 */

import { failure, type ToolResult } from '../../../src/mcp/mcp-protocol.js';
import type { ToolAuth } from '../../../src/mcp/capability-manifest.js';
import type { McpTool } from '../../../src/mcp/mcp-tool-definitions.js';
import { type AuthOutcome, admitTier, authorizeAll, type Principal, type Scope } from './auth.js';
import type { Env } from './bindings.js';
import type { RateLimitKey } from './config.js';
import {
  buildShaOf,
  envelope,
  type Failure,
  type FailureContext,
  reportFailure,
} from './failure.js';
import { classify } from './failure-classify.js';
import { checkRateLimit, rateLimitFailure } from './rate-limit.js';

/** Per-request context every remote tool call receives. */
export interface RemoteMcpContext {
  env: Env;
  now: Date;
  /** Origin artifact URLs are built against: the endpoint the caller reached. */
  origin: string;
  /** The caller's IP, the key for the limits that apply before a bearer. */
  clientIp: string;
  /** The request's principal, resolved at most once per HTTP request. */
  principal: () => Promise<AuthOutcome>;
  /** Correlates every failure in this HTTP request with its server-side event. */
  requestId: string;
}

/**
 * A hosted tool. `auth` declares the grant its `run` checks, so the capability
 * manifest can report it; a test calls every tool without a bearer to keep the
 * two in step.
 */
export type RemoteTool = McpTool<RemoteMcpContext, ToolResult | Promise<ToolResult>> & {
  readonly auth: ToolAuth;
};

/** A tool error in the shared failure envelope, reported server-side first. */
export function toolFailure(context: RemoteMcpContext, operation: string, value: Failure): ToolResult {
  const where = failureWhere(context, operation);
  reportFailure(value, where);
  return failure(envelope(value, where));
}

/** An argument the caller got wrong, in the envelope. */
export const badArgument = (context: RemoteMcpContext, operation: string, message: string): ToolResult =>
  toolFailure(context, operation, classify({ status: 400, code: 'INVALID_ARGUMENT', message }));

/** Where a failure is reported and correlated, for one tool call. */
export function failureWhere(context: RemoteMcpContext, operation: string): FailureContext {
  return {
    requestId: context.requestId,
    buildSha: buildShaOf(context.env),
    surface: 'mcp',
    operation,
  };
}

/**
 * Authenticate, check every scope, then count the one rate-limit class the
 * call belongs to. Scopes are checked before anything is counted, so a refused
 * call consumes nothing. A refusal is the same failure the REST route returns.
 */
export async function admit(
  context: RemoteMcpContext,
  scopes: readonly Scope[],
  limit: RateLimitKey | undefined,
): Promise<{ ok: true; principal: Principal } | { ok: false; failure: Failure }> {
  const authorized = authorizeAll(await context.principal(), scopes);
  const outcome =
    authorized.ok && scopes.length > 0 ? await admitTier(context.env, authorized.principal) : authorized;
  if (!outcome.ok) return { ok: false, failure: classify(outcome) };
  if (limit !== undefined) {
    const limited = await checkRateLimit(context.env, limit, outcome.principal.subject);
    if (!limited.ok) return { ok: false, failure: rateLimitFailure(limit, limited.reason) };
  }
  return { ok: true, principal: outcome.principal };
}

/** `admit`, with a refusal already turned into a reported tool error. */
export async function guard(
  context: RemoteMcpContext,
  operation: string,
  scopes: readonly Scope[],
  limit: RateLimitKey,
): Promise<{ ok: true; principal: Principal } | { ok: false; result: ToolResult }> {
  const admitted = await admit(context, scopes, limit);
  return admitted.ok
    ? admitted
    : { ok: false, result: toolFailure(context, operation, admitted.failure) };
}
