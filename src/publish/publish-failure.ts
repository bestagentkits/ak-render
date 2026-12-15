/**
 * Failures a publish receipt can carry, in the same shape as the hosted
 * failure envelope (`apps/cloud/src/failure.ts`): `code`, `message`,
 * `failure` (the class to branch on), `phase`, `retryable`, `remediation`.
 * The Worker adds `requestId` and `buildSha`. Every code here except the
 * local-only `SHARE_UNAVAILABLE`, `MIRROR_FAILED` and `STORE_MISMATCH` is also a hosted failure
 * class with the same phase and retry default; a unit test keeps the two
 * tables in step.
 */

export const PUBLISH_FAILURE_CODES = [
  'BAD_REQUEST',
  'SPEC_INVALID',
  'CONTRACT_MISMATCH',
  'OUTPUT_TOO_LARGE',
  'AUDIT_FAILED',
  'STORAGE_UNAVAILABLE',
  'VERIFY_FAILED',
  'TIMEOUT',
  'IDEMPOTENCY_CONFLICT',
  'SHARE_UNAVAILABLE',
  'DESTINATION_UNAVAILABLE',
  'DESTINATION_FORBIDDEN',
  'PROMOTION_FAILED',
  'MIRROR_FAILED',
  'STORE_MISMATCH',
  'NOT_FOUND',
  'INTERNAL_ERROR',
] as const;
export type PublishFailureCode = (typeof PUBLISH_FAILURE_CODES)[number];

/** The envelope's phase vocabulary, shared with the hosted failures. */
export type PublishFailurePhase =
  | 'request'
  | 'compile'
  | 'budget'
  | 'audit'
  | 'storage'
  | 'verify'
  | 'lookup'
  | 'internal';

interface FailureClass {
  phase: PublishFailurePhase;
  retryable: boolean;
  remediation: string;
}

export const PUBLISH_FAILURE_CLASSES: Readonly<Record<PublishFailureCode, FailureClass>> = {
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
  OUTPUT_TOO_LARGE: {
    phase: 'budget',
    retryable: false,
    remediation:
      'Reduce the page (fewer blocks, items or embedded assets) to fit the output budget.',
  },
  AUDIT_FAILED: {
    phase: 'audit',
    retryable: false,
    remediation:
      'Fix the audit findings at their paths, or publish with a lower quality preset; nothing was stored.',
  },
  STORAGE_UNAVAILABLE: {
    phase: 'storage',
    retryable: true,
    remediation: 'The page compiled but could not be stored, so no URL was issued; retry shortly.',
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
  SHARE_UNAVAILABLE: {
    phase: 'request',
    retryable: false,
    remediation:
      'Share links are a hosted capability; publish with visibility private here, or use the remote MCP server.',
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
  MIRROR_FAILED: {
    phase: 'storage',
    retryable: false,
    remediation:
      'The stable alias moved and the destination records the new state, but the served folder was not updated to match. Fix the problem named in message (permissions, disk space, a file in the way), then run the same command again: it rewrites the folder from the stored state.',
  },
  STORE_MISMATCH: {
    phase: 'request',
    retryable: false,
    remediation:
      'The served folder holds files at this path that this destination store did not write (pages from another store, whose default is per user and machine, or a hand-written file), and the mirror never overwrites or deletes those; nothing was changed. Run the same command with --store <dir> naming the store that wrote them, move the conflicting files named in message out of the served folder, or choose another --path.',
  },
  NOT_FOUND: {
    phase: 'lookup',
    retryable: false,
    remediation: 'Check the id or URL; render again for a new one.',
  },
  INTERNAL_ERROR: {
    phase: 'internal',
    retryable: true,
    remediation: 'Retry once; report the requestId if it fails again.',
  },
};

/** A failure as `publish` builds it, before the transport adds correlation. */
export interface PublishFailureInit {
  code: PublishFailureCode;
  message: string;
  /** Overrides the class default. */
  retryable?: boolean;
  /** Extra caller-safe fields, such as budget details. */
  details?: unknown;
  /** Overrides the class's remediation when the exact next step is known. */
  remediation?: string;
}

/** The failure on a receipt. */
export interface PublishFailure {
  code: string;
  message: string;
  failure: string;
  phase: string;
  retryable: boolean;
  remediation: string;
  details?: unknown;
  requestId?: string;
  buildSha?: string | null;
}

export function publishFailure(init: PublishFailureInit): PublishFailure {
  const policy = PUBLISH_FAILURE_CLASSES[init.code];
  return {
    code: init.code,
    message: init.message,
    ...(init.details === undefined ? {} : { details: init.details }),
    failure: init.code,
    phase: policy.phase,
    retryable: init.retryable ?? policy.retryable,
    remediation: init.remediation ?? policy.remediation,
  };
}
