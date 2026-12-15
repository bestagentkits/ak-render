/**
 * The pure steps `publish` runs around its phases: option checks, the audit
 * summary and gate, and the success receipt.
 */

import { quickUiFindings } from '../audit/ui-audit-quick.js';
import type { Diagnostic } from '../diagnostics.js';
import type { CompileResult } from '../render/render.js';
import {
  DEFAULT_PUBLISH_TIMEOUTS,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_PUBLISH_STORE_ATTEMPTS,
  PUBLISH_QUALITIES,
  PUBLISH_VISIBILITIES,
  type PublishAuditSummary,
  type PublishOptions,
  type PublishQuality,
  type PublishReceipt,
  type PublishTimeouts,
  type PublishVisibility,
  type StoredPublication,
} from './publish-types.js';

/** Diagnostics a receipt carries at most; the rest are counted by validate. */
export const PUBLISH_DIAGNOSTICS_LIMIT = 20;
/** Audit findings a receipt lists at most; counts cover all of them. */
const AUDIT_FINDINGS_LIMIT = 5;
const DEFAULT_STORE_ATTEMPTS = 2;

export interface Settings {
  quality: PublishQuality;
  visibility: PublishVisibility;
  idempotencyKey?: string;
  retainSpec: boolean;
  timeouts: PublishTimeouts;
  attempts: number;
}

export function settingsOf(options: PublishOptions): Settings | string {
  const quality = options.quality ?? 'standard';
  if (!PUBLISH_QUALITIES.includes(quality)) {
    return `quality must be one of ${PUBLISH_QUALITIES.join(', ')}`;
  }
  const visibility = options.visibility ?? 'private';
  if (!PUBLISH_VISIBILITIES.includes(visibility)) {
    return `visibility must be one of ${PUBLISH_VISIBILITIES.join(', ')}`;
  }
  const key = options.idempotencyKey;
  if (
    key !== undefined &&
    (typeof key !== 'string' ||
      key === '' ||
      key.length > MAX_IDEMPOTENCY_KEY_LENGTH ||
      !/^[\x21-\x7e]+$/u.test(key))
  ) {
    return `idempotencyKey must be 1 to ${MAX_IDEMPOTENCY_KEY_LENGTH} printable ASCII characters`;
  }
  const attempts = options.storeAttempts ?? DEFAULT_STORE_ATTEMPTS;
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > MAX_PUBLISH_STORE_ATTEMPTS) {
    return `storeAttempts must be an integer from 1 to ${MAX_PUBLISH_STORE_ATTEMPTS}`;
  }
  const timeouts = { ...DEFAULT_PUBLISH_TIMEOUTS, ...options.timeouts };
  if (Object.values(timeouts).some((ms) => !Number.isFinite(ms) || ms <= 0)) {
    return 'timeouts must be positive numbers of milliseconds';
  }
  return {
    quality,
    visibility,
    ...(key === undefined ? {} : { idempotencyKey: key }),
    retainSpec: options.retainSpec === true,
    timeouts,
    attempts,
  };
}

export const capped = (diagnostics: readonly Diagnostic[]) =>
  diagnostics.slice(0, PUBLISH_DIAGNOSTICS_LIMIT);

export function auditOf(result: CompileResult, quality: PublishQuality): PublishAuditSummary {
  if (quality === 'draft') {
    return {
      preset: 'skipped',
      gate: 'none',
      counts: { error: 0, warning: 0, info: 0 },
      findings: [],
    };
  }
  const findings = quickUiFindings({ html: result.html, ir: result.ir, theme: result.theme });
  const counts = { error: 0, warning: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return {
    preset: 'quick',
    gate: quality === 'strict' ? 'warning' : 'error',
    counts,
    findings: findings
      .slice(0, AUDIT_FINDINGS_LIMIT)
      .map(({ rule, severity, path }) => ({ rule, severity, path })),
  };
}

export const auditRefuses = (audit: PublishAuditSummary) =>
  audit.counts.error > 0 || (audit.gate === 'warning' && audit.counts.warning > 0);

export function successReceipt(
  stored: StoredPublication,
  settings: Settings,
  fields: Omit<PublishReceipt, 'ok' | 'status' | 'phase' | 'shared'>,
  verifiedAt: string,
): PublishReceipt {
  const shared = settings.visibility === 'share' || settings.visibility === 'public';
  const where =
    stored.destination !== undefined
      ? { ...stored.destination, verifiedAt }
      : stored.url === undefined
        ? { out: stored.location }
        : { artifactUrl: stored.url };
  return {
    ok: true,
    status: shared ? 'published' : 'saved-private',
    phase: 'verify',
    ...fields,
    ...where,
    ...(stored.expiresAt === undefined ? {} : { expiresAt: stored.expiresAt }),
    shared,
    ...(stored.specLocation === undefined ? {} : { spec: stored.specLocation }),
    ...(stored.reused === true ? { replayed: true } : {}),
  };
}
