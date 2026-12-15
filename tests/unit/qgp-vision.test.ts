import { describe, expect, it, vi } from 'vitest';
import { auditUi } from '../../src/audit/ui-audit.js';
import { type UiFinding, uiFinding } from '../../src/audit/ui-audit-report.js';
import { resolveUiQgpPolicy } from '../../src/quality/qgp-audit.js';
import {
  QGP_VISION_CONTRACT,
  type QgpVisionHost,
  type QgpVisionManifest,
  runQgpVision,
  visionRegions,
} from '../../src/quality/qgp-vision.js';
import { fakeBrowser } from './support/qgp-fake-browser.js';

const MANIFEST: QgpVisionManifest = {
  contract: QGP_VISION_CONTRACT,
  id: 'jev-vision',
  version: '2026.12.1',
  inputKinds: ['image'],
  maxRegions: 4,
  supportsAbort: true,
  // Threshold from the evaluator's calibration run on its labelled fixtures.
  calibration: { threshold: 0.7, fixtureSet: 'ak-render-ui-defects@1' },
  paid: true,
};

const overflow: UiFinding = uiFinding('ui/horizontal-overflow', {
  message: 'wide',
  path: '$.blocks[0]',
  nodeId: 'hero',
  viewport: '375x812',
  scheme: 'light',
  mode: 'screen',
  evidence: 'scrollWidth=520',
});
const contrast: UiFinding = uiFinding('ui/text-contrast', {
  message: 'low',
  path: '$.blocks[1]',
  nodeId: 'note',
  evidence: 'ratio=2.1',
});
const structural: UiFinding = uiFinding('ui/wide-table', {
  message: 'cols',
  path: '$.blocks[2]',
  nodeId: 'table',
  evidence: 'columns=9',
});

const GRANTED = resolveUiQgpPolicy({
  invocation: { vision: { enabled: true }, strategy: 'adaptive' },
  grant: { vision: true },
});

function host(answer: QgpVisionHost['evaluate'], manifest = MANIFEST): QgpVisionHost {
  return { manifest, consent: { granted: true, tenant: 'tenant-a' }, evaluate: vi.fn(answer) };
}

describe('QGP vision: capability, consent and grant', () => {
  it('sends nothing unless the host granted vision with the adaptive strategy', async () => {
    const evaluate = vi.fn(async () => []);
    const asked = resolveUiQgpPolicy({
      project: { vision: { enabled: true }, strategy: 'adaptive' },
    });
    const outcome = await runQgpVision(
      { manifest: MANIFEST, consent: { granted: true, tenant: 't' }, evaluate },
      [overflow],
      asked,
    );
    expect(outcome?.status).toBe('skipped');
    expect(evaluate).not.toHaveBeenCalled();
    expect(
      await runQgpVision(undefined, [overflow], resolveUiQgpPolicy({ invocation: 'observe' })),
    ).toBeUndefined();
  });

  it('checks the declared contract, image input, version and calibration before use', async () => {
    for (const manifest of [
      { ...MANIFEST, contract: 'qgp-vision/0' },
      { ...MANIFEST, inputKinds: ['video'] },
      { ...MANIFEST, version: '' },
      { ...MANIFEST, calibration: { threshold: 0, fixtureSet: 'x' } },
      { ...MANIFEST, calibration: { threshold: 0.7, fixtureSet: '' } },
    ]) {
      const evaluator = host(async () => [], manifest);
      const outcome = await runQgpVision(evaluator, [overflow], GRANTED);
      expect(outcome?.status, JSON.stringify(manifest)).toBe('skipped');
      expect(evaluator.evaluate).not.toHaveBeenCalled();
    }
  });

  it('needs consent scoped to a tenant', async () => {
    const evaluate = vi.fn(async () => []);
    const outcome = await runQgpVision(
      { manifest: MANIFEST, consent: { granted: true, tenant: ' ' }, evaluate },
      [overflow],
      GRANTED,
    );
    expect(outcome?.reason).toContain('consent');
    expect(evaluate).not.toHaveBeenCalled();
  });
});

describe('QGP vision: regions and answers', () => {
  it('sends block regions for visual DOM findings only, never the whole page or its text', () => {
    const regions = visionRegions([overflow, contrast, structural, overflow], 4);
    expect(regions).toEqual([
      {
        id: 'r1',
        nodeId: 'hero',
        rule: 'ui/horizontal-overflow',
        check: { viewport: '375x812', scheme: 'light', mode: 'screen' },
        scope: 'block',
      },
      { id: 'r2', nodeId: 'note', rule: 'ui/text-contrast', check: {}, scope: 'block' },
    ]);
    expect(visionRegions([overflow, contrast], 1)).toHaveLength(1);
    expect(JSON.stringify(regions)).not.toContain('scrollWidth');
  });

  it('adds an advisory finding only above the calibrated threshold, and never removes a DOM finding', async () => {
    const outcome = await runQgpVision(
      host(async (regions) => [
        { id: regions[0]?.id ?? '', verdict: 'defect', confidence: 0.91 },
        { id: regions[1]?.id ?? '', verdict: 'defect', confidence: 0.4 },
        { id: 'r99', verdict: 'defect', confidence: 1 },
      ]),
      [overflow, contrast],
      GRANTED,
    );
    expect(outcome?.status).toBe('ran');
    expect(outcome?.findings).toHaveLength(1);
    expect(outcome?.findings[0]).toMatchObject({
      rule: 'vision/suspect',
      severity: 'warning',
      advisory: true,
      nodeId: 'hero',
    });
  });

  it('falls back to DOM evidence when the evaluator fails or times out', async () => {
    const failed = await runQgpVision(
      host(async () => Promise.reject(new Error('quota'))),
      [overflow],
      GRANTED,
    );
    expect(failed).toMatchObject({ status: 'failed', findings: [] });
    const slow: QgpVisionHost = {
      ...host(() => new Promise(() => undefined)),
      timeoutMs: 20,
    };
    const timedOut = await runQgpVision(slow, [overflow], GRANTED);
    expect(timedOut?.reason).toContain('no answer within 20ms');
    const signal = vi.mocked(slow.evaluate).mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(true);
  });

  it('cannot turn a failing page into a pass, and a "clean" answer leaves the DOM finding standing', async () => {
    const report = await auditUi(
      { version: 1, meta: { title: 'v' }, blocks: [{ type: 'text', id: 'intro', text: 'hello' }] },
      {
        preset: 'publication',
        launch: fakeBrowser({ scrollWidth: (width) => (width === 375 ? 500 : width) }),
        qgp: {
          invocation: { vision: { enabled: true }, strategy: 'adaptive' },
          grant: { vision: true },
          vision: host(async (regions) =>
            regions.map((region) => ({ id: region.id, verdict: 'clean', confidence: 0.99 })),
          ),
        },
      },
    );
    expect(report.qgp?.vision?.status).toBe('ran');
    expect(report.qgp?.receipt.verdict).toBe('fail');
    expect(report.findings.some((finding) => finding.rule === 'ui/horizontal-overflow')).toBe(true);
    expect(report.qgp?.receipt.domains.map((domain) => domain.id)).toContain('vision');
  });
});
