/**
 * Rate limits through the Workers Rate Limiting binding, shared by REST and MCP.
 *
 * Every route class has its own binding (`ratelimits` in wrangler.jsonc), so a
 * key needs no route prefix: per-subject classes key on the subject, per-IP
 * classes on the client IP. REST routes and MCP tool calls count against the
 * same bindings, so MCP is never a way around a REST limit.
 *
 * The binding counts per Cloudflare location and is eventually consistent by
 * design. That is the trade this worker wants: the limit is a cost guard, not
 * an accounting system, and the budgets in config.ts are the hard limit. Unlike
 * a KV counter it has no per-key write ceiling, so a burst or a batch cannot
 * make the limiter itself fail.
 *
 * Any limiter fault (a missing binding, a thrown call, an unexpected answer)
 * fails closed: the call is refused. It is reported as
 * `RATE_LIMITER_UNAVAILABLE`, never as `RATE_LIMITED`, so a caller does not
 * mistake an infrastructure fault for its own quota.
 */

import type { Env, RateLimitBinding } from './bindings.js';
import type { RateLimitKey } from './config.js';
import type { Failure } from './failure.js';
import { classify } from './failure-classify.js';

/** The binding that enforces each route class. */
export const RATE_LIMIT_BINDINGS = {
  render: 'RATE_LIMIT_RENDER',
  share: 'RATE_LIMIT_SHARE',
  export: 'RATE_LIMIT_EXPORT',
  validate: 'RATE_LIMIT_VALIDATE',
  'anon-ip': 'RATE_LIMIT_ANON_IP',
  'auth-ip': 'RATE_LIMIT_AUTH_IP',
  audit: 'RATE_LIMIT_AUDIT',
  free: 'RATE_LIMIT_FREE',
} as const satisfies Record<RateLimitKey, keyof Env>;

/**
 * Why a call was refused: `limited` is the caller's quota; `missing` and
 * `fault` are the limiter's own failure (a deploy without the binding, or a
 * thrown or malformed answer).
 */
export type RateLimitOutcome = { ok: true } | { ok: false; reason: 'limited' | 'missing' | 'fault' };

/** Count one call against `key` in a route class. */
export async function checkRateLimit(
  env: Env,
  route: RateLimitKey,
  key: string,
): Promise<RateLimitOutcome> {
  const binding: RateLimitBinding | undefined = env[RATE_LIMIT_BINDINGS[route]];
  if (binding === undefined || typeof binding.limit !== 'function') {
    return { ok: false, reason: 'missing' };
  }
  try {
    const outcome = await binding.limit({ key });
    if (typeof outcome?.success !== 'boolean') return { ok: false, reason: 'fault' };
    return outcome.success ? { ok: true } : { ok: false, reason: 'limited' };
  } catch {
    return { ok: false, reason: 'fault' };
  }
}

/** Advice for a deployment without the limiter binding: never a retry. */
export const MISSING_LIMITER_REMEDIATION =
  'This deployment is missing its rate limiter binding, a configuration fault that a repeated call cannot fix. Report the requestId to the operator.';

/** The failure for a refused call; the internal note names the stage only. */
export function rateLimitFailure(
  route: RateLimitKey,
  reason: 'limited' | 'missing' | 'fault',
  limitedMessage = `too many ${route} requests`,
): Failure {
  if (reason === 'limited') {
    return classify({ status: 429, code: 'RATE_LIMITED', message: limitedMessage });
  }
  return {
    ...classify({
      status: 503,
      code: 'RATE_LIMITER_UNAVAILABLE',
      message: `the ${route} rate limiter is unavailable, so the call was refused`,
    }),
    // A missing binding is a deployment fault: retrying cannot help, so the
    // advice must not say to retry.
    retryable: reason === 'fault',
    ...(reason === 'missing' ? { remediation: MISSING_LIMITER_REMEDIATION } : {}),
    internal: `rate-limit:${route}:${reason}`,
  };
}

/** The caller's IP as Cloudflare reports it; one shared bucket when absent. */
export function clientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') ?? 'unknown';
}
