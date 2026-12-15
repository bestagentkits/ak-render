import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { auditUi, auditUiQuick } from '../../src/audit/ui-audit.js';
import type { UiAuditReport } from '../../src/audit/ui-audit-report.js';
import { compile } from '../../src/index.js';
import { canonicalJson, sha256 } from '../../src/mcp/capability-manifest.js';
import { publish } from '../../src/publish/publish.js';
import { createFileStore } from '../../src/publish/publish-file-store.js';
import type { QgpEnvelope, QgpReceipt } from '../../src/quality/qgp-contract.js';
import { planQgpIncremental } from '../../src/quality/qgp-dependencies.js';
import { qgpReceiptDigest } from '../../src/quality/qgp-receipt.js';
import { QgpOverrideError, verifyQgpReceipt } from '../../src/quality/qgp-verify.js';
import { type FakeScenario, fakeBrowser } from './support/qgp-fake-browser.js';

const fixture = (path: string) =>
  readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8');
const MOTION_PAGE = fixture('pages/motion-recipes.yaml');
const NETWORK_3D = fixture('3d/network-3d-basic.yaml');
const page = (blocks: Record<string, unknown>[]) => ({
  version: 1,
  meta: { title: 'QGP' },
  blocks,
});
const WIDE_TABLE = page([
  {
    type: 'table',
    id: 'wide',
    title: 'Wide',
    columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
    rows: [['1', '2', '3', '4', '5', '6', '7', '8']],
  },
]);
const CLEAN = page([{ type: 'text', id: 'intro', text: 'hello' }]);

const qgpOf = (report: UiAuditReport): QgpEnvelope => {
  if (report.qgp === undefined) throw new Error('no qgp envelope');
  return report.qgp;
};

const workspace = mkdtempSync(join(tmpdir(), 'qgp-audit-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

/** A publication audit on the scripted browser. */
// Khóa host tổng hợp cho test (không phải bí mật thật): chỉ report có seal mới được reuse.
const RECEIPT_KEY = 'test-only-qgp-audit-key-0123456789abcdef';

function publication(spec: unknown, scenario: FakeScenario, qgp: Record<string, unknown> = {}) {
  return auditUi(spec, {
    preset: 'publication',
    timeoutMs: 30_000,
    launch: fakeBrowser(scenario),
    qgp: {
      invocation: 'observe',
      now: new Date('2026-12-15T00:00:00Z'),
      receiptKey: RECEIPT_KEY,
      ...qgp,
    },
  });
}

describe('QGP adapter: backward compatibility', () => {
  it('leaves the report byte-identical without qgp and with qgp off', async () => {
    const plain = await auditUi(WIDE_TABLE);
    expect(plain).not.toHaveProperty('qgp');
    expect(plain).toEqual(auditUiQuick(WIDE_TABLE));
    expect(await auditUi(WIDE_TABLE, { qgp: { invocation: 'off' } })).toEqual(plain);
    expect(await auditUi(WIDE_TABLE, { qgp: {} })).toEqual(plain);
  });

  it('keeps every finding with its rule, path, fix and evidence', async () => {
    const plain = await auditUi(WIDE_TABLE);
    const withQgp = await auditUi(WIDE_TABLE, { qgp: { invocation: 'observe' } });
    const { qgp: _qgp, ...rest } = withQgp;
    expect(rest).toEqual(plain);
    expect(qgpOf(withQgp).receipt.findings.digest).toBe(
      await sha256(canonicalJson(plain.findings)),
    );
  });
});

describe('QGP adapter: receipts', () => {
  it('binds the exact compiled bytes, spec, compiler, theme and rules, deterministically', async () => {
    const first = qgpOf(await auditUi(WIDE_TABLE, { qgp: { invocation: 'observe' } })).receipt;
    const second = qgpOf(await auditUi(WIDE_TABLE, { qgp: { invocation: 'observe' } })).receipt;
    expect(second).toEqual(first);
    expect(first.subject.artifactDigest).toBe(await sha256(compile(WIDE_TABLE).html));
    expect(first.subject.specDigest).toBe(await sha256(canonicalJson(WIDE_TABLE)));
    expect(first.subject.compiler.name).toBe('@bestagentkits/render');
    expect(first.subject.theme?.id).toBeTruthy();
    expect(first.evaluator).toMatchObject({
      id: 'ak-render/audit-ui',
      preset: 'quick',
      network: 'blocked',
    });
    expect(first.issuedAt).toBeNull();
    expect(first.digest).toBe(await qgpReceiptDigest(first));
    expect(await verifyQgpReceipt(first, { html: compile(WIDE_TABLE).html })).toEqual({
      ok: true,
      problems: [],
    });
  });

  it('refuses forged, stale, foreign-policy, unknown-version and expired receipts', async () => {
    const report = await auditUi(WIDE_TABLE, { qgp: { invocation: 'observe' } });
    const receipt = qgpOf(report).receipt;
    const forged = { ...receipt, verdict: 'fail' } as QgpReceipt;
    expect((await verifyQgpReceipt(forged)).problems.join(' ')).toContain('edited or forged');
    expect(
      (await verifyQgpReceipt(receipt, { html: compile(CLEAN).html })).problems.join(' '),
    ).toContain('artifact changed');
    expect((await verifyQgpReceipt(receipt, { policyDigest: 'sha256:0' })).ok).toBe(false);
    const future = { ...receipt, schema: 'ak-render.qgp-receipt/2' };
    expect((await verifyQgpReceipt(future)).problems.join(' ')).toContain('unknown receipt schema');
    const browser = qgpOf(await publication(CLEAN, {})).receipt;
    expect(browser.issuedAt).toBe('2026-12-15T00:00:00.000Z');
    expect((await verifyQgpReceipt(browser, { now: new Date('2026-12-15T12:00:00Z') })).ok).toBe(
      true,
    );
    expect(
      (await verifyQgpReceipt(browser, { now: new Date('2026-12-17T00:00:00Z') })).problems,
    ).toContain('the browser evidence has expired');
  });

  it('reports costs it does not know as null, never zero', async () => {
    const quick = qgpOf(await auditUi(CLEAN, { qgp: { invocation: 'observe' } })).costs;
    expect(quick).toMatchObject({
      browserMs: null,
      statesMs: null,
      visionMs: null,
      visionCost: null,
      repairMs: null,
    });
    expect(typeof quick.preprocessingMs).toBe('number');
  });
});

describe('QGP adapter: verdicts', () => {
  it('fails a responsive overflow, at the viewport it happened', async () => {
    const report = await publication(CLEAN, {
      scrollWidth: (width) => (width === 375 ? 520 : width),
    });
    const { receipt } = qgpOf(report);
    expect(receipt.verdict).toBe('fail');
    expect(receipt.findings.blocking).toContainEqual(
      expect.objectContaining({ rule: 'ui/horizontal-overflow' }),
    );
    expect(
      report.findings.find((finding) => finding.rule === 'ui/horizontal-overflow')?.viewport,
    ).toBe('375x812');
  });

  it('fails motion that ignores reduced motion and warns on content hidden without JavaScript', async () => {
    const report = await publication(
      CLEAN,
      {
        reducedMotion: [
          { selector: 'div.spin', nodeId: 'intro', transition: 'none', animation: 'spin 1s' },
        ],
        visible: { js: ['intro'], noJs: [] },
      },
      { invocation: { failOn: 'warning' } },
    );
    const rules = qgpOf(report).receipt.findings.blocking.map((finding) => finding.rule);
    expect(rules).toEqual(expect.arrayContaining(['ui/reduced-motion', 'ui/no-js-hidden']));
  });

  it('fails a missing asset found in the browser, bound to the bytes it audited', async () => {
    const spec = page([{ type: 'image', id: 'pic', src: 'missing.png', alt: 'Missing' }]);
    const report = await auditUi(spec, {
      preset: 'publication',
      baseDir: workspace,
      launch: fakeBrowser({
        brokenImages: [{ selector: 'img', nodeId: 'pic', source: 'missing.png' }],
      }),
      qgp: { invocation: 'observe' },
    });
    const { receipt } = qgpOf(report);
    expect(receipt.findings.blocking).toContainEqual(
      expect.objectContaining({ rule: 'ui/broken-image', nodeId: 'pic' }),
    );
    expect(receipt.subject.artifactDigest).toBe(await sha256(compile(spec).html));
  });

  it('rechecks the whole page when a font or theme token changes', async () => {
    const before = qgpOf(await auditUi(CLEAN, { qgp: { invocation: 'observe' } })).receipt;
    const fonts = {
      ...CLEAN,
      theme: { preset: 'editorial', tokens: { 'font-body': 'Georgia, serif' } },
    };
    const after = qgpOf(await auditUi(fonts, { qgp: { invocation: 'observe' } })).receipt;
    expect(planQgpIncremental(before.dependencies, after.dependencies)).toMatchObject({
      basis: 'full',
      globalChanged: true,
    });
    expect(after.environment.fonts).toBe('embedded');
  });

  it('never turns a stopped run into a pass, even with the stop rule turned off', async () => {
    const report = await publication(
      CLEAN,
      { crashAt: 3 },
      { invocation: { rules: { 'audit/aborted': 'off' } } },
    );
    const { receipt } = qgpOf(report);
    expect(receipt.execution).toBe('error');
    expect(receipt.verdict).toBe('inconclusive');
    expect(receipt.findings.suppressed).toContain('audit/aborted');
  });

  it('keeps the editorial rubric as its own domain: no average hides a defect', async () => {
    const report = await auditUi(fixture('editorial-rubric/bad-flat-grid.yaml'), {
      qgp: { invocation: { profile: 'custom', failOn: 'warning' } },
      rubric: 'editorial',
    });
    const { receipt } = qgpOf(report);
    const domains = Object.fromEntries(
      receipt.domains.map((domain) => [domain.id, domain.verdict]),
    );
    expect(domains.ui).toBe('pass');
    expect(domains.editorial).toBe('fail');
    expect(receipt.verdict).toBe('fail');
  });

  it('marks a profile that needs a browser inconclusive where only quick ran', async () => {
    const report = await auditUi(CLEAN, {
      preset: 'quick',
      qgp: { invocation: 'publication', site: 'remote' },
    });
    const { receipt } = qgpOf(report);
    expect(receipt.verdict).toBe('inconclusive');
    expect(receipt.coverage.limitations[0]).toContain(
      'needs the publication preset, and only quick ran',
    );
    expect(receipt.coverage.limitations[0]).toContain('this server has no browser');
  });

  it('declares live and motion states untested without a browser, and accepts them only by policy', async () => {
    const declared = qgpOf(
      await auditUi(NETWORK_3D, {
        preset: 'quick',
        qgp: { invocation: { states: { enabled: true } } },
      }),
    );
    expect(declared.receipt.coverage.states.untested).toContainEqual({
      state: 'live:mesh@settled',
      reason: 'needs-browser',
    });
    expect(declared.receipt.verdict).toBe('inconclusive');
    const accepted = qgpOf(
      await auditUi(NETWORK_3D, {
        preset: 'quick',
        qgp: {
          invocation: {
            states: { enabled: true },
            allow: [
              {
                rule: 'qgp/untested',
                state: 'live:',
                reason: 'the 3D scene is checked by its own export test',
              },
            ],
          },
        },
      }),
    );
    expect(accepted.receipt.verdict).toBe('pass');
  });

  it('records an override with its actor and reason; it never accepts what was not checked', async () => {
    const failing = await auditUi(WIDE_TABLE, {
      qgp: {
        invocation: { enforcement: 'enforce', failOn: 'warning' },
        override: { actor: 'release-manager', reason: 'wide table is the point of this appendix' },
      },
    });
    const { decision, receipt } = qgpOf(failing);
    expect(receipt.verdict).toBe('fail');
    expect(receipt.findings.blocking[0]?.rule).toBe('ui/wide-table');
    expect(decision).toMatchObject({
      verdict: 'fail',
      blocking: false,
      override: { actor: 'release-manager' },
    });
    await expect(
      auditUi(CLEAN, {
        preset: 'quick',
        qgp: {
          invocation: { profile: 'publication', enforcement: 'enforce' },
          override: { actor: 'x', reason: 'ship it' },
        },
      }),
    ).rejects.toBeInstanceOf(QgpOverrideError);
  });

  it('blocks only under enforce', async () => {
    const observe = qgpOf(
      await auditUi(WIDE_TABLE, { qgp: { invocation: { failOn: 'warning' } } }),
    );
    expect(observe.decision.blocking).toBe(false);
    const enforce = qgpOf(
      await auditUi(WIDE_TABLE, {
        qgp: { invocation: { enforcement: 'enforce', failOn: 'warning' } },
      }),
    );
    expect(enforce.decision.blocking).toBe(true);
    const intentional = qgpOf(
      await auditUi(WIDE_TABLE, {
        qgp: {
          invocation: {
            enforcement: 'enforce',
            failOn: 'warning',
            allow: [
              { rule: 'ui/wide-table', nodeId: 'wide', reason: 'reference table, read on desktop' },
            ],
          },
        },
      }),
    );
    expect(intentional.receipt.verdict).toBe('pass');
    expect(intentional.receipt.findings.intentional[0]?.reason).toContain('reference table');
  });
});

describe('QGP adapter: state coverage', () => {
  const STATES: FakeScenario['states'] = [
    { id: 'tab:plan-tabs#1', kind: 'tab', nodeId: 'plan-tabs' },
    { id: 'dialog:confirm-dialog#0', kind: 'dialog', nodeId: 'confirm-dialog' },
    { id: 'disclosure:faq#0', kind: 'disclosure', nodeId: 'faq' },
    { id: 'motion:reveal-card@start', kind: 'motion', nodeId: 'reveal-card' },
    { id: 'motion:reveal-card@mid', kind: 'motion', nodeId: 'reveal-card' },
    { id: 'motion:reveal-card@end', kind: 'motion', nodeId: 'reveal-card' },
  ];

  it('finds defects that exist only in a tab, a dialog or a motion frame, naming the state', async () => {
    const report = await publication(
      MOTION_PAGE,
      {
        states: STATES,
        samples: {
          'tab:plan-tabs#1': { overflow: { scrollWidth: 600, clientWidth: 375 } },
          'dialog:confirm-dialog#0': { clipped: { left: -10, right: 420, width: 375 } },
          'motion:reveal-card@mid': { overflow: { scrollWidth: 410, clientWidth: 375 } },
          'motion:reveal-card@end': {
            hidden: 'the block is still hidden at the end of its motion',
          },
        },
      },
      { invocation: 'motion-state' },
    );
    const byState = Object.fromEntries(
      report.findings
        .filter((finding) => finding.state !== undefined)
        .map((finding) => [`${finding.rule} ${finding.state}`, finding.severity]),
    );
    expect(byState).toEqual({
      'ui/state-overflow tab:plan-tabs#1': 'error',
      'ui/state-clipped dialog:confirm-dialog#0': 'error',
      'ui/state-overflow motion:reveal-card@mid': 'warning',
      'ui/state-hidden motion:reveal-card@end': 'error',
    });
    const { receipt } = qgpOf(report);
    expect(receipt.environment.animations).toBe('sampled');
    expect(receipt.coverage.states.checked).toHaveLength(6);
    expect(receipt.verdict).toBe('fail');
    const tab = report.findings.find((finding) => finding.state === 'tab:plan-tabs#1');
    expect(tab?.path).toMatch(/^\$\.blocks/u);
  });

  it('accepts an intentional state through policy, and still fails the rest', async () => {
    const report = await publication(
      MOTION_PAGE,
      {
        states: STATES,
        samples: { 'motion:reveal-card@mid': { overflow: { scrollWidth: 410, clientWidth: 375 } } },
      },
      {
        invocation: {
          profile: 'motion-state',
          failOn: 'warning',
          allow: [
            {
              rule: 'ui/state-overflow',
              state: 'motion:reveal-card@',
              reason: 'the slide-in starts off screen on purpose',
            },
          ],
        },
      },
    );
    const { receipt } = qgpOf(report);
    expect(receipt.findings.intentional).toEqual([
      expect.objectContaining({ rule: 'ui/state-overflow', state: 'motion:reveal-card@mid' }),
    ]);
    expect(receipt.findings.blocking.filter((finding) => finding.state !== undefined)).toEqual([]);
  });

  it('bounds sampling by state count, pixels and time, and declares what it skipped', async () => {
    const count = qgpOf(
      await publication(
        MOTION_PAGE,
        { states: STATES },
        { invocation: { profile: 'motion-state', states: { max: 2 } } },
      ),
    ).receipt;
    expect(count.coverage.states.checked).toEqual(['dialog:confirm-dialog#0', 'tab:plan-tabs#1']);
    expect(count.coverage.states.untested.map((state) => state.reason)).toEqual(
      Array(4).fill('budget:states'),
    );
    expect(count.verdict).toBe('inconclusive');
    const pixels = qgpOf(
      await publication(
        MOTION_PAGE,
        { states: STATES },
        { invocation: { profile: 'motion-state', states: { maxPixels: 375 * 812 } } },
      ),
    ).receipt;
    expect(pixels.coverage.states.checked).toHaveLength(1);
    expect(pixels.coverage.states.untested[0]?.reason).toBe('budget:pixels');
    const time = qgpOf(
      await publication(
        MOTION_PAGE,
        { states: STATES, sampleMs: 400 },
        { invocation: { profile: 'motion-state', states: { timeMs: 1000 } } },
      ),
    ).receipt;
    expect(time.coverage.states.untested.some((state) => state.reason === 'budget:time')).toBe(
      true,
    );
  });

  it('chooses the same states for the same seed', async () => {
    const many = Array.from({ length: 12 }, (_, index) => ({
      id: `motion:reveal-card@m${index}`,
      kind: 'motion' as const,
      nodeId: 'reveal-card',
    }));
    const pick = async (seed: number) =>
      qgpOf(
        await publication(
          MOTION_PAGE,
          { states: many },
          { invocation: { profile: 'motion-state', states: { max: 4, seed } } },
        ),
      ).receipt.coverage.states.checked;
    expect(await pick(7)).toEqual(await pick(7));
    const seeds = await Promise.all([1, 2, 3, 4, 5].map(pick));
    expect(new Set(seeds.map((list) => list.join())).size).toBeGreaterThan(1);
  });

  it('does not sample states unless the policy asks, so a plain publication audit is unchanged', async () => {
    const scenario: FakeScenario = { states: STATES };
    const report = await auditUi(MOTION_PAGE, {
      preset: 'publication',
      launch: fakeBrowser(scenario),
    });
    expect(report).not.toHaveProperty('states');
    expect(scenario.calls?.listPageStates).toBeUndefined();
  });
});

describe('QGP adapter: incremental re-audit', () => {
  const STATES: FakeScenario['states'] = [
    { id: 'tab:plan-tabs#1', kind: 'tab', nodeId: 'plan-tabs' },
    { id: 'disclosure:faq#0', kind: 'disclosure', nodeId: 'faq' },
  ];

  it('reuses a still-valid report without running the browser again', async () => {
    const first = await publication(
      MOTION_PAGE,
      { states: STATES },
      { invocation: 'motion-state' },
    );
    const scenario: FakeScenario = { states: STATES };
    const second = await publication(MOTION_PAGE, scenario, {
      invocation: 'motion-state',
      previous: first,
    });
    expect(scenario.calls).toEqual({});
    expect(qgpOf(second).incremental.basis).toBe('reused');
    expect(qgpOf(second).receipt.digest).toBe(qgpOf(first).receipt.digest);
    // `direct` always runs again.
    const direct: FakeScenario = { states: STATES };
    await publication(MOTION_PAGE, direct, {
      invocation: { profile: 'motion-state', strategy: 'direct' },
      previous: first,
    });
    expect(direct.calls?.measurePage).toBeGreaterThan(0);
  });

  it('samples only the states of changed blocks, and everything when a global dependency changes', async () => {
    const first = await publication(
      MOTION_PAGE,
      { states: STATES },
      { invocation: 'motion-state' },
    );
    const edited = MOTION_PAGE.replace(/Does it work offline\?/u, 'Does it run offline?');
    expect(edited).not.toBe(MOTION_PAGE);
    const partial = await publication(
      edited,
      { states: STATES },
      { invocation: 'motion-state', previous: first },
    );
    const envelope = qgpOf(partial);
    expect(envelope.incremental.basis).toBe('partial');
    expect(envelope.incremental.changedBlocks.length).toBeGreaterThan(0);
    expect(envelope.receipt.coverage.states.reused).toEqual(['tab:plan-tabs#1']);
    expect(envelope.receipt.coverage.states.checked).toEqual(['disclosure:faq#0']);

    const themed = await auditUi(MOTION_PAGE, {
      preset: 'publication',
      theme: 'blueprint',
      launch: fakeBrowser({ states: STATES }),
      qgp: {
        invocation: 'motion-state',
        previous: first,
        receiptKey: RECEIPT_KEY,
        now: new Date('2026-12-15T00:00:00Z'),
      },
    });
    expect(qgpOf(themed).incremental).toMatchObject({ basis: 'full', globalChanged: true });
    expect(qgpOf(themed).receipt.subject.theme?.id).toBe('blueprint');
    expect(qgpOf(themed).receipt.coverage.states.reused).toEqual([]);
  });

  it('invalidates on any dependency the page shares', () => {
    const plan = planQgpIncremental(
      { global: 'a', blocks: { x: '1' } },
      { global: 'b', blocks: { x: '1' } },
    );
    expect(plan).toMatchObject({ basis: 'full', globalChanged: true });
  });
});

describe('QGP adapter: publication and export bind the final bytes', () => {
  it('matches the bytes publish writes, and an audit never publishes', async () => {
    const out = join(workspace, 'page.html');
    const before = readdirSync(workspace);
    const report = await auditUi(CLEAN, { qgp: { invocation: 'enforce' } });
    expect(readdirSync(workspace)).toEqual(before);
    expect(qgpOf(report).decision).toMatchObject({ verdict: 'pass', blocking: false });
    const receipt = await publish({ spec: CLEAN }, { store: createFileStore({ out }) });
    expect(receipt.artifactHash).toBe(qgpOf(report).receipt.subject.artifactDigest);
    const written = readFileSync(out, 'utf8');
    expect((await verifyQgpReceipt(qgpOf(report).receipt, { html: written })).ok).toBe(true);
    expect((await verifyQgpReceipt(qgpOf(report).receipt, { html: `${written} ` })).ok).toBe(false);
  });
});
