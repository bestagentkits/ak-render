/**
 * The QGP adapter for `audit-ui`: resolve the policy, run the existing audit
 * (quick or publication, plus bounded state sampling when the policy asks),
 * optionally ask a granted vision evaluator about suspect blocks, then seal a
 * receipt and decide.
 *
 * It adds no checker: every finding comes from the audit's own rules
 * (`ui-audit-rules.ts`), and the report keeps them unchanged. With activation
 * `off` it returns the plain report, and turning QGP off never disables the
 * compiler's validation, sanitizer or CSP, which run in `compile` regardless.
 */

import type { BrowserLauncher } from '../audit/ui-audit-browser.js';
import { prepareUiInput, type UiQuickOptions } from '../audit/ui-audit-quick.js';
import { buildUiReport, type UiAuditReport, type UiFinding } from '../audit/ui-audit-report.js';
import {
  UI_AUDIT_RUBRIC_VERSIONS,
  UI_RULES,
  type UiAuditPreset,
  type UiAuditRubric,
} from '../audit/ui-audit-rules.js';
import type { StateSamplingInput } from '../audit/ui-audit-states.js';
import { canonicalJson, sha256 } from '../mcp/capability-manifest.js';
import { PACKAGE_NAME, VERSION } from '../version.js';
import type { QgpEnvelope, QgpEvaluator, QgpReceipt, QgpSubject } from './qgp-contract.js';
import { planQgpIncremental, qgpDependencies } from './qgp-dependencies.js';
import {
  checkQgpLayer,
  type QgpHostGrant,
  type QgpLayers,
  type QgpPolicy,
  type QgpPolicyInput,
  qgpPolicyDigest,
  resolveQgpPolicy,
} from './qgp-policy.js';
import { buildQgpReceipt, QGP_UNTESTED_RULE, qgpFindingsDigest } from './qgp-receipt.js';
import { declaredStates } from './qgp-states.js';
import { qgpDecision, qgpOverride, verifyQgpReceipt } from './qgp-verify.js';
import { type QgpVisionHost, runQgpVision } from './qgp-vision.js';

/** How long publication browser evidence stays valid for reuse. */
export const QGP_BROWSER_EVIDENCE_TTL_SECONDS = 24 * 60 * 60;

export interface UiQgpOptions {
  /** This call's layer: a shorthand (`observe`, `enforce`, a profile) or a policy object. Untrusted. */
  invocation?: unknown;
  /** The project's committed policy. Untrusted: it cannot grant vision or override a host lock. */
  project?: unknown;
  /** The trusted caller's layer; may lock fields. */
  host?: QgpPolicyInput;
  /** Host-only grants. */
  grant?: QgpHostGrant;
  site?: 'local' | 'remote';
  /** A previous report with its `qgp` envelope, for incremental reuse. */
  previous?: unknown;
  now?: Date;
  vision?: QgpVisionHost;
  /** Accept a failing verdict, recorded with who and why. */
  override?: { actor: string; reason: string; scope?: string[]; expiresAt?: string };
}

interface CoreOptions extends UiQuickOptions {
  preset?: UiAuditPreset;
  baseDir?: string;
  evidenceDir?: string;
  timeoutMs?: number;
  executablePath?: string;
  launch?: BrowserLauncher;
  qgp?: UiQgpOptions;
}

type RunCore = (
  prepared: ReturnType<typeof prepareUiInput>,
  options: CoreOptions & { states?: StateSamplingInput },
) => Promise<{
  base: Omit<UiAuditReport, 'counts' | 'findings'>;
  findings: UiFinding[];
  browserMs: number | null;
  statesMs: number | null;
}>;

/** Is `id` a rule a ui policy may name? */
export function knownUiRule(id: string): boolean {
  return Object.hasOwn(UI_RULES, id) || id === QGP_UNTESTED_RULE;
}

/** Resolve the ui policy layers. Throws `QgpPolicyError` for a bad or locked field. */
export function resolveUiQgpPolicy(qgp: UiQgpOptions, known = knownUiRule): QgpPolicy {
  const layers: QgpLayers = {
    ...(qgp.host === undefined ? {} : { host: checkQgpLayer(qgp.host, 'host', known) }),
    ...(qgp.project === undefined ? {} : { project: checkQgpLayer(qgp.project, 'project', known) }),
    ...(qgp.invocation === undefined
      ? {}
      : { invocation: checkQgpLayer(qgp.invocation, 'invocation', known) }),
  };
  return resolveQgpPolicy(layers, qgp.grant ?? {});
}

let rulesDigest: Promise<string> | undefined;

/** Digest of the ui rule registry, so a receipt names the exact rules it applied. */
export function uiRulesDigest(): Promise<string> {
  rulesDigest ??= sha256(canonicalJson(UI_RULES));
  return rulesDigest;
}

export function specDigest(input: unknown): Promise<string> {
  return sha256(typeof input === 'string' ? input : canonicalJson(input));
}

/** The previous envelope, when it is one this build can read. */
function previousOf(value: unknown): { report: UiAuditReport; receipt: QgpReceipt } | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const report = value as UiAuditReport;
  const receipt = report.qgp?.receipt;
  return receipt === undefined ? undefined : { report, receipt };
}

function limitationsFor(
  preset: UiAuditPreset,
  input: 'spec' | 'html',
  policy: QgpPolicy,
): string[] {
  const out: string[] = [];
  if (preset === 'quick') {
    out.push(
      'static checks only: no browser ran, so rendering, interaction and motion are not proven; best-effort, not an accessibility certification',
    );
  } else {
    out.push(
      'browser checks sample fixed viewports and states; not an accessibility certification',
    );
  }
  if (input === 'html') out.push('compiled HTML from elsewhere ran with JavaScript off');
  if (policy.states.enabled && preset === 'publication') {
    out.push('motion is checked at frozen start, middle and end instants, not frame by frame');
  }
  return out;
}

export async function auditUiWithQgp(
  input: unknown,
  options: CoreOptions & { rubric?: UiAuditRubric },
  runCore: RunCore,
): Promise<UiAuditReport> {
  const qgp = options.qgp ?? {};
  const policy = resolveUiQgpPolicy(qgp);
  const { qgp: _qgp, ...plain } = options;
  const preset = options.preset ?? policy.preset;
  const rubric = options.rubric ?? policy.rubric;
  const coreOptions = { ...plain, preset, ...(rubric === undefined ? {} : { rubric }) };

  const prepareStarted = Date.now();
  const prepared = prepareUiInput(input, coreOptions);
  if (policy.activation === 'off') {
    // Off is the plain audit: no profile picks a preset or a rubric.
    const run = await runCore(prepared, { ...plain, preset: options.preset ?? 'quick' });
    return buildUiReport(run.base, run.findings);
  }
  const preprocessingMs = Date.now() - prepareStarted;
  const ir = prepared.compiled?.ir;
  const theme = prepared.compiled?.theme;
  const dependencies = qgpDependencies(ir, theme, prepared.html);
  const policyDigest = await qgpPolicyDigest(policy);
  const subject: QgpSubject = {
    kind: 'html-page',
    artifactDigest: await sha256(prepared.html),
    specDigest: prepared.input === 'spec' ? await specDigest(input) : null,
    input: prepared.input,
    compiler: { name: PACKAGE_NAME, version: VERSION },
    theme:
      theme === undefined
        ? null
        : {
            id: theme.name,
            digest: await sha256(
              canonicalJson({ light: theme.light, dark: theme.dark, recipes: theme.recipes }),
            ),
          },
  };
  const evaluator: QgpEvaluator = {
    id: 'ak-render/audit-ui',
    version: VERSION,
    rules: await uiRulesDigest(),
    preset,
    ...(rubric === undefined
      ? {}
      : { rubric: { id: rubric, version: UI_AUDIT_RUBRIC_VERSIONS[rubric] } }),
    executionSite: qgp.site ?? 'local',
    network: 'blocked',
    maturity: 'stable',
  };
  const now = qgp.now ?? new Date();

  // Incremental: trust a previous receipt only when it verifies against these
  // bytes, this policy and this evaluator.
  const previous = previousOf(qgp.previous);
  const sameEvaluator =
    previous !== undefined &&
    canonicalJson(previous.receipt.evaluator) === canonicalJson(evaluator);
  const verified =
    previous !== undefined &&
    sameEvaluator &&
    (await verifyQgpReceipt(previous.receipt, { policyDigest, now })).ok;
  const plan = planQgpIncremental(
    verified ? previous?.receipt.dependencies : undefined,
    dependencies,
  );
  if (
    verified &&
    previous !== undefined &&
    plan.basis === 'reused' &&
    policy.strategy !== 'direct' &&
    previous.receipt.subject.artifactDigest === subject.artifactDigest
  ) {
    const { reusable: _reusable, ...incremental } = plan;
    return {
      ...previous.report,
      qgp: {
        ...(previous.report.qgp as QgpEnvelope),
        decision: decide(previous.receipt, policy, qgp, now),
        incremental,
        costs: {
          preprocessingMs,
          browserMs: 0,
          statesMs: 0,
          visionMs: null,
          visionCost: null,
          repairMs: null,
        },
      },
    };
  }

  const sampling = policy.states.enabled && preset === 'publication' && prepared.input === 'spec';
  const run = await runCore(prepared, {
    ...coreOptions,
    ...(sampling
      ? {
          states: {
            budget: policy.states,
            reusable: plan.reusable,
            previouslyChecked: new Set(previous?.report.states?.checked ?? []),
          },
        }
      : {}),
  });
  const findings = [...run.findings];
  let states = run.base.states;
  if (sampling && states !== undefined && previous !== undefined && states.reused.length > 0) {
    // Carry the findings of reused states forward; their blocks did not change.
    const reused = new Set(states.reused);
    findings.push(...previous.report.findings.filter((finding) => reused.has(finding.state ?? '')));
  }
  if (policy.states.enabled && states === undefined) {
    const declared = declaredStates(ir);
    states = {
      planned: declared.length,
      checked: [],
      reused: [],
      untested: declared.map((state) => ({
        state: state.id,
        reason: preset === 'quick' ? 'needs-browser' : 'scripts-disabled',
      })),
    };
  }

  const vision = await runQgpVision(qgp.vision, findings, policy);
  if (vision !== undefined) findings.push(...vision.findings);
  const report = buildUiReport(
    { ...run.base, ...(states === undefined ? {} : { states }) },
    findings,
  );

  const missing: string[] = [];
  if (policy.preset === 'publication' && preset === 'quick') {
    missing.push(
      `the ${policy.profile} profile needs the publication preset, and only quick ran${
        qgp.site === 'remote' ? ' (this server has no browser for it)' : ''
      }`,
    );
  }
  if (policy.rubric !== undefined && rubric === undefined) {
    missing.push(`the ${policy.profile} profile needs the ${policy.rubric} rubric`);
  }
  const execution = report.complete
    ? 'completed'
    : report.findings.some((finding) => finding.rule === 'audit/budget-exceeded')
      ? 'cancelled'
      : 'error';
  const receipt = await buildQgpReceipt({
    subject,
    evaluator,
    policy,
    policyDigest,
    findings: report.findings,
    findingsDigest: await qgpFindingsDigest(report.findings),
    execution,
    checks: report.checks.map((check) => `${check.viewport}/${check.scheme}/${check.mode}`),
    ...(states === undefined ? {} : { states }),
    missing,
    limitations: limitationsFor(preset, prepared.input, policy),
    environment: {
      clock: 'unpinned',
      timezone: 'UTC',
      locale: 'en-US',
      fonts: 'embedded',
      seed: policy.states.seed,
      scripts: report.scripts,
      animations: preset === 'quick' ? 'not-run' : sampling ? 'sampled' : 'settled',
    },
    dependencies,
    domains: [
      'ui',
      ...(rubric === undefined ? [] : (['editorial'] as const)),
      ...(vision?.status === 'ran' ? (['vision'] as const) : []),
    ],
    issuedAt: preset === 'publication' ? now.toISOString() : null,
    ttlSeconds: preset === 'publication' ? QGP_BROWSER_EVIDENCE_TTL_SECONDS : null,
  });
  const { reusable: _reusable, ...incremental } = plan;
  const envelope: QgpEnvelope = {
    protocol: receipt.protocol,
    receipt,
    decision: decide(receipt, policy, qgp, now),
    policy: { sources: policy.sources, notes: policy.notes },
    incremental:
      incremental.basis === 'reused'
        ? {
            ...incremental,
            basis: 'full',
            reason: 'dependencies match, but the previous evidence could not be reused',
          }
        : incremental,
    costs: {
      preprocessingMs,
      browserMs: run.browserMs,
      statesMs: run.statesMs,
      visionMs: vision?.ms ?? null,
      visionCost: null,
      repairMs: null,
    },
    ...(vision === undefined
      ? {}
      : {
          vision: {
            status: vision.status,
            reason: vision.reason,
            ...(vision.evaluator === undefined ? {} : { evaluator: vision.evaluator }),
          },
        }),
  };
  return { ...report, qgp: envelope };
}

function decide(receipt: QgpReceipt, policy: QgpPolicy, qgp: UiQgpOptions, now: Date) {
  const override = qgp.override === undefined ? undefined : qgpOverride(receipt, qgp.override);
  return qgpDecision(receipt, policy.enforcement, override, now);
}
