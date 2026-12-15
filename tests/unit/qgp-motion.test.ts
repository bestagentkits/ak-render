import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import { sha256 } from '../../src/mcp/capability-manifest.js';
import {
  auditMotionHtml,
  auditMotionSpec,
  MOTION_RULE_IDS,
} from '../../src/motion/motion-audit.js';
import { auditMotionWithQgp, knownMotionRule } from '../../src/quality/qgp-motion.js';
import { QgpPolicyError } from '../../src/quality/qgp-policy.js';
import { verifyQgpReceipt } from '../../src/quality/qgp-verify.js';

const MOTION_PAGE = readFileSync(
  new URL('../../fixtures/pages/motion-recipes.yaml', import.meta.url),
  'utf8',
);

const NESTED = {
  version: 1,
  meta: { title: 'Motion' },
  blocks: [
    {
      type: 'section',
      id: 'outer',
      motion: 'fade-up',
      blocks: [{ type: 'card', id: 'inner', title: 'Card', text: 'x', motion: 'fade-up' }],
    },
  ],
};

describe('QGP adapter for audit-motion', () => {
  it('names every rule the motion audit emits, so a policy can address it', () => {
    const reports = [
      auditMotionSpec(MOTION_PAGE),
      auditMotionSpec(NESTED),
      auditMotionSpec({
        version: 1,
        meta: { title: 'x' },
        blocks: [{ type: 'card', title: 'c', motion: 'nope' }],
      }),
      auditMotionHtml(
        '<html><head><style>.x{transition:all 1s}</style></head><body></body></html>',
      ),
    ];
    for (const report of reports) {
      for (const finding of report.findings)
        expect(MOTION_RULE_IDS, finding.rule).toContain(finding.rule);
    }
    expect(knownMotionRule('qgp/untested')).toBe(true);
    expect(knownMotionRule('ui/wide-table')).toBe(false);
  });

  it('keeps the report unchanged and adds a receipt bound to the compiled bytes', async () => {
    const plain = auditMotionSpec(MOTION_PAGE, { source: '<spec>' });
    const report = await auditMotionWithQgp(
      { spec: MOTION_PAGE },
      { qgp: { invocation: 'observe' } },
    );
    const { qgp, ...rest } = report;
    expect(rest).toEqual(plain);
    expect(qgp?.receipt.subject.artifactDigest).toBe(await sha256(compile(MOTION_PAGE).html));
    expect(qgp?.receipt.evaluator.id).toBe('ak-render/audit-motion');
    expect((await verifyQgpReceipt(qgp?.receipt, { html: compile(MOTION_PAGE).html })).ok).toBe(
      true,
    );
    expect(await auditMotionWithQgp({ spec: MOTION_PAGE }, { qgp: { invocation: 'off' } })).toEqual(
      plain,
    );
  });

  it('decides by severity, never by the advisory score', async () => {
    const report = await auditMotionWithQgp(
      {
        spec: {
          version: 1,
          meta: { title: 'x' },
          blocks: [{ type: 'card', title: 'c', motion: 'nope' }],
        },
      },
      { qgp: { invocation: 'enforce' } },
    );
    expect(report.qgp?.receipt.subject.kind).toBe('page-spec');
    expect(report.qgp?.decision).toMatchObject({ verdict: 'fail', blocking: true });
    expect(report.qgp?.receipt.domains).toEqual([
      expect.objectContaining({ id: 'motion', verdict: 'fail' }),
    ]);
  });

  it('declares motion states untested, since it runs no browser', async () => {
    const report = await auditMotionWithQgp(
      { spec: MOTION_PAGE },
      { qgp: { invocation: { states: { enabled: true } } } },
    );
    const states = report.qgp?.receipt.coverage.states;
    expect(states?.untested).toContainEqual({
      state: 'motion:reveal-card@mid',
      reason: 'needs-browser',
    });
    expect(report.qgp?.receipt.verdict).toBe('inconclusive');
    const browserProfile = await auditMotionWithQgp(
      { spec: MOTION_PAGE },
      { qgp: { invocation: 'motion-state' } },
    );
    expect(browserProfile.qgp?.receipt.coverage.limitations[0]).toContain(
      'run audit-ui with this profile',
    );
  });

  it('refuses a policy naming a ui rule', async () => {
    await expect(
      auditMotionWithQgp(
        { spec: MOTION_PAGE },
        { qgp: { invocation: { rules: { 'ui/wide-table': 'off' } } } },
      ),
    ).rejects.toBeInstanceOf(QgpPolicyError);
  });
});
