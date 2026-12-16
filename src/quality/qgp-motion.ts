/**
 * The QGP adapter for `audit-motion`.
 *
 * The motion audit reads the spec (authoritative) or a compiled page (best
 * effort) and never runs a browser, so its receipt covers declared motion
 * only: it binds the compiled bytes when the spec compiles, and lists each
 * recipe's start, middle and end as untested unless the policy accepts that.
 * Temporal verification of those states is `audit-ui` with the
 * `motion-state` profile. The report's advisory `score` is never a verdict:
 * one error fails the motion domain whatever the score says.
 */

import { canonicalJson, sha256 } from '../mcp/capability-manifest.js';
import {
  auditMotionHtml,
  auditMotionSpec,
  MOTION_RULE_IDS,
  type MotionAuditReport,
} from '../motion/motion-audit.js';
import { compile } from '../render/render.js';
import type { ThemeCatalog } from '../theme/theme-catalog.js';
import { PACKAGE_NAME, VERSION } from '../version.js';
import { specDigest, type UiQgpOptions } from './qgp-audit.js';
import type { QgpEnvelope, QgpEvaluator, QgpSubject } from './qgp-contract.js';
import { qgpDependencies } from './qgp-dependencies.js';
import { checkQgpLayer, type QgpLayers, qgpPolicyDigest, resolveQgpPolicy } from './qgp-policy.js';
import { buildQgpReceipt, QGP_UNTESTED_RULE, qgpFindingsDigest } from './qgp-receipt.js';
import { declaredStates } from './qgp-states.js';
import { qgpDecision, qgpOverride } from './qgp-verify.js';

export function knownMotionRule(id: string): boolean {
  return MOTION_RULE_IDS.includes(id) || id === QGP_UNTESTED_RULE;
}

let rulesDigest: Promise<string> | undefined;

export interface MotionQgpOptions {
  source?: string;
  themeCatalog?: ThemeCatalog;
  qgp: Omit<UiQgpOptions, 'previous' | 'vision' | 'receiptKey'>;
}

/** Audit motion and, unless the policy is off, add a QGP receipt. */
export async function auditMotionWithQgp(
  input: { spec: unknown } | { html: string },
  options: MotionQgpOptions,
): Promise<MotionAuditReport> {
  const qgp = options.qgp;
  const layers: QgpLayers = {
    ...(qgp.host === undefined ? {} : { host: checkQgpLayer(qgp.host, 'host', knownMotionRule) }),
    ...(qgp.project === undefined
      ? {}
      : { project: checkQgpLayer(qgp.project, 'project', knownMotionRule) }),
    ...(qgp.invocation === undefined
      ? {}
      : { invocation: checkQgpLayer(qgp.invocation, 'invocation', knownMotionRule) }),
  };
  const policy = resolveQgpPolicy(
    layers,
    qgp.grant ?? {},
    qgp.projectFloor === true ? { projectFloor: true } : {},
  );
  const started = Date.now();
  const report =
    'html' in input
      ? auditMotionHtml(input.html)
      : auditMotionSpec(input.spec, {
          source: options.source ?? '<spec>',
          ...(options.themeCatalog === undefined ? {} : { themeCatalog: options.themeCatalog }),
        });
  if (policy.activation === 'off') return report;
  const preprocessingMs = Date.now() - started;

  let html: string | undefined;
  let compiled: ReturnType<typeof compile> | undefined;
  if ('html' in input) html = input.html;
  else {
    try {
      compiled = compile(input.spec as Parameters<typeof compile>[0], {
        source: options.source ?? '<spec>',
        ...(options.themeCatalog === undefined ? {} : { themeCatalog: options.themeCatalog }),
      });
      html = compiled.html;
    } catch {
      // An invalid spec is already a `spec/invalid` finding; the receipt binds the spec instead.
    }
  }
  const specHash = 'spec' in input ? await specDigest(input.spec) : null;
  const subject: QgpSubject = {
    kind: html === undefined ? 'page-spec' : 'html-page',
    artifactDigest: html === undefined ? (specHash ?? '') : await sha256(html),
    specDigest: specHash,
    input: 'html' in input ? 'html' : 'spec',
    compiler: { name: PACKAGE_NAME, version: VERSION },
    theme:
      compiled === undefined
        ? null
        : {
            id: compiled.theme.name,
            digest: await sha256(
              canonicalJson({
                light: compiled.theme.light,
                dark: compiled.theme.dark,
                recipes: compiled.theme.recipes,
              }),
            ),
          },
  };
  rulesDigest ??= sha256(canonicalJson(MOTION_RULE_IDS));
  const evaluator: QgpEvaluator = {
    id: 'ak-render/audit-motion',
    version: VERSION,
    rules: await rulesDigest,
    executionSite: qgp.site ?? 'local',
    network: 'none',
    maturity: 'stable',
  };
  const motionStates = declaredStates(compiled?.ir).filter((state) => state.kind === 'motion');
  const states = policy.states.enabled
    ? {
        planned: motionStates.length,
        checked: [],
        reused: [],
        untested: motionStates.map((state) => ({ state: state.id, reason: 'needs-browser' })),
      }
    : undefined;
  const missing =
    policy.preset === 'publication'
      ? [
          `the ${policy.profile} profile needs browser checks; audit-motion is static, so run audit-ui with this profile`,
        ]
      : [];
  if (policy.states.enabled && compiled === undefined) {
    // Không có IR (HTML từ nơi khác, hoặc spec không compile được): không liệt kê được state.
    missing.push(
      'state coverage needs a Page Spec that compiles: without its IR no motion state can be listed, and a page that runs no scripts proves none (scripts-disabled)',
    );
  }
  const limitations = [
    'static motion audit: reads the spec or the page text and runs no browser',
    'the advisory score is not a verdict',
    ...(report.reliability === 'best-effort'
      ? [
          'compiled HTML is checked best-effort; a clean report on a page this compiler did not produce proves little',
        ]
      : []),
  ];
  const receipt = await buildQgpReceipt({
    subject,
    evaluator,
    policy,
    policyDigest: await qgpPolicyDigest(policy),
    findings: report.findings,
    findingsDigest: await qgpFindingsDigest(report.findings),
    execution: 'completed',
    checks: [],
    ...(states === undefined ? {} : { states }),
    missing,
    limitations,
    environment: {
      clock: 'unpinned',
      timezone: 'UTC',
      locale: 'en-US',
      fonts: 'embedded',
      seed: policy.states.seed,
      scripts: 'none',
      animations: 'not-run',
    },
    dependencies: qgpDependencies(compiled?.ir, compiled?.theme, html ?? ''),
    domains: ['motion'],
    issuedAt: null,
    ttlSeconds: null,
  });
  const now = qgp.now ?? new Date();
  const override = qgp.override === undefined ? undefined : qgpOverride(receipt, qgp.override);
  const envelope: QgpEnvelope = {
    protocol: receipt.protocol,
    receipt,
    decision: qgpDecision(receipt, policy.enforcement, override, now),
    policy: { sources: policy.sources, notes: policy.notes },
    incremental: {
      basis: 'none',
      globalChanged: false,
      changedBlocks: [],
      reason: 'audit-motion always re-reads the spec; it is cheap',
    },
    costs: {
      preprocessingMs,
      browserMs: null,
      statesMs: null,
      visionMs: null,
      visionCost: null,
      repairMs: null,
    },
  };
  return { ...report, qgp: envelope };
}
