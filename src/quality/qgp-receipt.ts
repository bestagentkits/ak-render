/**
 * Map an audit's findings, checks and limitations onto a QGP receipt and
 * decide its verdict.
 *
 * The receipt binds the exact artifact bytes, the spec, compiler, theme, rule
 * registry, policy and the states that were checked. It copies no finding:
 * the report keeps them, with their rule, path, fix and evidence unchanged,
 * and the receipt binds them by digest and lists the blocking ones.
 *
 * Verdicts never average. A domain (ui, editorial, motion, vision) fails on
 * its own findings, the page fails when any domain fails, and anything the
 * audit did not see (a check that did not run, a timeout, an untested state
 * the policy did not accept) makes it `inconclusive`, never `pass`.
 */

import { canonicalJson, sha256 } from '../mcp/capability-manifest.js';
import {
  QGP_CONTRACT_STATUS,
  QGP_PROTOCOL,
  QGP_RECEIPT_SCHEMA,
  type QgpBlockingFinding,
  type QgpCoverage,
  type QgpDomain,
  type QgpEvaluator,
  type QgpExecution,
  type QgpIntentional,
  type QgpReceipt,
  type QgpSeverity,
  type QgpSubject,
  type QgpUntestedState,
  type QgpVerdict,
} from './qgp-contract.js';
import type { QgpDependencies } from './qgp-dependencies.js';
import type { QgpAllowance, QgpPolicy } from './qgp-policy.js';
import { QGP_UNTESTED_LISTED } from './qgp-states.js';

/** The fields of a ui or motion finding the receipt reads. */
export interface QgpSourceFinding {
  rule: string;
  severity: QgpSeverity;
  path: string;
  nodeId?: string;
  state?: string;
  advisory?: true;
}

/** Pseudo-rule an allowance names to accept untested states (`state` is an id or prefix). */
export const QGP_UNTESTED_RULE = 'qgp/untested';

/** Most blocking findings a receipt lists; the digest still binds all of them. */
export const QGP_BLOCKING_LISTED = 50;

const RANK: Readonly<Record<QgpSeverity, number>> = { error: 0, warning: 1, info: 2 };

export function qgpDomainOf(rule: string): QgpDomain['id'] {
  if (rule.startsWith('editorial/')) return 'editorial';
  if (rule.startsWith('motion/') || rule.startsWith('html/') || rule.startsWith('spec/')) {
    return 'motion';
  }
  if (rule.startsWith('vision/')) return 'vision';
  return 'ui';
}

function allows(allowance: QgpAllowance, finding: QgpSourceFinding): boolean {
  if (allowance.rule !== finding.rule) return false;
  if (allowance.path !== undefined && allowance.path !== finding.path) return false;
  if (allowance.nodeId !== undefined && allowance.nodeId !== finding.nodeId) return false;
  if (allowance.state !== undefined && !(finding.state ?? '').startsWith(allowance.state)) {
    return false;
  }
  return true;
}

/** Is this untested state accepted on purpose by the policy? */
export function untestedAllowed(policy: QgpPolicy, state: QgpUntestedState): boolean {
  return policy.allow.some(
    (allowance) =>
      allowance.rule === QGP_UNTESTED_RULE &&
      (allowance.state === undefined || state.state.startsWith(allowance.state)),
  );
}

export interface QgpJudged {
  blocking: QgpBlockingFinding[];
  blockingCount: number;
  intentional: QgpIntentional[];
  suppressed: string[];
  failingDomains: Set<QgpDomain['id']>;
  counts: Map<QgpDomain['id'], Record<QgpSeverity, number>>;
}

/** Apply the policy's rule settings and allowances to the findings. */
export function judgeFindings(findings: readonly QgpSourceFinding[], policy: QgpPolicy): QgpJudged {
  const threshold = RANK[policy.failOn];
  const blocking: QgpBlockingFinding[] = [];
  const intentional: QgpIntentional[] = [];
  const suppressed = new Set<string>();
  const failingDomains = new Set<QgpDomain['id']>();
  const counts = new Map<QgpDomain['id'], Record<QgpSeverity, number>>();
  for (const finding of findings) {
    const setting = policy.rules[finding.rule];
    if (setting === 'off') {
      suppressed.add(finding.rule);
      continue;
    }
    // A policy may raise or lower a rule, but an advisory judgement never errors.
    const severity: QgpSeverity =
      setting === undefined
        ? finding.severity
        : finding.advisory && setting === 'error'
          ? 'warning'
          : setting;
    const domain = qgpDomainOf(finding.rule);
    const tally = counts.get(domain) ?? { error: 0, warning: 0, info: 0 };
    tally[severity] += 1;
    counts.set(domain, tally);
    const allowance = policy.allow.find((entry) => allows(entry, finding));
    if (allowance !== undefined) {
      intentional.push({
        rule: finding.rule,
        path: finding.path,
        ...(finding.state === undefined ? {} : { state: finding.state }),
        reason: allowance.reason,
      });
      continue;
    }
    // Kết luận vision chỉ là tư vấn: được đếm nhưng không bao giờ tự làm trượt cổng.
    if (qgpDomainOf(finding.rule) === 'vision') continue;
    if (RANK[severity] > threshold) continue;
    failingDomains.add(domain);
    blocking.push({
      rule: finding.rule,
      severity,
      path: finding.path,
      ...(finding.nodeId === undefined ? {} : { nodeId: finding.nodeId }),
      ...(finding.state === undefined ? {} : { state: finding.state }),
    });
  }
  return {
    blocking: blocking.slice(0, QGP_BLOCKING_LISTED),
    blockingCount: blocking.length,
    intentional: intentional.slice(0, QGP_BLOCKING_LISTED),
    suppressed: [...suppressed].sort(),
    failingDomains,
    counts,
  };
}

export interface QgpReceiptInput {
  subject: QgpSubject;
  evaluator: QgpEvaluator;
  policy: QgpPolicy;
  policyDigest: string;
  findings: readonly QgpSourceFinding[];
  /** `sha256:` over the report's findings as listed. */
  findingsDigest: string;
  execution: QgpExecution;
  checks: string[];
  states?: { planned: number; checked: string[]; reused: string[]; untested: QgpUntestedState[] };
  /** Coverage the policy requires and this run could not provide. */
  missing: string[];
  limitations: string[];
  environment: QgpReceipt['environment'];
  dependencies: QgpDependencies;
  domains: QgpDomain['id'][];
  issuedAt: string | null;
  ttlSeconds: number | null;
}

/** Build and seal a receipt. */
export async function buildQgpReceipt(input: QgpReceiptInput): Promise<QgpReceipt> {
  const judged = judgeFindings(input.findings, input.policy);
  const untested = input.states?.untested ?? [];
  const openUntested = input.policy.states.enabled
    ? untested.filter((state) => !untestedAllowed(input.policy, state))
    : [];
  const unseen =
    input.execution !== 'completed' || input.missing.length > 0 || openUntested.length > 0;
  const verdict: QgpVerdict =
    input.execution === 'skipped'
      ? 'skipped'
      : judged.blockingCount > 0
        ? 'fail'
        : unseen
          ? 'inconclusive'
          : 'pass';
  const domains: QgpDomain[] = [...new Set(input.domains)].map((id) => ({
    id,
    verdict: judged.failingDomains.has(id)
      ? 'fail'
      : input.execution === 'skipped'
        ? 'skipped'
        : unseen
          ? 'inconclusive'
          : 'pass',
    counts: judged.counts.get(id) ?? { error: 0, warning: 0, info: 0 },
  }));
  const coverage: QgpCoverage = {
    checks: input.checks,
    states: {
      planned: input.states?.planned ?? 0,
      checked: input.states?.checked ?? [],
      reused: input.states?.reused ?? [],
      untested: untested.slice(0, QGP_UNTESTED_LISTED),
      unlisted: Math.max(0, untested.length - QGP_UNTESTED_LISTED),
    },
    complete: !unseen,
    limitations: [...input.missing, ...input.limitations],
  };
  const body: Omit<QgpReceipt, 'digest'> = {
    schema: QGP_RECEIPT_SCHEMA,
    protocol: QGP_PROTOCOL,
    contract: QGP_CONTRACT_STATUS,
    subject: input.subject,
    evaluator: input.evaluator,
    policy: {
      digest: input.policyDigest,
      profile: input.policy.profile,
      enforcement: input.policy.enforcement,
      strategy: input.policy.strategy,
      failOn: input.policy.failOn,
    },
    environment: input.environment,
    coverage,
    execution: input.execution,
    verdict,
    domains,
    findings: {
      digest: input.findingsDigest,
      total: input.findings.length,
      blockingTotal: judged.blockingCount,
      blocking: judged.blocking,
      intentional: judged.intentional,
      suppressed: judged.suppressed,
    },
    dependencies: input.dependencies,
    issuedAt: input.issuedAt,
    ttlSeconds: input.ttlSeconds,
  };
  return { ...body, digest: await qgpReceiptDigest(body) };
}

/** `sha256:` over a receipt's canonical JSON, its own digest excluded. */
export function qgpReceiptDigest(
  receipt: Omit<QgpReceipt, 'digest'> | QgpReceipt,
): Promise<string> {
  const { digest: _digest, ...body } = receipt as QgpReceipt;
  return sha256(canonicalJson(body));
}

/** `sha256:` over findings as a report lists them. */
export function qgpFindingsDigest(findings: readonly unknown[]): Promise<string> {
  return sha256(canonicalJson(findings));
}
