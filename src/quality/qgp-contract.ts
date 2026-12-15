/**
 * QGP (Quality Gate Protocol) contract types for the audit adapter.
 *
 * QGP is the shared quality contract proposed for the AgentKit ecosystem: a
 * subject, a policy, an evaluator, findings, a verdict and a receipt that binds
 * them. No published schema exists yet, so this module is a versioned local
 * draft of the objects the protocol names (SubjectRef, EvaluatorManifest,
 * CheckPlan coverage, Finding, QualityReceipt, Policy, OverrideRecord). A
 * receipt says which draft it follows in `schema`, and `contract: 'draft'`
 * until a shared schema replaces it; `docs/qgp.md` owns the migration.
 *
 * Web-standard APIs only: the Worker imports this module.
 */

import type { UiAuditMode, UiColorScheme } from '../audit/ui-audit-report.js';

/** The QGP protocol revision the adapter speaks. */
export const QGP_PROTOCOL = 'qgp/1';

/** The receipt schema this build writes; `validateQgpReceipt` refuses any other. */
export const QGP_RECEIPT_SCHEMA = 'ak-render.qgp-receipt/1';

/** `draft` until a shared, published QGP schema exists. */
export const QGP_CONTRACT_STATUS = 'draft';

export type QgpActivation = 'off' | 'on';
/** `observe` reports a verdict; `enforce` makes a failing verdict blocking. */
export type QgpEnforcement = 'observe' | 'enforce';
/**
 * `deterministic`: DOM, geometry and compiler checks only. `direct`: the same
 * checks, run every time without reuse. `adaptive`: may reuse evidence and
 * escalate suspect regions to a vision evaluator the host granted.
 */
export type QgpStrategy = 'deterministic' | 'direct' | 'adaptive';
export type QgpProfile = 'quick' | 'publication' | 'editorial' | 'motion-state' | 'custom';
export type QgpSeverity = 'error' | 'warning' | 'info';

/** Did the evaluation run to its end? Independent of what it found. */
export type QgpExecution = 'completed' | 'error' | 'cancelled' | 'skipped';
/**
 * What it found. `inconclusive`: it did not see enough to pass (a check did not
 * run, a required state went untested). Never `pass` unless execution completed.
 */
export type QgpVerdict = 'pass' | 'fail' | 'inconclusive' | 'skipped';

export const QGP_PROFILES: readonly QgpProfile[] = [
  'quick',
  'publication',
  'editorial',
  'motion-state',
  'custom',
];

/** A state a finding was measured in, or one the plan names: `tab:<id>#1`, `motion:<id>@mid`. */
export type QgpStateKind = 'tab' | 'disclosure' | 'dialog' | 'motion' | 'live';

export interface QgpLocator {
  path: string;
  nodeId?: string;
  viewport?: string;
  scheme?: UiColorScheme;
  mode?: UiAuditMode;
  state?: string;
  evidenceRef?: string;
}

/** What was audited: the exact bytes and the inputs that produced them. */
export interface QgpSubject {
  /** `page-spec` only when a spec could not compile: then `artifactDigest` is the spec's digest. */
  kind: 'html-page' | 'page-spec';
  /** `sha256:<hex>` of the compiled page's UTF-8 bytes. */
  artifactDigest: string;
  /** `sha256:<hex>` of the canonical spec JSON; null for HTML input. */
  specDigest: string | null;
  input: 'spec' | 'html';
  compiler: { name: string; version: string };
  /** The resolved theme: its name and the digest of its tokens; null for HTML input. */
  theme: { id: string; digest: string } | null;
}

/** The evaluator that produced the evidence (QGP EvaluatorManifest, the fields a receipt binds). */
export interface QgpEvaluator {
  id: 'ak-render/audit-ui' | 'ak-render/audit-motion';
  version: string;
  /** Digest of the rule registry: ids, severities and fixes. */
  rules: string;
  preset?: 'quick' | 'publication';
  rubric?: { id: string; version: number };
  executionSite: 'local' | 'remote';
  network: 'blocked' | 'none';
  maturity: 'stable' | 'experimental';
}

export interface QgpUntestedState {
  state: string;
  reason: string;
}

export interface QgpCoverage {
  /** The browser checks that ran, `<viewport>/<scheme>/<mode>`. */
  checks: string[];
  states: {
    planned: number;
    checked: string[];
    reused: string[];
    untested: QgpUntestedState[];
    /** Untested states beyond the listed ones. */
    unlisted: number;
  };
  complete: boolean;
  /** What this evidence cannot prove, in plain words. */
  limitations: string[];
}

export interface QgpDomain {
  id: 'ui' | 'editorial' | 'motion' | 'vision';
  verdict: QgpVerdict;
  counts: Record<QgpSeverity, number>;
}

export interface QgpBlockingFinding {
  rule: string;
  severity: QgpSeverity;
  path: string;
  nodeId?: string;
  state?: string;
}

/** A finding the policy accepted as intentional, with the policy's reason. */
export interface QgpIntentional {
  rule: string;
  path: string;
  state?: string;
  reason: string;
}

export interface QgpReceipt {
  schema: typeof QGP_RECEIPT_SCHEMA;
  protocol: typeof QGP_PROTOCOL;
  contract: typeof QGP_CONTRACT_STATUS;
  subject: QgpSubject;
  evaluator: QgpEvaluator;
  policy: {
    digest: string;
    profile: QgpProfile;
    enforcement: QgpEnforcement;
    strategy: QgpStrategy;
    failOn: QgpSeverity;
  };
  environment: {
    /** The browser clock is not pinned: compiled pages do not read it, and motion is sampled by seeking. */
    clock: 'unpinned';
    timezone: 'UTC';
    locale: 'en-US';
    fonts: 'embedded';
    seed: number;
    scripts: 'compiled-runtime' | 'disabled' | 'none';
    /** `sampled`: animations paused and seeked to fixed times; `not-run`: no browser ran. */
    animations: 'sampled' | 'settled' | 'not-run';
  };
  coverage: QgpCoverage;
  execution: QgpExecution;
  verdict: QgpVerdict;
  domains: QgpDomain[];
  findings: {
    /** `sha256:` over the report's findings, so the receipt binds them without copying them. */
    digest: string;
    total: number;
    /** Every blocking finding, listed or not. */
    blockingTotal: number;
    blocking: QgpBlockingFinding[];
    intentional: QgpIntentional[];
    /** Rules the policy turned off; their findings stay in the report. */
    suppressed: string[];
  };
  /** Per-block dependency digests for incremental re-audit. */
  dependencies: { global: string; blocks: Record<string, string> };
  /** ISO time the browser evidence was taken; null for evidence that never expires (no browser). */
  issuedAt: string | null;
  /** How long browser evidence stays valid; null when it does not expire. */
  ttlSeconds: number | null;
  /** `sha256:` over everything above, canonical JSON. */
  digest: string;
}

/** An explicit, audited decision to accept a failing verdict. Never edits a finding. */
export interface QgpOverrideRecord {
  actor: string;
  reason: string;
  /** Rule ids it covers, or `*` for every blocking finding. */
  scope: string[];
  /** ISO time it lapses; absent for no expiry. */
  expiresAt?: string;
  receiptDigest: string;
}

/** What the caller does with the receipt. */
export interface QgpDecision {
  verdict: QgpVerdict;
  enforcement: QgpEnforcement;
  /** True when enforcement is `enforce` and the verdict is not `pass` (and no valid override covers it). */
  blocking: boolean;
  override?: QgpOverrideRecord;
}

/** Costs of this run; `null` means unknown, never zero. Not part of the receipt digest. */
export interface QgpCosts {
  preprocessingMs: number | null;
  browserMs: number | null;
  statesMs: number | null;
  visionMs: number | null;
  /** Provider-reported spend of a vision evaluator, in its currency units. */
  visionCost: number | null;
  repairMs: number | null;
}

export interface QgpIncremental {
  /** `reused`: the previous report still holds; `partial`: some states reused; `full`: everything re-ran. */
  basis: 'none' | 'reused' | 'partial' | 'full';
  globalChanged: boolean;
  changedBlocks: string[];
  reason: string;
}

/** The envelope `audit-ui` and `audit-motion` add as `qgp` when QGP is on. */
export interface QgpEnvelope {
  protocol: typeof QGP_PROTOCOL;
  receipt: QgpReceipt;
  decision: QgpDecision;
  policy: { sources: Record<string, string>; notes: string[] };
  incremental: QgpIncremental;
  costs: QgpCosts;
  vision?: { status: 'ran' | 'skipped' | 'failed'; reason: string; evaluator?: string };
  /**
   * `hmac-sha256:<hex>` over the receipt digest under a key only the host
   * holds. Present only when the host configured one; it is what lets a later
   * run trust this report enough to reuse it under `enforce`.
   */
  seal?: string;
}
