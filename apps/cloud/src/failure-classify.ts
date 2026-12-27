/**
 * Map the specific codes the worker already returns onto the public failure
 * classes, so every existing code keeps its value and gains a class.
 */

import { CURRENT_SPEC_VERSION, type RenderError } from '../../../src/index.js';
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
  AUDIT_UNAVAILABLE: 'EXPORT_UNAVAILABLE',
  AUDIT_FAILED: 'EXPORT_FAILED',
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
  /** The missing scope is outside the free tier, so re-authorizing cannot add it. */
  freeTier?: true;
  /** The spec declares an integer schema version newer than the deployed compiler. */
  contractMismatch?: boolean;
}

function budgetClass(details: unknown): FailureCode {
  const first = Array.isArray(details) ? (details[0] as BudgetViolation | undefined) : undefined;
  return first?.budget === 'request-bytes' ? 'REQUEST_TOO_LARGE' : 'OUTPUT_TOO_LARGE';
}

/**
 * A compiler error refusing a spec that declares an integer schema version
 * above the deployed compiler's. Every surface that compiles a spec asks this,
 * so the same spec gets the same class from REST and from every MCP tool.
 */
export function isNewerContract(error: Pick<RenderError, 'path' | 'details'>): boolean {
  if (error.path !== '$.version') return false;
  const declared = error.details?.['documentVersion'];
  return (
    typeof declared === 'number' && Number.isInteger(declared) && declared > CURRENT_SPEC_VERSION
  );
}

/**
 * Only a spec declaring an integer version above the deployed compiler's is a
 * contract mismatch; a malformed version ("abc", -1, 1.5) is a spec to fix.
 */
function specClass(outcome: CodedOutcome): FailureCode {
  return outcome.contractMismatch === true ? 'CONTRACT_MISMATCH' : 'SPEC_INVALID';
}

/** Route shapes the worker serves; ids in a path are capabilities and storage keys. */
const ROUTE_PATTERNS: readonly [RegExp, string][] = [
  [/^\/v1\/share\/[^/]+$/u, '/v1/share/:id'],
  [/^\/v1\/artifact\/[^/]+$/u, '/v1/artifact/:id'],
  [/^\/v1\/download\/[^/]+\/[^/]+\/[^/]+$/u, '/v1/download/:kind/:id/:format'],
  [/^\/v1\/live\/[^/]+\/media\/.+$/u, '/v1/live/:id/media/:path'],
  [/^\/v1\/live\/[^/]+\/m\/.+$/u, '/v1/live/:id/m/:asset'],
  [/^\/v1\/live\/[^/]+\/jobs(?:\/[^/]+(?:\/cancel)?)?$/u, '/v1/live/:id/jobs'],
  [/^\/v1\/live\/(?!preferences$)[^/]+(?:\/(events|snapshot|frame|patch|update|finish|cancel|disable))?$/u, '/v1/live/:id'],
  [/^\/v1\/documents\/(?!import$)[^/]+(?:\/(?:revisions|reviews|presence|diff|restore|export|undelete|transfer|visibility|audit|managers|grants(?:\/[^/]+)?|shares(?:\/[^/]+(?:\/confirm)?)?))?$/u, '/v1/documents/:id'],
  [/^\/v1\/documents(?:\/import)?$/u, ''],
  [/^\/(?:mcp|v1\/(?:render|share|screenshot|pdf|version|live|live\/preferences))$/u, ''],
];

/**
 * The route pattern a failure event names: never the raw path, so an id in
 * it (a share or artifact capability, and its storage key) never reaches a log.
 * A path the worker does not route is logged as `other`.
 */
export function routeOperation(method: string, pathname: string): string {
  const verb = /^[A-Z]{1,10}$/u.test(method.toUpperCase()) ? method.toUpperCase() : 'OTHER';
  for (const [pattern, name] of ROUTE_PATTERNS) {
    if (pattern.test(pathname)) return `${verb} ${name === '' ? pathname : name}`;
  }
  return `${verb} other`;
}

/** Advice for a free-tier share refusal: a new grant can never add the scope. */
export const FREE_TIER_SHARE_REMEDIATION =
  'Sharing needs an active AgentKit kit; re-authorizing will not add it. Render without share for a private link.';

export function classify(outcome: CodedOutcome): Failure {
  let failure: FailureCode;
  if (outcome.code === 'FORBIDDEN' && outcome.missingScope === 'share') {
    failure = 'SHARE_SCOPE_MISSING';
  } else if (outcome.code === 'BUDGET_EXCEEDED') {
    failure = budgetClass(outcome.details);
  } else if (outcome.code.startsWith('SPEC_')) {
    failure = specClass(outcome);
  } else {
    failure = BY_CODE[outcome.code] ?? 'INTERNAL_ERROR';
  }
  return {
    status: outcome.status,
    code: outcome.code,
    message: outcome.message,
    failure,
    ...(failure === 'SHARE_SCOPE_MISSING' && outcome.freeTier === true
      ? { remediation: FREE_TIER_SHARE_REMEDIATION }
      : {}),
    ...(failure === 'RATE_LIMITED' ? { retryAfterMs: RATE_LIMIT_RETRY_AFTER_MS } : {}),
    ...(outcome.details === undefined ? {} : { extra: { details: outcome.details } }),
  };
}
