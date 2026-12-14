/**
 * Map the specific codes the worker already returns onto the public failure
 * classes, so every existing code keeps its value and gains a class.
 */

import type { BudgetViolation } from './config.js';
import { type Failure, type FailureCode, RATE_LIMIT_RETRY_AFTER_MS } from './failure.js';

const BY_CODE: Readonly<Record<string, FailureCode>> = {
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  ENTITLEMENT_INACTIVE: 'FORBIDDEN',
  ENTITLEMENTS_UNREACHABLE: 'AUTH_UNAVAILABLE',
  ENTITLEMENTS_ERROR: 'AUTH_UNAVAILABLE',
  ENTITLEMENTS_MALFORMED: 'AUTH_UNAVAILABLE',
  JWKS_UNREACHABLE: 'AUTH_UNAVAILABLE',
  RATE_LIMITED: 'RATE_LIMITED',
  RATE_LIMITER_UNAVAILABLE: 'RATE_LIMITER_UNAVAILABLE',
  INVALID_BODY: 'BAD_REQUEST',
  INVALID_ARGUMENT: 'BAD_REQUEST',
  MISSING_SPEC: 'SPEC_INVALID',
  RENDER_FAILED: 'SPEC_INVALID',
  POLICY_VIOLATION: 'SPEC_INVALID',
  STORAGE_UNAVAILABLE: 'STORAGE_UNAVAILABLE',
  EXPORT_UNAVAILABLE: 'EXPORT_UNAVAILABLE',
  DOWNLOAD_UNAVAILABLE: 'EXPORT_UNAVAILABLE',
  SPEC_NOT_RETAINED: 'EXPORT_UNAVAILABLE',
  EXPORT_FAILED: 'EXPORT_FAILED',
  NOT_FOUND: 'NOT_FOUND',
  EXPIRED: 'EXPIRED',
};

export interface CodedOutcome {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  /** A scope `authorize` found missing. */
  missingScope?: string;
}

function budgetClass(details: unknown): FailureCode {
  const first = Array.isArray(details) ? (details[0] as BudgetViolation | undefined) : undefined;
  return first?.budget === 'request-bytes' ? 'REQUEST_TOO_LARGE' : 'OUTPUT_TOO_LARGE';
}

/** A compile error at `$.version` is a spec written for another contract. */
function specClass(details: unknown): FailureCode {
  return details === '$.version' || details === 'version' ? 'CONTRACT_MISMATCH' : 'SPEC_INVALID';
}

export function classify(outcome: CodedOutcome): Failure {
  let failure: FailureCode;
  if (outcome.code === 'FORBIDDEN' && outcome.missingScope === 'share') {
    failure = 'SHARE_SCOPE_MISSING';
  } else if (outcome.code === 'BUDGET_EXCEEDED') {
    failure = budgetClass(outcome.details);
  } else if (outcome.code.startsWith('SPEC_')) {
    failure = specClass(outcome.details);
  } else {
    failure = BY_CODE[outcome.code] ?? 'INTERNAL_ERROR';
  }
  return {
    status: outcome.status,
    code: outcome.code,
    message: outcome.message,
    failure,
    ...(failure === 'RATE_LIMITED' ? { retryAfterMs: RATE_LIMIT_RETRY_AFTER_MS } : {}),
    ...(outcome.details === undefined ? {} : { extra: { details: outcome.details } }),
  };
}
