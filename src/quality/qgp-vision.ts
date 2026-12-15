/**
 * Optional vision evaluation through a shared capability contract.
 *
 * The audit never calls a model itself. A host that has a vision evaluator
 * (Jev or any other) passes it in with its manifest and the consent it holds;
 * the audit checks the manifest's declared capabilities and version, chooses
 * regions, and maps the answers back. DOM and geometry stay the primary
 * evidence: a vision answer only adds an advisory `vision/suspect` finding on
 * a block a DOM rule already flagged, never removes or downgrades a finding,
 * and never turns a failing verdict into a pass.
 *
 * Regions are blocks, never the whole page: each names a node id, the rule
 * and the check (viewport, scheme, mode) whose screenshot holds it, and the
 * host crops to that block. No page text or HTML is sent. Nothing here runs
 * unless the host grants vision, the policy asks for it with the `adaptive`
 * strategy, and the host's consent covers a tenant: a project or a tool call
 * cannot turn on uploads or a paid model.
 */

import type { UiFinding } from '../audit/ui-audit-report.js';
import { uiFinding } from '../audit/ui-audit-report.js';
import type { QgpPolicy } from './qgp-policy.js';

export const QGP_VISION_CONTRACT = 'qgp-vision/1';

/** What a vision evaluator declares. The audit checks it; it never infers a capability from a name. */
export interface QgpVisionManifest {
  contract: string;
  id: string;
  version: string;
  /** Must include `image`; an image capability is never assumed to cover video. */
  inputKinds: string[];
  maxRegions: number;
  supportsAbort: boolean;
  /** Below `threshold` confidence an answer counts as unsure; set from the evaluator's calibration fixtures. */
  calibration: { threshold: number; fixtureSet: string };
  paid: boolean;
}

export interface QgpVisionRegion {
  id: string;
  nodeId: string;
  rule: string;
  check: { viewport?: string; scheme?: string; mode?: string };
  evidenceRef?: string;
  /** Always `block`: crop to `[data-ak-id="<nodeId>"]`. */
  scope: 'block';
}

export interface QgpVisionAnswer {
  id: string;
  verdict: 'defect' | 'clean' | 'unsure';
  confidence: number;
  note?: string;
}

export interface QgpVisionHost {
  manifest: QgpVisionManifest;
  /** The consent the host obtained, and the tenant it is scoped to. */
  consent: { granted: boolean; tenant: string };
  evaluate(regions: QgpVisionRegion[], signal: AbortSignal): Promise<QgpVisionAnswer[]>;
  timeoutMs?: number;
}

export interface QgpVisionOutcome {
  status: 'ran' | 'skipped' | 'failed';
  reason: string;
  evaluator?: string;
  findings: UiFinding[];
  ms: number | null;
}

/** Rules whose finding is about something a picture can show. */
const VISUAL_RULES = new Set([
  'ui/horizontal-overflow',
  'ui/clipped-chart-label',
  'ui/text-contrast',
  'ui/broken-image',
  'ui/state-overflow',
  'ui/state-hidden',
  'ui/state-clipped',
]);

/** Why this manifest cannot be used, or undefined when it can. */
export function visionManifestProblem(manifest: QgpVisionManifest): string | undefined {
  if (manifest.contract !== QGP_VISION_CONTRACT) {
    return `unsupported vision contract ${JSON.stringify(manifest.contract)}; this build speaks ${QGP_VISION_CONTRACT}`;
  }
  if (manifest.id.trim() === '' || manifest.version.trim() === '')
    return 'the manifest needs an id and a version';
  if (!manifest.inputKinds.includes('image')) return 'the evaluator does not declare image input';
  if (!Number.isInteger(manifest.maxRegions) || manifest.maxRegions < 1)
    return 'maxRegions must be a positive integer';
  // Hết thời gian phải dừng được request; evaluator không hủy được thì có thể chạy tiếp và tính phí.
  if (manifest.supportsAbort !== true) {
    return 'the evaluator does not declare supportsAbort: true, so a timeout could not stop a running (possibly paid) request';
  }
  const threshold = manifest.calibration?.threshold;
  if (!(typeof threshold === 'number' && threshold > 0 && threshold <= 1)) {
    return 'the manifest has no calibration threshold in (0, 1]';
  }
  if ((manifest.calibration.fixtureSet ?? '').trim() === '')
    return 'the manifest names no calibration fixtures';
  return undefined;
}

/** Block regions for the visual DOM findings, at most `max`, in report order. */
export function visionRegions(findings: readonly UiFinding[], max: number): QgpVisionRegion[] {
  const seen = new Set<string>();
  const regions: QgpVisionRegion[] = [];
  for (const finding of findings) {
    if (!VISUAL_RULES.has(finding.rule) || finding.nodeId === undefined) continue;
    const key = `${finding.nodeId}|${finding.rule}`;
    if (seen.has(key)) continue;
    seen.add(key);
    regions.push({
      id: `r${regions.length + 1}`,
      nodeId: finding.nodeId,
      rule: finding.rule,
      check: {
        ...(finding.viewport === undefined ? {} : { viewport: finding.viewport }),
        ...(finding.scheme === undefined ? {} : { scheme: finding.scheme }),
        ...(finding.mode === undefined ? {} : { mode: finding.mode }),
      },
      ...(finding.evidenceRef === undefined ? {} : { evidenceRef: finding.evidenceRef }),
      scope: 'block',
    });
    if (regions.length >= max) break;
  }
  return regions;
}

const skipped = (reason: string): QgpVisionOutcome => ({
  status: 'skipped',
  reason,
  findings: [],
  ms: null,
});

/** Run the host's vision evaluator on suspect blocks, when policy, grant and consent all allow it. */
export async function runQgpVision(
  host: QgpVisionHost | undefined,
  findings: readonly UiFinding[],
  policy: QgpPolicy,
): Promise<QgpVisionOutcome | undefined> {
  if (!policy.vision.requested) return undefined;
  if (!policy.vision.granted)
    return skipped('the host has not granted vision, or the strategy is not adaptive');
  if (host === undefined)
    return skipped('no vision evaluator is available; DOM evidence stands alone');
  const problem = visionManifestProblem(host.manifest);
  if (problem !== undefined) return skipped(problem);
  if (!host.consent.granted || host.consent.tenant.trim() === '') {
    return skipped('no consent scoped to a tenant; nothing was sent');
  }
  const regions = visionRegions(findings, host.manifest.maxRegions);
  const evaluator = `${host.manifest.id}@${host.manifest.version}`;
  if (regions.length === 0) return { ...skipped('no suspect block to look at'), evaluator };
  const controller = new AbortController();
  const started = Date.now();
  const timeoutMs = host.timeoutMs ?? 30_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answers = await Promise.race([
      host.evaluate(regions, controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`no answer within ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
    const byId = new Map(regions.map((region) => [region.id, region]));
    const threshold = host.manifest.calibration.threshold;
    const out: UiFinding[] = [];
    for (const answer of answers) {
      const region = byId.get(answer.id);
      if (region === undefined || answer.verdict !== 'defect') continue;
      if (!(answer.confidence >= threshold && answer.confidence <= 1)) continue;
      const source = findings.find(
        (finding) => finding.nodeId === region.nodeId && finding.rule === region.rule,
      );
      out.push(
        uiFinding('vision/suspect', {
          message: `${evaluator} sees a visible defect where ${region.rule} was found`,
          path: source?.path ?? '$',
          nodeId: region.nodeId,
          ...region.check,
          ...(source?.blockType === undefined ? {} : { blockType: source.blockType }),
          evidence: `evaluator=${evaluator} confidence=${answer.confidence.toFixed(2)} threshold=${threshold} region=${region.rule}`,
        } as Parameters<typeof uiFinding>[1]),
      );
    }
    return {
      status: 'ran',
      reason: `${regions.length} block region(s) evaluated`,
      evaluator,
      findings: out,
      ms: Date.now() - started,
    };
  } catch (error) {
    return {
      status: 'failed',
      reason: `the vision evaluator failed (${error instanceof Error ? error.message : String(error)}); DOM evidence stands alone`,
      evaluator,
      findings: [],
      ms: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}
