/**
 * Check a QGP receipt before trusting it, and turn it into a decision.
 *
 * A receipt is evidence about exact bytes under an exact policy. It is refused
 * when its schema or protocol is unknown, its digest does not match its body,
 * it names other bytes (stale: the page changed since), another policy, or its
 * browser evidence has expired, when it contradicts itself (a `pass` that did
 * not complete, a blocking count that does not match its list), or when the
 * caller's findings are not the ones it binds.
 *
 * The digest is unkeyed SHA-256: it detects an accidental or inconsistent
 * edit, not a forgery, because anyone can recompute it. Authenticity needs the
 * host-keyed seal (`qgp-seal.ts`).
 *
 * An override is a separate record with an actor and a reason. It covers a
 * `fail` only: it never edits a finding, and it never turns `inconclusive` or
 * `skipped` into anything, because what was not checked cannot be accepted.
 */

import { sha256 } from '../mcp/capability-manifest.js';
import {
  QGP_PROTOCOL,
  QGP_RECEIPT_SCHEMA,
  type QgpDecision,
  type QgpEnforcement,
  type QgpOverrideRecord,
  type QgpReceipt,
} from './qgp-contract.js';
import { QGP_BLOCKING_LISTED, qgpFindingsDigest, qgpReceiptDigest } from './qgp-receipt.js';

export interface QgpCheck {
  ok: boolean;
  problems: string[];
}

const VERDICTS = ['pass', 'fail', 'inconclusive', 'skipped'];
const EXECUTIONS = ['completed', 'error', 'cancelled', 'skipped'];
const DIGEST = /^sha256:[0-9a-f]{64}$/u;

/** Structural check of untrusted JSON. Unknown versions are refused, never guessed. */
export function validateQgpReceipt(value: unknown): QgpCheck {
  const problems: string[] = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, problems: ['a receipt must be an object'] };
  }
  const receipt = value as Record<string, unknown>;
  if (receipt.schema !== QGP_RECEIPT_SCHEMA) {
    problems.push(
      `unknown receipt schema ${JSON.stringify(receipt.schema)}; this build reads ${QGP_RECEIPT_SCHEMA}`,
    );
  }
  if (receipt.protocol !== QGP_PROTOCOL) {
    problems.push(
      `unknown protocol ${JSON.stringify(receipt.protocol)}; this build speaks ${QGP_PROTOCOL}`,
    );
  }
  if (typeof receipt.digest !== 'string' || !DIGEST.test(receipt.digest)) {
    problems.push('digest must be sha256:<64 hex>');
  }
  if (!VERDICTS.includes(String(receipt.verdict))) problems.push('verdict is not a QGP verdict');
  if (!EXECUTIONS.includes(String(receipt.execution)))
    problems.push('execution is not a QGP execution state');
  const subject = receipt.subject as Record<string, unknown> | undefined;
  if (
    subject === undefined ||
    typeof subject !== 'object' ||
    !DIGEST.test(String(subject.artifactDigest))
  ) {
    problems.push('subject.artifactDigest must be sha256:<64 hex>');
  }
  for (const key of [
    'evaluator',
    'policy',
    'environment',
    'coverage',
    'findings',
    'dependencies',
  ]) {
    const field = receipt[key];
    if (field === null || typeof field !== 'object') problems.push(`${key} is missing`);
  }
  if (!Array.isArray(receipt.domains)) problems.push('domains must be a list');
  return { ok: problems.length === 0, problems };
}

export interface QgpVerifyOptions {
  /** The bytes the receipt must describe. */
  html?: string;
  /** The policy digest the caller resolved now. */
  policyDigest?: string;
  /** Current time, for evidence expiry. */
  now?: Date;
  /** The findings of the report that carries the receipt, checked against its findings digest. */
  findings?: readonly unknown[];
}

/**
 * Contradictions inside one receipt: counts against lists, the verdict
 * against its findings and coverage, domains against the verdict.
 */
function inconsistencies(receipt: QgpReceipt): string[] {
  const problems: string[] = [];
  const findings = receipt.findings;
  const coverage = receipt.coverage;
  if (
    !Array.isArray(findings.blocking) ||
    !Number.isInteger(findings.blockingTotal) ||
    !Number.isInteger(findings.total) ||
    coverage === null ||
    typeof coverage.complete !== 'boolean' ||
    !Array.isArray(coverage.states?.untested)
  ) {
    return ['findings or coverage are malformed'];
  }
  if (findings.blocking.length > findings.blockingTotal) {
    problems.push('the receipt lists more blocking findings than its blockingTotal');
  }
  if (findings.blocking.length > QGP_BLOCKING_LISTED) {
    problems.push(`the receipt lists more than ${QGP_BLOCKING_LISTED} blocking findings`);
  }
  if ((findings.blockingTotal === 0) !== (findings.blocking.length === 0)) {
    problems.push('blockingTotal and the blocking list disagree');
  }
  if (findings.blockingTotal > findings.total) {
    problems.push('more findings block than the report has');
  }
  if ((receipt.verdict === 'skipped') !== (receipt.execution === 'skipped')) {
    problems.push('only a skipped run has a skipped verdict');
  } else if (receipt.verdict !== 'skipped') {
    if ((receipt.verdict === 'fail') !== findings.blockingTotal > 0) {
      problems.push('the verdict contradicts the blocking findings');
    }
    if (receipt.verdict === 'inconclusive' && coverage.complete) {
      problems.push('an inconclusive verdict must have incomplete coverage');
    }
  }
  if (coverage.complete && receipt.execution !== 'completed') {
    problems.push('coverage cannot be complete for a run that did not complete');
  }
  for (const domain of receipt.domains) {
    if (domain.verdict === 'fail' && receipt.verdict !== 'fail' && receipt.verdict !== 'skipped') {
      problems.push(`the ${domain.id} domain fails but the verdict is ${receipt.verdict}`);
    }
    if (receipt.verdict === 'pass' && domain.verdict !== 'pass') {
      problems.push(`a pass cannot have a ${domain.verdict} ${domain.id} domain`);
    }
  }
  return problems;
}

/** Validate, re-seal and bind a receipt to the caller's bytes, policy and clock. */
export async function verifyQgpReceipt(
  value: unknown,
  options: QgpVerifyOptions = {},
): Promise<QgpCheck> {
  const shape = validateQgpReceipt(value);
  if (!shape.ok) return shape;
  const receipt = value as QgpReceipt;
  const problems: string[] = [];
  if ((await qgpReceiptDigest(receipt)) !== receipt.digest) {
    problems.push('the digest does not match the receipt body; it was edited or forged');
  }
  if (
    options.html !== undefined &&
    (await sha256(options.html)) !== receipt.subject.artifactDigest
  ) {
    problems.push('the receipt describes other bytes; the artifact changed since it was audited');
  }
  if (options.policyDigest !== undefined && options.policyDigest !== receipt.policy.digest) {
    problems.push('the receipt was issued under another policy');
  }
  if (receipt.issuedAt !== null && receipt.ttlSeconds !== null) {
    const issued = Date.parse(receipt.issuedAt);
    const now = (options.now ?? new Date()).getTime();
    if (!Number.isFinite(issued) || issued > now + 60_000)
      problems.push('issuedAt is invalid or in the future');
    else if (now - issued > receipt.ttlSeconds * 1000)
      problems.push('the browser evidence has expired');
  }
  if (receipt.verdict === 'pass') {
    if (receipt.execution !== 'completed') problems.push('a pass must come from a completed run');
    if (receipt.findings.blocking.length > 0) problems.push('a pass cannot list blocking findings');
    if (!receipt.coverage.complete) problems.push('a pass cannot have incomplete coverage');
  }
  problems.push(...inconsistencies(receipt));
  if (options.findings !== undefined) {
    if (
      !Array.isArray(options.findings) ||
      (await qgpFindingsDigest(options.findings)) !== receipt.findings.digest ||
      options.findings.length !== receipt.findings.total
    ) {
      problems.push("the report's findings are not the ones the receipt binds");
    }
  }
  return { ok: problems.length === 0, problems };
}

export class QgpOverrideError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QgpOverrideError';
  }
}

/** Record an override of a failing receipt. Throws when it cannot apply. */
export function qgpOverride(
  receipt: QgpReceipt,
  fields: { actor: string; reason: string; scope?: string[]; expiresAt?: string },
): QgpOverrideRecord {
  if (fields.actor.trim() === '') throw new QgpOverrideError('an override needs an actor');
  if (fields.reason.trim().length < 3) throw new QgpOverrideError('an override needs a reason');
  if (receipt.verdict !== 'fail') {
    throw new QgpOverrideError(
      `only a failing verdict can be overridden; this one is ${receipt.verdict}, and what was not checked cannot be accepted`,
    );
  }
  if (fields.expiresAt !== undefined && !Number.isFinite(Date.parse(fields.expiresAt))) {
    throw new QgpOverrideError('expiresAt must be an ISO time');
  }
  return {
    actor: fields.actor.trim(),
    reason: fields.reason.trim(),
    scope:
      fields.scope === undefined || fields.scope.length === 0 ? ['*'] : [...fields.scope].sort(),
    ...(fields.expiresAt === undefined ? {} : { expiresAt: fields.expiresAt }),
    receiptDigest: receipt.digest,
  };
}

/** Does `override` still cover every blocking finding of `receipt` at `now`? */
export function overrideCovers(
  receipt: QgpReceipt,
  override: QgpOverrideRecord,
  now = new Date(),
): boolean {
  if (override.receiptDigest !== receipt.digest || receipt.verdict !== 'fail') return false;
  if (override.expiresAt !== undefined && Date.parse(override.expiresAt) <= now.getTime())
    return false;
  if (override.scope.includes('*')) return true;
  // The receipt lists a bounded number of blocking findings; an override by
  // rule must name every rule listed, and a truncated list needs `*`.
  if (receipt.findings.blocking.length < receipt.findings.blockingTotal) return false;
  return receipt.findings.blocking.every((finding) => override.scope.includes(finding.rule));
}

/** The decision a caller acts on. Enforcement blocks anything but a pass, unless an override covers it. */
export function qgpDecision(
  receipt: QgpReceipt,
  enforcement: QgpEnforcement,
  override?: QgpOverrideRecord,
  now = new Date(),
): QgpDecision {
  const covered = override !== undefined && overrideCovers(receipt, override, now);
  return {
    verdict: receipt.verdict,
    enforcement,
    blocking: enforcement === 'enforce' && receipt.verdict !== 'pass' && !covered,
    ...(covered ? { override } : {}),
  };
}
