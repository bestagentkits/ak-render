/**
 * audit-ui: visual quality audit of the compiled artifact.
 *
 * Two bounded presets:
 *
 * - **quick** reads the resolved theme and the compiled markup. No browser, no
 *   script, synchronous; cheap enough to run after every render.
 * - **publication** adds real-browser checks across 375, 768 and 1440 px in
 *   light and dark, print, no-JS and reduced motion, under a time budget and
 *   with every network request blocked.
 *
 * Given a Page Spec the audit compiles it itself, so findings carry spec paths
 * and the compiled runtime is the only script that runs. Given compiled HTML,
 * findings carry markup locations and the page runs with JavaScript off.
 * `validate` never launches a browser; `verifyDocument` and the motion audit
 * stay the fast compiler checks.
 */

import { auditUiWithQgp, type UiQgpOptions } from '../quality/qgp-audit.js';
import {
  type BrowserLauncher,
  DEFAULT_UI_AUDIT_TIMEOUT_MS,
  MAX_UI_AUDIT_TIMEOUT_MS,
  runBrowserAudit,
} from './ui-audit-browser.js';
import {
  auditUiQuick,
  type PreparedUiInput,
  preparedQuickFindings,
  prepareUiInput,
  runQuickUiAudit,
  type UiQuickOptions,
} from './ui-audit-quick.js';
import {
  buildUiReport,
  rubricField,
  type UiAuditReport,
  type UiFinding,
} from './ui-audit-report.js';
import type { UiAuditPreset } from './ui-audit-rules.js';
import type { StateSamplingInput } from './ui-audit-states.js';

export { auditUiQuick, isHtmlInput, type UiQuickOptions } from './ui-audit-quick.js';

export interface UiAuditOptions extends UiQuickOptions {
  preset?: UiAuditPreset;
  /** Directory the page's relative assets resolve against (publication only). */
  baseDir?: string;
  /** Write one screenshot per browser check into this directory (publication only). */
  evidenceDir?: string;
  /** Budget for the browser checks, in milliseconds. */
  timeoutMs?: number;
  /** A Chromium binary to launch instead of the one Playwright manages (publication only). */
  executablePath?: string;
  /** Override the browser launcher; tests and hosts with their own browser use it. */
  launch?: BrowserLauncher;
  /**
   * QGP policy layers, grants and host hooks. Absent: no receipt, and the
   * report is unchanged. `preset` and `rubric` above win over a profile's.
   */
  qgp?: UiQgpOptions;
}

/**
 * Browsers one process runs at once. An MCP server answers calls
 * concurrently, so without a bound N publication calls would start N browsers;
 * the rest wait their turn, and the wait is not charged to their budget.
 */
export const MAX_CONCURRENT_UI_AUDITS = 2;

let running = 0;
const waiting: (() => void)[] = [];

async function withBrowserSlot<T>(task: () => Promise<T>): Promise<T> {
  if (running < MAX_CONCURRENT_UI_AUDITS) running += 1;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await task();
  } finally {
    // Hand the slot straight to the next caller so none can jump the queue.
    const next = waiting.shift();
    if (next === undefined) running -= 1;
    else next();
  }
}

/** Clamp a caller's budget into the supported range. */
export function uiAuditTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) return DEFAULT_UI_AUDIT_TIMEOUT_MS;
  return Math.min(MAX_UI_AUDIT_TIMEOUT_MS, Math.max(1_000, Math.round(timeoutMs)));
}

/** What one audit run produced before its report is built: QGP adds findings in between. */
export interface UiAuditRun {
  base: Omit<UiAuditReport, 'counts' | 'findings'>;
  findings: UiFinding[];
  browserMs: number | null;
  statesMs: number | null;
}

export interface UiAuditRunOptions extends UiAuditOptions {
  /** Sample interaction, motion and live states (publication with a compiled spec). */
  states?: StateSamplingInput;
}

/** Run the preset on prepared input. The report is built by the caller. */
export async function runUiAudit(
  prepared: PreparedUiInput,
  options: UiAuditRunOptions,
): Promise<UiAuditRun> {
  const preset = options.preset ?? 'quick';
  if (preset === 'quick') return runQuickUiAudit(prepared, options);
  const quick = preparedQuickFindings(prepared, options.rubric);
  const timeoutMs = uiAuditTimeout(options.timeoutMs);
  const started = Date.now();
  const browser = await withBrowserSlot(() =>
    runBrowserAudit({
      html: prepared.html,
      ...(prepared.compiled === undefined ? {} : { ir: prepared.compiled.ir }),
      scripts: prepared.input === 'spec',
      ...(options.baseDir === undefined ? {} : { baseDir: options.baseDir }),
      ...(options.evidenceDir === undefined ? {} : { evidenceDir: options.evidenceDir }),
      timeoutMs,
      ...(options.launch === undefined ? {} : { launch: options.launch }),
      ...(options.executablePath === undefined ? {} : { executablePath: options.executablePath }),
      ...(options.rubric === undefined ? {} : { rubric: options.rubric }),
      ...(options.states === undefined ? {} : { states: options.states }),
    }),
  );
  return {
    base: {
      preset: 'publication',
      ...rubricField(options.rubric),
      input: prepared.input,
      complete: browser.complete,
      scripts: prepared.input === 'spec' ? 'compiled-runtime' : 'disabled',
      checks: browser.checks,
      budget: { timeoutMs, network: 'blocked' },
      blockedRequests: browser.blockedRequests,
      ...(browser.states === undefined ? {} : { states: browser.states }),
    },
    findings: [...quick, ...browser.findings],
    browserMs: Date.now() - started - (browser.statesMs ?? 0),
    statesMs: browser.statesMs ?? null,
  };
}

/**
 * Audit a Page Spec or a compiled page. The publication preset includes every
 * quick finding. Throws a `RenderError` for an invalid spec. With `qgp`, the
 * report also carries a QGP receipt and decision (`docs/qgp.md`); without it,
 * the report is exactly what it was before QGP existed.
 */
export async function auditUi(
  input: unknown,
  options: UiAuditOptions = {},
): Promise<UiAuditReport> {
  if (options.qgp !== undefined) return auditUiWithQgp(input, options, runUiAudit);
  if ((options.preset ?? 'quick') === 'quick') return auditUiQuick(input, options);
  const run = await runUiAudit(prepareUiInput(input, options), options);
  return buildUiReport(run.base, run.findings);
}
