/**
 * The one error type of the Cloud Docs client. A message says what happened
 * and what to do; it never holds a token.
 */

import type { Diagnostic } from '../diagnostics.js';

export type CloudErrorCode =
  | 'CONFIG'
  | 'UNAUTHENTICATED'
  | 'DOC_BAD_REQUEST'
  | 'DOC_FORBIDDEN'
  | 'DOC_NOT_FOUND'
  | 'DOC_CONFLICT'
  | 'DOC_REJECTED'
  | 'DOC_QUOTA'
  | 'DOC_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'NETWORK'
  | 'REDIRECT'
  | 'BAD_RESPONSE';

export class CloudDocumentError extends Error {
  override readonly name = 'CloudDocumentError';

  constructor(
    readonly code: CloudErrorCode,
    message: string,
    readonly details: {
      /** HTTP status of the answer, when there was one. */
      status?: number;
      /** How long the service asked the caller to wait before trying again. */
      retryAfterSeconds?: number;
      /** A command that helps, when one is known. */
      next?: string;
      currentRevision?: number;
      changedBlocks?: string[];
      changedFrame?: boolean;
      diagnostics?: Diagnostic[];
    } = {},
  ) {
    super(message);
  }

  get status(): number | undefined {
    return this.details.status;
  }

  get next(): string | undefined {
    return this.details.next;
  }

  /** The request may or may not have taken effect; retry it with the same idempotency key. */
  get transient(): boolean {
    return ['NETWORK', 'DOC_UNAVAILABLE', 'RATE_LIMITED', 'BAD_RESPONSE'].includes(this.code);
  }
}
