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
import {
  buildUiReport,
  countUiFindings,
  type UiAuditReport,
  type UiFinding,
} from '../audit/ui-audit-report.js';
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
import { planQgpIncremental, type QgpDependencies, qgpDependencies } from './qgp-dependencies.js';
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
import { qgpSeal, qgpSealValid } from './qgp-seal.js';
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
  /** MCP and other untrusted callers: the project layer is a floor the invocation may only tighten. */
  projectFloor?: boolean;
  /** Host-only secret (at least 32 characters) that seals receipts so later runs may reuse them. */
  receiptKey?: string;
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
  return resolveQgpPolicy(layers, qgp.grant ?? {}, {
    ...(qgp.projectFloor === true ? { projectFloor: true } : {}),
    severityOf: (id) => UI_RULES[id]?.severity,
  });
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The previous envelope, when it is one this build can read. Anything without
 * the minimal shape (an object report with a `qgp.receipt` object and a
 * `findings` array) is never reused: it gives a reason instead of throwing, so
 * a damaged file only means everything runs again.
 */
function previousOf(
  value: unknown,
): { report: UiAuditReport; receipt: QgpReceipt } | { malformed: string } | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return { malformed: 'not reused: the previous report is not an object' };
  const qgp = value.qgp;
  const receipt = isRecord(qgp) ? qgp.receipt : undefined;
  if (!isRecord(receipt)) {
    return { malformed: 'not reused: the previous report carries no QGP receipt object' };
  }
  if (!Array.isArray(value.findings)) {
    return { malformed: 'not reused: the previous report has no findings list' };
  }
  return { report: value as unknown as UiAuditReport, receipt: receipt as unknown as QgpReceipt };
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

  const sampling = policy.states.enabled && preset === 'publication' && prepared.input === 'spec';
  const sealing: SealContext = {
    subject,
    evaluator,
    policy,
    policyDigest,
    preset,
    rubric,
    site: qgp.site,
    sampling,
    dependencies,
  };

  // Incremental: dùng lại report trước chỉ khi nó được tin (xem trustPrevious).
  const read = previousOf(qgp.previous);
  const previous = read === undefined || 'malformed' in read ? undefined : read;
  let trust: { ok: true } | { ok: false; reason: string } | undefined;
  if (read !== undefined && 'malformed' in read) trust = { ok: false, reason: read.malformed };
  else if (previous !== undefined) {
    trust = await trustPrevious(previous, sealing, qgp.receiptKey, now);
  }
  const trusted = trust?.ok === true ? previous : undefined;
  const plan = planQgpIncremental(trusted?.receipt.dependencies, dependencies);
  if (trust !== undefined && !trust.ok) plan.reason = trust.reason;
  if (
    trusted !== undefined &&
    plan.basis === 'reused' &&
    policy.strategy !== 'direct' &&
    trusted.receipt.subject.artifactDigest === subject.artifactDigest
  ) {
    const { reusable: _reusable, ...incremental } = plan;
    const { seal: _seal, ...previousEnvelope } = trusted.report.qgp as QgpEnvelope;
    // Mọi trường mà cổng exit code đọc (counts, complete) được dựng lại từ dữ liệu
    // receipt đã ràng buộc (findings, execution), không chép từ report cũ.
    return {
      ...trusted.report,
      complete: trusted.receipt.execution === 'completed',
      counts: countUiFindings(trusted.report.findings),
      qgp: {
        ...previousEnvelope,
        decision: decide(trusted.receipt, policy, qgp, now),
        incremental,
        costs: {
          preprocessingMs,
          browserMs: 0,
          statesMs: 0,
          visionMs: null,
          visionCost: null,
          repairMs: null,
        },
        ...(await sealFor(qgp.receiptKey, trusted.receipt)),
      },
    };
  }

  const run = await runCore(prepared, {
    ...coreOptions,
    ...(sampling
      ? {
          states: {
            budget: policy.states,
            reusable: plan.reusable,
            previouslyChecked: new Set(trusted?.report.states?.checked ?? []),
          },
        }
      : {}),
  });
  const findings = [...run.findings];
  let states = run.base.states;
  if (sampling && states !== undefined && trusted !== undefined && states.reused.length > 0) {
    // Carry the findings of reused states forward; their blocks did not change.
    const reused = new Set(states.reused);
    findings.push(...trusted.report.findings.filter((finding) => reused.has(finding.state ?? '')));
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
  const receipt = await receiptFor(report, sealing, {
    visionRan: vision?.status === 'ran',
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
    ...(await sealFor(qgp.receiptKey, receipt)),
  };
  return { ...report, qgp: envelope };
}

function decide(receipt: QgpReceipt, policy: QgpPolicy, qgp: UiQgpOptions, now: Date) {
  const override = qgp.override === undefined ? undefined : qgpOverride(receipt, qgp.override);
  return qgpDecision(receipt, policy.enforcement, override, now);
}

/** What a receipt is sealed against, shared by a fresh run and a reuse check. */
interface SealContext {
  subject: QgpSubject;
  evaluator: QgpEvaluator;
  policy: QgpPolicy;
  policyDigest: string;
  preset: UiAuditPreset;
  rubric: UiAuditRubric | undefined;
  site: 'local' | 'remote' | undefined;
  sampling: boolean;
  dependencies: QgpDependencies;
}

/** Coverage the policy asks for and this run could not provide. */
function missingFor(report: UiAuditReport, context: SealContext): string[] {
  const { policy, preset, rubric } = context;
  const missing: string[] = [];
  if (policy.preset === 'publication' && preset === 'quick') {
    missing.push(
      `the ${policy.profile} profile needs the publication preset, and only quick ran${
        context.site === 'remote' ? ' (this server has no browser for it)' : ''
      }`,
    );
  }
  if (policy.rubric !== undefined && rubric === undefined) {
    missing.push(`the ${policy.profile} profile needs the ${policy.rubric} rubric`);
  }
  if (policy.states.enabled && report.states !== undefined && report.states.planned === 0) {
    // HTML không có IR nên không liệt kê được state; không được coi "0 state" là đã kiểm đủ.
    if (report.input === 'html') {
      missing.push(
        'state coverage needs a Page Spec: compiled HTML from elsewhere declares no states this audit can list, and its scripts do not run (scripts-disabled)',
      );
    }
  }
  return missing;
}

/** Map a report onto its receipt, under the context's policy. */
async function receiptFor(
  report: UiAuditReport,
  context: SealContext,
  extra: { visionRan: boolean; issuedAt: string | null; ttlSeconds: number | null },
): Promise<QgpReceipt> {
  const { policy, preset, rubric } = context;
  const execution = report.complete
    ? 'completed'
    : report.findings.some((finding) => finding.rule === 'audit/budget-exceeded')
      ? 'cancelled'
      : 'error';
  return buildQgpReceipt({
    subject: context.subject,
    evaluator: context.evaluator,
    policy,
    policyDigest: context.policyDigest,
    findings: report.findings,
    findingsDigest: await qgpFindingsDigest(report.findings),
    execution,
    checks: report.checks.map((check) => `${check.viewport}/${check.scheme}/${check.mode}`),
    ...(report.states === undefined ? {} : { states: report.states }),
    missing: missingFor(report, context),
    limitations: limitationsFor(preset, report.input, policy),
    environment: {
      clock: 'unpinned',
      timezone: 'UTC',
      locale: 'en-US',
      fonts: 'embedded',
      seed: policy.states.seed,
      scripts: report.scripts,
      animations: preset === 'quick' ? 'not-run' : context.sampling ? 'sampled' : 'settled',
    },
    dependencies: context.dependencies,
    domains: [
      'ui',
      ...(rubric === undefined ? [] : (['editorial'] as const)),
      ...(extra.visionRan ? (['vision'] as const) : []),
    ],
    issuedAt: extra.issuedAt,
    ttlSeconds: extra.ttlSeconds,
  });
}

/**
 * May the previous report be reused? Its receipt must verify (schema, digest,
 * internal consistency, findings digest, policy, expiry), and re-deriving the
 * receipt from its findings under the current policy must give the same
 * receipt, so a verdict is never taken on trust. That still only detects an
 * inconsistent or accidental edit: anyone can recompute an unkeyed digest. So
 * the seal must verify under the host key, and without a key nothing is reused
 * in any mode. The report's counts and completeness, which the seal does not
 * cover, must match the findings and execution the receipt binds.
 */
async function trustPrevious(
  previous: { report: UiAuditReport; receipt: QgpReceipt },
  context: SealContext,
  key: string | undefined,
  now: Date,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const refuse = (reason: string) => ({ ok: false as const, reason: `not reused: ${reason}` });
  if (canonicalJson(previous.receipt.evaluator) !== canonicalJson(context.evaluator)) {
    return refuse('the previous receipt came from another evaluator or preset');
  }
  const check = await verifyQgpReceipt(previous.receipt, {
    policyDigest: context.policyDigest,
    now,
    findings: previous.report.findings,
  });
  if (!check.ok) return refuse(check.problems.join('; '));
  // Không có khóa host thì không gì chứng minh ai viết report, nên không reuse ở mọi chế độ:
  // dưới observe exit code vẫn đi theo --fail-on, và report cũ sẽ quyết định nó.
  if (key === undefined) {
    return refuse('reuse needs a report sealed with a host key (receiptKey), and none was given');
  }
  if (!(await qgpSealValid(key, previous.receipt.digest, previous.report.qgp?.seal))) {
    return refuse('the previous receipt carries no valid seal from this host key');
  }
  // Seal chỉ phủ receipt; counts và complete của report phải khớp với những gì receipt ràng buộc.
  if (
    canonicalJson(previous.report.counts) !==
    canonicalJson(countUiFindings(previous.report.findings))
  ) {
    return refuse('its counts do not match its findings');
  }
  if (previous.report.complete !== (previous.receipt.execution === 'completed')) {
    return refuse('its completeness does not match the execution its receipt records');
  }
  const rebuilt = await receiptFor(
    previous.report,
    {
      ...context,
      subject: previous.receipt.subject,
      dependencies: previous.receipt.dependencies,
    },
    {
      visionRan: previous.receipt.domains.some((domain) => domain.id === 'vision'),
      issuedAt: previous.receipt.issuedAt,
      ttlSeconds: previous.receipt.ttlSeconds,
    },
  );
  if (rebuilt.digest !== previous.receipt.digest) {
    return refuse('its findings do not give the receipt it carries under this policy');
  }
  return { ok: true };
}

/** The envelope's seal under the host key, when there is one. */
async function sealFor(key: string | undefined, receipt: QgpReceipt): Promise<{ seal?: string }> {
  return key === undefined ? {} : { seal: await qgpSeal(key, receipt.digest) };
}
