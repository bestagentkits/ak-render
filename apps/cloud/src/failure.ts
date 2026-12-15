/**
 * The failure envelope every hosted surface returns: REST JSON bodies and
 * remote MCP tool errors carry the same fields.
 *
 *   code          the specific code, unchanged from earlier releases where one
 *                 existed (e.g. BUDGET_EXCEEDED, SPEC_VALIDATION_ERROR, FORBIDDEN)
 *   message       one short sentence for the caller
 *   failure       the stable public class (FAILURE_CODES); branch on this
 *   phase         the stage that failed: auth, rate-limit, request, compile,
 *                 budget, audit, storage, verify, export, lookup or internal
 *   retryable     whether the same call can succeed later unchanged
 *   retryAfterMs  only when the wait is known (an upper bound)
 *   requestId     correlates the answer with one redacted server-side event
 *   remediation   what the caller should do next, never an internal detail
 *   buildSha      the deployed commit, or null, so deploy lag is visible
 *
 * The matrix lives in apps/cloud/README.md ("Failures"). Nothing in an envelope
 * or in the server-side event names a principal, a secret, a storage key or a
 * stack, and the event never carries spec content or a compiler message.
 */

import type { Env } from './bindings.js';
import { RATE_WINDOW_SECONDS } from './config.js';

export const FAILURE_CODES = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'SHARE_SCOPE_MISSING',
  'AUTH_UNAVAILABLE',
  'RATE_LIMITED',
  'RATE_LIMITER_UNAVAILABLE',
  'BAD_REQUEST',
  'SPEC_INVALID',
  'CONTRACT_MISMATCH',
  'REQUEST_TOO_LARGE',
  'OUTPUT_TOO_LARGE',
  'STORAGE_UNAVAILABLE',
  'EXPORT_UNAVAILABLE',
  'EXPORT_FAILED',
  'AUDIT_FAILED',
  'VERIFY_FAILED',
  'TIMEOUT',
  'IDEMPOTENCY_CONFLICT',
  'DESTINATION_UNAVAILABLE',
  'DESTINATION_FORBIDDEN',
  'PROMOTION_FAILED',
  'NOT_FOUND',
  'EXPIRED',
  'INTERNAL_ERROR',
] as const;

export type FailureCode = (typeof FAILURE_CODES)[number];

export type FailurePhase =
  | 'auth'
  | 'rate-limit'
  | 'request'
  | 'compile'
  | 'budget'
  | 'storage'
  | 'export'
  | 'audit'
  | 'verify'
  | 'lookup'
  | 'internal';

interface FailureClass {
  phase: FailurePhase;
  retryable: boolean;
  remediation: string;
}

/** Phase, default retry policy and remediation per public class. */
export const FAILURE_CLASSES: Readonly<Record<FailureCode, FailureClass>> = {
  UNAUTHENTICATED: {
    phase: 'auth',
    retryable: false,
    remediation: 'Send a valid AgentKit API key or OAuth access token as the bearer.',
  },
  FORBIDDEN: {
    phase: 'auth',
    retryable: false,
    remediation: 'The account lacks this grant; an active Engineer or Marketing kit is required.',
  },
  SHARE_SCOPE_MISSING: {
    phase: 'auth',
    retryable: false,
    remediation:
      'The credential lacks the share scope. Re-authorize with ak-render:share, or render without share.',
  },
  AUTH_UNAVAILABLE: {
    phase: 'auth',
    retryable: true,
    remediation: 'The credential could not be verified right now; retry shortly.',
  },
  RATE_LIMITED: {
    phase: 'rate-limit',
    retryable: true,
    remediation: 'Wait retryAfterMs, then retry once. Do not retry in a loop.',
  },
  RATE_LIMITER_UNAVAILABLE: {
    phase: 'rate-limit',
    retryable: true,
    remediation:
      'The rate limiter is unavailable, so the call was refused (fail closed); this is not your quota. Retry later and report the requestId if it persists.',
  },
  BAD_REQUEST: {
    phase: 'request',
    retryable: false,
    remediation: 'Fix the request body or arguments named in message.',
  },
  SPEC_INVALID: {
    phase: 'compile',
    retryable: false,
    remediation: 'Fix the spec at the reported path (validate lists every diagnostic), then retry.',
  },
  CONTRACT_MISMATCH: {
    phase: 'compile',
    retryable: false,
    remediation:
      'The spec targets a newer contract than this deployment; GET /v1/version shows the deployed build. Use a supported spec version.',
  },
  REQUEST_TOO_LARGE: {
    phase: 'request',
    retryable: false,
    remediation: 'Send a smaller request: the body is over the 1 MiB budget.',
  },
  OUTPUT_TOO_LARGE: {
    phase: 'budget',
    retryable: false,
    remediation: 'Reduce the page (fewer blocks, items or embedded assets) to fit the output budget.',
  },
  STORAGE_UNAVAILABLE: {
    phase: 'storage',
    retryable: true,
    remediation: 'The page compiled but could not be stored, so no URL was issued; retry shortly.',
  },
  EXPORT_UNAVAILABLE: {
    phase: 'export',
    retryable: false,
    remediation: 'This deployment cannot export that format; export html or use the local CLI.',
  },
  EXPORT_FAILED: {
    phase: 'export',
    retryable: true,
    remediation: 'The browser export failed; retry once, or export html.',
  },
  AUDIT_FAILED: {
    phase: 'audit',
    retryable: false,
    remediation:
      'Fix the audit findings at their paths, or publish with a lower quality preset; nothing was stored.',
  },
  VERIFY_FAILED: {
    phase: 'verify',
    retryable: true,
    remediation:
      'The stored page could not be read back with the expected hash, so no URL was issued; retry with the same idempotencyKey.',
  },
  TIMEOUT: {
    phase: 'budget',
    retryable: true,
    remediation:
      'A phase ran past its time ceiling; nothing was reported as published. Retry once with the same idempotencyKey.',
  },
  IDEMPOTENCY_CONFLICT: {
    phase: 'request',
    retryable: false,
    remediation:
      'This idempotencyKey already published different content or options; use a new key for a new page.',
  },
  DESTINATION_UNAVAILABLE: {
    phase: 'request',
    retryable: false,
    remediation:
      'Name a destination this deployment configures (destination list shows them); public reports need one.',
  },
  DESTINATION_FORBIDDEN: {
    phase: 'request',
    retryable: false,
    remediation:
      'The destination policy or the path owner refuses this caller or visibility; publish privately, choose another path, or ask the operator to allow public reports.',
  },
  PROMOTION_FAILED: {
    phase: 'storage',
    retryable: true,
    remediation:
      'The version was stored but the stable alias did not move, so the URL still serves the earlier version; retry with the same idempotencyKey.',
  },
  NOT_FOUND: {
    phase: 'lookup',
    retryable: false,
    remediation: 'Check the id or URL; render again for a new one.',
  },
  EXPIRED: {
    phase: 'lookup',
    retryable: false,
    remediation: 'Render again for a new URL.',
  },
  INTERNAL_ERROR: {
    phase: 'internal',
    retryable: true,
    remediation: 'Retry once; report the requestId if it fails again.',
  },
};

/** One failure before it is put on the wire. */
export interface Failure {
  status: number;
  /** The specific code; kept stable for existing clients. */
  code: string;
  message: string;
  failure: FailureCode;
  /** Overrides the class default (e.g. a missing binding is not retryable). */
  retryable?: boolean;
  /** Overrides the class remediation when this case needs other advice. */
  remediation?: string;
  retryAfterMs?: number;
  /** Extra caller-safe fields kept from earlier releases: details, path, diagnostics. */
  extra?: Record<string, unknown>;
  /** Server-side only: a short internal stage note, never sent to the caller. */
  internal?: string;
}

/** Where a failure happened, for the envelope and the server-side event. */
export interface FailureContext {
  requestId: string;
  buildSha: string | null;
  surface: 'rest' | 'mcp';
  /** The route or tool, e.g. `POST /v1/share` or `render`. */
  operation: string;
}

export function buildShaOf(env: Pick<Env, 'BUILD_SHA'>): string | null {
  return env.BUILD_SHA === undefined || env.BUILD_SHA === '' ? null : env.BUILD_SHA;
}

export function failureContext(
  env: Pick<Env, 'BUILD_SHA'>,
  surface: FailureContext['surface'],
  operation: string,
  requestId: string = crypto.randomUUID(),
): FailureContext {
  return { requestId, buildSha: buildShaOf(env), surface, operation };
}

/** The upper bound on a rate-limit wait: the binding's whole period. */
export const RATE_LIMIT_RETRY_AFTER_MS = RATE_WINDOW_SECONDS * 1000;

/** The caller-facing envelope. */
export function envelope(failure: Failure, context: FailureContext): Record<string, unknown> {
  const policy = FAILURE_CLASSES[failure.failure];
  return {
    code: failure.code,
    message: failure.message,
    ...failure.extra,
    failure: failure.failure,
    phase: policy.phase,
    retryable: failure.retryable ?? policy.retryable,
    ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
    requestId: context.requestId,
    remediation: failure.remediation ?? policy.remediation,
    buildSha: context.buildSha,
  };
}

/**
 * The redacted server-side event for one failure: enough for an operator to
 * find the failed stage from a requestId, and nothing a caller sent.
 */
export function reportFailure(failure: Failure, context: FailureContext): void {
  console.log(
    JSON.stringify({
      event: 'ak-render.failure',
      requestId: context.requestId,
      surface: context.surface,
      operation: context.operation,
      failure: failure.failure,
      code: failure.code,
      phase: FAILURE_CLASSES[failure.failure].phase,
      status: failure.status,
      buildSha: context.buildSha,
      ...(failure.internal === undefined ? {} : { internal: failure.internal }),
    }),
  );
}
