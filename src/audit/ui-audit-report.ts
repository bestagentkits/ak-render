/**
 * audit-ui findings and the report that carries them.
 *
 * A report is deterministic for the same input, compiler version, preset and
 * browser build: findings are sorted, capped per rule, and carry no timing.
 */

import type { QgpEnvelope } from '../quality/qgp-contract.js';
import {
  UI_AUDIT_RUBRIC_VERSIONS,
  UI_SEVERITIES,
  type UiAuditPreset,
  type UiAuditRubric,
  type UiSeverity,
  uiRule,
} from './ui-audit-rules.js';

/** How the page was presented when a finding was measured. */
export type UiAuditMode = 'screen' | 'print' | 'no-js' | 'reduced-motion';

export type UiColorScheme = 'light' | 'dark';

export interface UiFinding {
  /** Stable id from `UI_RULES`. */
  rule: string;
  severity: UiSeverity;
  message: string;
  /** JSON path of the block in the spec, or `$` / `html` when no block applies. */
  path: string;
  /** The block's `data-ak-id`. */
  nodeId?: string;
  blockType?: string;
  /** `375x812`, `768x1024`, `1440x900`; absent for structural findings. */
  viewport?: string;
  scheme?: UiColorScheme;
  mode?: UiAuditMode;
  /** The sampled state (QGP state coverage only): `tab:<id>#1`, `motion:<id>@mid`. */
  state?: string;
  /** What was measured, so the finding can be reproduced (selector and numbers). */
  evidence: string;
  /** A screenshot written for this check, relative to the evidence directory. */
  evidenceRef?: string;
  fix: string;
  /** Set on rubric design findings: a judgement, not a defect, and never an error. */
  advisory?: true;
}

export interface UiAuditCheck {
  viewport: string;
  scheme: UiColorScheme;
  mode: UiAuditMode;
  /** The screenshot of this check, when an evidence directory was given. */
  evidenceRef?: string;
}

/** What state sampling covered. Untested states carry their reason; none is dropped. */
export interface UiStateCoverage {
  planned: number;
  checked: string[];
  reused: string[];
  untested: { state: string; reason: string }[];
}

export interface UiAuditReport {
  preset: UiAuditPreset;
  /** The rubric this report applied, and the version of its rule set; absent when none was asked for. */
  rubric?: { id: UiAuditRubric; version: number };
  /** `spec` when the audit compiled the spec itself; `html` for a compiled page. */
  input: 'spec' | 'html';
  /** False when the budget ran out or the browser could not start. */
  complete: boolean;
  /**
   * `compiled-runtime`: only the runtime this audit compiled ran. `disabled`:
   * the page was HTML from elsewhere, so it ran with JavaScript off. `none`: no
   * browser ran (quick preset).
   */
  scripts: 'compiled-runtime' | 'disabled' | 'none';
  /** Every browser check that ran, in matrix order. */
  checks: UiAuditCheck[];
  budget: { timeoutMs: number; network: 'blocked' };
  /** Requests the page attempted; the audit blocks every one. */
  blockedRequests: number;
  /** States sampled for QGP coverage; present only when state sampling was asked for. */
  states?: UiStateCoverage;
  counts: Record<UiSeverity, number>;
  findings: UiFinding[];
  /** The QGP receipt and decision; present only when QGP was asked for and is on. */
  qgp?: QgpEnvelope;
}

/**
 * A report lists at most this many findings per rule, plus one that counts the
 * rest, so a pathological page cannot make the report grow without bound.
 * Counts still cover every finding.
 */
export const UI_FINDINGS_PER_RULE = 20;

const RANK: Readonly<Record<UiSeverity, number>> = { error: 0, warning: 1, info: 2 };
const VIEWPORT_ORDER = ['375x812', '768x1024', '1440x900'];
const MODE_ORDER: readonly UiAuditMode[] = ['screen', 'no-js', 'reduced-motion', 'print'];

/** A finding for `rule`, with the registry's severity and fix unless given. */
export function uiFinding(
  rule: string,
  fields: Omit<UiFinding, 'rule' | 'severity' | 'fix'> & { severity?: UiSeverity; fix?: string },
): UiFinding {
  const definition = uiRule(rule);
  const { severity, fix, ...rest } = fields;
  const asked = severity ?? definition.severity;
  return {
    rule,
    // A design judgement never fails the default error gate, whatever the caller asks.
    severity: definition.kind === 'advisory' && asked === 'error' ? 'warning' : asked,
    ...rest,
    fix: fix ?? definition.fix,
    ...(definition.kind === 'advisory' ? { advisory: true as const } : {}),
  };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function order<T>(list: readonly T[], value: T | undefined): number {
  const index = value === undefined ? -1 : list.indexOf(value);
  return index === -1 ? list.length : index;
}

function sortFindings(findings: UiFinding[]): UiFinding[] {
  return findings.sort(
    (a, b) =>
      RANK[a.severity] - RANK[b.severity] ||
      compare(a.rule, b.rule) ||
      compare(a.path, b.path) ||
      order(VIEWPORT_ORDER, a.viewport) - order(VIEWPORT_ORDER, b.viewport) ||
      compare(a.scheme ?? '', b.scheme ?? '') ||
      order(MODE_ORDER, a.mode) - order(MODE_ORDER, b.mode) ||
      compare(a.state ?? '', b.state ?? '') ||
      compare(a.evidence, b.evidence),
  );
}

/** Drop exact repeats: the same rule on the same block in the same check. */
function dedupe(findings: readonly UiFinding[]): UiFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = [
      finding.rule,
      finding.path,
      finding.nodeId ?? '',
      finding.viewport ?? '',
      finding.scheme ?? '',
      finding.mode ?? '',
      finding.state ?? '',
      finding.evidence,
    ].join('\u0000');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function capPerRule(findings: readonly UiFinding[]): UiFinding[] {
  const kept: UiFinding[] = [];
  const dropped = new Map<string, UiFinding[]>();
  const listed = new Map<string, number>();
  for (const finding of findings) {
    const count = listed.get(finding.rule) ?? 0;
    if (count < UI_FINDINGS_PER_RULE) {
      kept.push(finding);
      listed.set(finding.rule, count + 1);
    } else {
      const rest = dropped.get(finding.rule);
      if (rest === undefined) dropped.set(finding.rule, [finding]);
      else rest.push(finding);
    }
  }
  for (const [rule, rest] of dropped) {
    const first = rest[0];
    if (first === undefined) continue;
    kept.push({
      rule,
      severity: first.severity,
      message: `${rest.length} more ${rule} finding(s) not listed`,
      path: '$',
      evidence: `${rest.length} unlisted`,
      fix: first.fix,
      ...(first.advisory === undefined ? {} : { advisory: first.advisory }),
    });
  }
  return kept;
}

/** The report field naming `rubric` and its rule-set version. */
export function rubricField(rubric: UiAuditRubric | undefined): Pick<UiAuditReport, 'rubric'> {
  return rubric === undefined
    ? {}
    : { rubric: { id: rubric, version: UI_AUDIT_RUBRIC_VERSIONS[rubric] } };
}

const UNLISTED = /^(\d+) unlisted$/u;

/**
 * Severity counts as `buildUiReport` would give them, from a report's listed
 * findings: the entry that stands for a rule's unlisted findings counts for as
 * many as it names. Lets a reused report's counts come from the findings its
 * receipt binds instead of being copied.
 */
export function countUiFindings(findings: readonly UiFinding[]): Record<UiSeverity, number> {
  const counts: Record<UiSeverity, number> = { error: 0, warning: 0, info: 0 };
  for (const finding of findings) {
    const rest = finding.path === '$' ? UNLISTED.exec(finding.evidence) : null;
    const summary =
      rest !== null && finding.message === `${rest[1]} more ${finding.rule} finding(s) not listed`;
    counts[finding.severity] += summary ? Number(rest[1]) : 1;
  }
  return counts;
}

export function buildUiReport(
  base: Omit<UiAuditReport, 'counts' | 'findings'>,
  findings: readonly UiFinding[],
): UiAuditReport {
  const unique = sortFindings(dedupe(findings));
  const counts: Record<UiSeverity, number> = { error: 0, warning: 0, info: 0 };
  for (const finding of unique) counts[finding.severity] += 1;
  return { ...base, counts, findings: sortFindings(capPerRule(unique)) };
}

/**
 * True when the report should fail a gate at `failOn` or above. An incomplete
 * report always fails unless the gate is `none`: a check that did not run is
 * not a pass.
 */
export function uiAuditFails(report: UiAuditReport, failOn: UiSeverity | 'none'): boolean {
  if (failOn === 'none') return false;
  if (!report.complete) return true;
  const threshold = UI_SEVERITIES.indexOf(failOn);
  return UI_SEVERITIES.some((severity, index) => index <= threshold && report.counts[severity] > 0);
}
