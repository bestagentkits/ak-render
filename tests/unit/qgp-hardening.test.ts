import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { auditUi } from '../../src/audit/ui-audit.js';
import {
  buildUiReport,
  countUiFindings,
  type UiAuditReport,
  uiFinding,
} from '../../src/audit/ui-audit-report.js';
import { run } from '../../src/cli.js';
import { compile } from '../../src/index.js';
import { handleMcpMessage, type McpContext } from '../../src/mcp-server.js';
import { resolveUiQgpPolicy } from '../../src/quality/qgp-audit.js';
import { QGP_KEY_ENV, qgpCliOptions } from '../../src/quality/qgp-cli.js';
import type { QgpEnvelope, QgpReceipt } from '../../src/quality/qgp-contract.js';
import { auditMotionWithQgp } from '../../src/quality/qgp-motion.js';
import { QgpPolicyError } from '../../src/quality/qgp-policy.js';
import { QGP_PROJECT_FILE } from '../../src/quality/qgp-project-file.js';
import {
  buildQgpReceipt,
  qgpFindingsDigest,
  qgpReceiptDigest,
} from '../../src/quality/qgp-receipt.js';
import { qgpSeal, qgpSealValid } from '../../src/quality/qgp-seal.js';
import { verifyQgpReceipt } from '../../src/quality/qgp-verify.js';
import {
  QGP_VISION_CONTRACT,
  type QgpVisionHost,
  runQgpVision,
} from '../../src/quality/qgp-vision.js';
import { fakeBrowser } from './support/qgp-fake-browser.js';

const fixture = (path: string) =>
  readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8');
const MOTION_PAGE = fixture('pages/motion-recipes.yaml');
const WIDE = {
  version: 1,
  meta: { title: 'QGP hardening' },
  blocks: [
    {
      type: 'table',
      id: 'wide',
      title: 'Wide',
      columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      rows: [['1', '2', '3', '4', '5', '6', '7', '8']],
    },
  ],
};
const ENFORCE = { activation: 'on', enforcement: 'enforce', failOn: 'warning' } as const;
// Khóa tổng hợp cho test, không phải bí mật thật.
const KEY = 'test-only-qgp-host-key-0123456789abcdef';

const root = mkdtempSync(join(tmpdir(), 'qgp-hardening-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const qgpOf = (report: UiAuditReport): QgpEnvelope => {
  if (report.qgp === undefined) throw new Error('no qgp envelope');
  return report.qgp;
};

/** Edit a failing receipt into a pass and recompute its unkeyed digest. */
async function forgePass(report: UiAuditReport, emptyFindings: boolean): Promise<UiAuditReport> {
  const receipt = qgpOf(report).receipt;
  const findings = emptyFindings ? [] : report.findings;
  const body = {
    ...receipt,
    verdict: 'pass',
    domains: receipt.domains.map((domain) => ({ ...domain, verdict: 'pass' })),
    coverage: { ...receipt.coverage, complete: true },
    findings: {
      ...receipt.findings,
      digest: await qgpFindingsDigest(findings),
      total: findings.length,
      blockingTotal: 0,
      blocking: [],
    },
  } as QgpReceipt;
  const forged = { ...body, digest: await qgpReceiptDigest(body) };
  return {
    ...report,
    counts: { error: 0, warning: 0, info: 0 },
    findings,
    qgp: {
      ...qgpOf(report),
      receipt: forged,
      decision: { verdict: 'pass', enforcement: 'enforce', blocking: false },
    },
  } as UiAuditReport;
}

describe('QGP receipts cannot be forged past the gate', () => {
  it('refuses a self-contradicting receipt, and findings the receipt does not bind', async () => {
    const report = await auditUi(WIDE, { qgp: { invocation: ENFORCE } });
    expect(qgpOf(report).decision).toMatchObject({ verdict: 'fail', blocking: true });
    // Findings removed from the report but not from the receipt it carries.
    const check = await verifyQgpReceipt(qgpOf(report).receipt, {
      html: compile(WIDE).html,
      findings: [],
    });
    expect(check.ok).toBe(false);
    expect(check.problems.join(' ')).toContain('findings are not the ones the receipt binds');
    // A blocking count that does not match its list is a contradiction on its own.
    const receipt = qgpOf(report).receipt;
    const body = { ...receipt, findings: { ...receipt.findings, blockingTotal: 0 } };
    const edited = { ...body, digest: await qgpReceiptDigest(body) };
    expect((await verifyQgpReceipt(edited)).problems.join(' ')).toContain('blockingTotal');
  });

  it('re-judges a reused report under the current policy and never reuses unsealed evidence under enforce', async () => {
    const report = await auditUi(WIDE, { qgp: { invocation: ENFORCE } });
    for (const emptyFindings of [false, true]) {
      const forged = await forgePass(report, emptyFindings);
      const again = await auditUi(WIDE, { qgp: { invocation: ENFORCE, previous: forged } });
      const envelope = qgpOf(again);
      expect(envelope.incremental.basis).not.toBe('reused');
      expect(envelope.incremental.reason).toContain('not reused');
      expect(envelope.decision).toMatchObject({ verdict: 'fail', blocking: true });
    }
    // Under observe, a consistent-looking edit of the verdict alone is caught by re-judging.
    const observed = await auditUi(WIDE, {
      qgp: { invocation: { ...ENFORCE, enforcement: 'observe' } },
    });
    const edited = await forgePass(observed, false);
    const again = await auditUi(WIDE, {
      qgp: { invocation: { ...ENFORCE, enforcement: 'observe' }, previous: edited },
    });
    expect(qgpOf(again).incremental.reason).toContain('sealed with a host key');
    expect(qgpOf(again).receipt.verdict).toBe('fail');
    // With a key, the same edit is caught by its missing seal.
    const keyed = await auditUi(WIDE, {
      qgp: {
        invocation: { ...ENFORCE, enforcement: 'observe' },
        previous: edited,
        receiptKey: KEY,
      },
    });
    expect(qgpOf(keyed).incremental.reason).toContain('no valid seal');
    expect(qgpOf(keyed).receipt.verdict).toBe('fail');
  });

  it('reuses under enforce only a report sealed with the host key', async () => {
    const options = { invocation: ENFORCE, receiptKey: KEY };
    const first = await auditUi(WIDE, { qgp: options });
    const seal = qgpOf(first).seal;
    expect(seal).toMatch(/^hmac-sha256:[0-9a-f]{64}$/u);
    expect(await qgpSealValid(KEY, qgpOf(first).receipt.digest, seal)).toBe(true);
    const reused = await auditUi(WIDE, { qgp: { ...options, previous: first } });
    expect(qgpOf(reused).incremental.basis).toBe('reused');
    expect(qgpOf(reused).decision.blocking).toBe(true);

    const forged = await forgePass(first, true);
    const resealedElsewhere = {
      ...forged,
      qgp: {
        ...qgpOf(forged),
        seal: await qgpSeal('another-host-key-0123456789abcdefghij', qgpOf(forged).receipt.digest),
      },
    };
    for (const previous of [forged, resealedElsewhere]) {
      const again = await auditUi(WIDE, { qgp: { ...options, previous } });
      expect(qgpOf(again).incremental.reason).toContain('no valid seal');
      expect(qgpOf(again).decision).toMatchObject({ verdict: 'fail', blocking: true });
    }
    await expect(auditUi(WIDE, { qgp: { ...options, receiptKey: 'short' } })).rejects.toThrow(
      'at least 32 characters',
    );
  });

  it('exits 1 on the CLI for --qgp enforce with a forged --qgp-previous', async () => {
    const spec = join(root, 'wide.json');
    writeFileSync(spec, JSON.stringify(WIDE));
    const report = await auditUi(WIDE, { qgp: { invocation: ENFORCE, site: 'local' } });
    const forgedFile = join(root, 'forged.json');
    writeFileSync(forgedFile, JSON.stringify(await forgePass(report, true)));
    let stdout = '';
    const io = {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: () => undefined,
    };
    expect(
      await run(
        [
          'audit-ui',
          spec,
          '--qgp',
          'enforce',
          '--fail-on',
          'warning',
          '--qgp-previous',
          forgedFile,
        ],
        io,
      ),
    ).toBe(1);
    expect(stdout).toContain('qgp: fail (enforce, blocking)');
  });
});

/** The options `audit-ui --qgp observe --fail-on warning` builds, with or without a host key. */
function observeOptions(key?: string) {
  const options = qgpCliOptions(
    { qgp: 'observe', failOn: 'warning' },
    root,
    key === undefined ? {} : { [QGP_KEY_ENV]: key },
  );
  if (options === undefined) throw new Error('no qgp options');
  return options;
}

/**
 * A wholly consistent pass: the receipt `buildQgpReceipt` gives for no
 * findings, under the same subject, policy and dependencies, with matching
 * counts. Only a seal can tell it from a real one.
 */
async function forgeConsistent(report: UiAuditReport, invocation: unknown): Promise<UiAuditReport> {
  const original = qgpOf(report).receipt;
  const receipt = await buildQgpReceipt({
    subject: original.subject,
    evaluator: original.evaluator,
    policy: resolveUiQgpPolicy({ invocation }),
    policyDigest: original.policy.digest,
    findings: [],
    findingsDigest: await qgpFindingsDigest([]),
    execution: 'completed',
    checks: original.coverage.checks,
    missing: [],
    limitations: original.coverage.limitations,
    environment: original.environment,
    dependencies: original.dependencies,
    domains: ['ui'],
    issuedAt: original.issuedAt,
    ttlSeconds: original.ttlSeconds,
  });
  expect((await verifyQgpReceipt(receipt, { findings: [] })).ok).toBe(true);
  const { seal: _seal, ...envelope } = qgpOf(report);
  return {
    ...report,
    complete: true,
    counts: { error: 0, warning: 0, info: 0 },
    findings: [],
    qgp: {
      ...envelope,
      receipt,
      decision: { ...envelope.decision, verdict: 'pass', blocking: false },
    },
  };
}

/** Run `audit-ui <spec> --qgp observe --fail-on warning [--qgp-previous <file>] --json`. */
async function observeCli(spec: string, previous?: string) {
  let stdout = '';
  const io = {
    stdout: (text: string) => {
      stdout += text;
    },
    stderr: () => undefined,
  };
  const code = await run(
    [
      'audit-ui',
      spec,
      '--qgp',
      'observe',
      '--fail-on',
      'warning',
      ...(previous === undefined ? [] : ['--qgp-previous', previous]),
      '--json',
    ],
    io,
  );
  return { code, report: JSON.parse(stdout) as UiAuditReport };
}

describe('QGP reuse under observe cannot move the --fail-on gate', () => {
  const spec = join(root, 'observe-wide.json');
  writeFileSync(spec, JSON.stringify(WIDE));

  it('never reuses an unsealed report, with or without a host key', async () => {
    const report = await auditUi(WIDE, { qgp: observeOptions() });
    const forged = await forgeConsistent(report, observeOptions().invocation);
    for (const key of [undefined, KEY]) {
      const again = await auditUi(WIDE, { qgp: { ...observeOptions(key), previous: forged } });
      expect(qgpOf(again).incremental.basis).not.toBe('reused');
      expect(qgpOf(again).incremental.reason).toContain(
        key === undefined ? 'sealed with a host key' : 'no valid seal',
      );
      expect(again.counts.warning).toBeGreaterThan(0);
    }
  });

  it('exits 1 on the CLI for a forged --qgp-previous, with or without AK_RENDER_QGP_KEY', async () => {
    const forgedFile = join(root, 'observe-forged.json');
    const report = await auditUi(WIDE, { qgp: observeOptions() });
    writeFileSync(
      forgedFile,
      JSON.stringify(await forgeConsistent(report, observeOptions().invocation)),
    );
    expect((await observeCli(spec)).code).toBe(1);
    try {
      for (const key of ['', KEY]) {
        vi.stubEnv(QGP_KEY_ENV, key);
        const { code, report: out } = await observeCli(spec, forgedFile);
        expect(code).toBe(1);
        expect(qgpOf(out).incremental.basis).not.toBe('reused');
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('takes counts and completeness from the receipt, not from the stored report', async () => {
    const sealed = await auditUi(WIDE, { qgp: observeOptions(KEY) });
    expect(qgpOf(sealed).seal).toBeDefined();
    const reused = await auditUi(WIDE, { qgp: { ...observeOptions(KEY), previous: sealed } });
    expect(qgpOf(reused).incremental.basis).toBe('reused');
    expect(reused.counts).toEqual(sealed.counts);
    expect(reused.complete).toBe(true);

    // Seal, findings and receipt untouched; only the counts the gate reads are zeroed.
    const zeroed = { ...sealed, counts: { error: 0, warning: 0, info: 0 } };
    const again = await auditUi(WIDE, { qgp: { ...observeOptions(KEY), previous: zeroed } });
    expect(qgpOf(again).incremental.basis).not.toBe('reused');
    expect(qgpOf(again).incremental.reason).toContain('counts do not match its findings');
    expect(again.counts).toEqual(sealed.counts);

    const zeroedFile = join(root, 'observe-zeroed.json');
    writeFileSync(zeroedFile, JSON.stringify(zeroed));
    try {
      vi.stubEnv(QGP_KEY_ENV, KEY);
      const { code, report: out } = await observeCli(spec, zeroedFile);
      expect(code).toBe(1);
      expect(out.counts.warning).toBeGreaterThan(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('counts the findings a capped report no longer lists', () => {
    const findings = Array.from({ length: 25 }, (_, index) =>
      uiFinding('ui/horizontal-overflow', {
        message: `overflow ${index}`,
        path: `$.blocks[${index}]`,
        evidence: `${index}px`,
      }),
    );
    const report = buildUiReport(
      {
        preset: 'quick',
        input: 'spec',
        complete: true,
        scripts: 'none',
        checks: [],
        budget: { timeoutMs: 0, network: 'blocked' },
        blockedRequests: 0,
      },
      findings,
    );
    expect(report.findings.length).toBeLessThan(findings.length);
    expect(countUiFindings(report.findings)).toEqual(report.counts);
  });
});

describe('QGP state coverage on HTML input', () => {
  const html = compile(MOTION_PAGE).html;

  it('never passes motion-state on compiled HTML, quick or in a browser', async () => {
    const quick = await auditUi(html, { preset: 'quick', qgp: { invocation: 'motion-state' } });
    const browser = await auditUi(html, {
      preset: 'publication',
      timeoutMs: 30_000,
      launch: fakeBrowser({}),
      qgp: { invocation: 'motion-state', now: new Date('2026-12-15T00:00:00Z') },
    });
    const enabled = await auditUi(html, {
      preset: 'quick',
      qgp: { invocation: { states: { enabled: true } } },
    });
    for (const report of [quick, browser, enabled]) {
      const receipt = qgpOf(report).receipt;
      expect(receipt.verdict).not.toBe('pass');
      expect(receipt.coverage.complete).toBe(false);
      expect(receipt.coverage.limitations.join(' ')).toContain('scripts-disabled');
    }
    const motion = await auditMotionWithQgp(
      { html },
      { qgp: { invocation: { states: { enabled: true } } } },
    );
    expect(motion.qgp?.receipt.verdict).toBe('inconclusive');
    expect(motion.qgp?.receipt.coverage.limitations.join(' ')).toContain('scripts-disabled');
  });
});

describe('QGP gate locks and the project floor', () => {
  const lock = (fields: string[], extra: Record<string, unknown> = {}) => ({
    enforcement: 'enforce' as const,
    lock: fields,
    ...extra,
  });

  it('refuses a lower layer that turns a locked gate off', () => {
    expect(() => resolveUiQgpPolicy({ host: lock(['enforcement']), invocation: 'off' })).toThrow(
      QgpPolicyError,
    );
    expect(() =>
      resolveUiQgpPolicy({ host: lock(['enforcement']), project: { activation: 'off' } }),
    ).toThrow(/may not weaken it: activation/u);
  });

  it('refuses an allowance or a lowered rule past a locked failOn', () => {
    const host = lock(['enforcement', 'failOn'], { failOn: 'warning' as const });
    expect(() =>
      resolveUiQgpPolicy({
        host,
        invocation: { allow: [{ rule: 'ui/wide-table', reason: 'because' }] },
      }),
    ).toThrow(/allow/u);
    expect(() =>
      resolveUiQgpPolicy({ host, invocation: { rules: { 'ui/wide-table': 'off' } } }),
    ).toThrow(/rules\.ui\/wide-table/u);
    expect(() =>
      resolveUiQgpPolicy({ host, project: { rules: { 'ui/wide-table': 'info' } } }),
    ).toThrow(QgpPolicyError);
    expect(() => resolveUiQgpPolicy({ host, invocation: 'quick' })).not.toThrow();
    expect(() =>
      resolveUiQgpPolicy({
        host: lock(['enforcement'], { profile: 'motion-state' }),
        invocation: { states: { enabled: false } },
      }),
    ).toThrow(/states\.enabled/u);
  });

  it('still accepts a lower layer that only tightens a locked gate', () => {
    const policy = resolveUiQgpPolicy({
      host: lock(['enforcement']),
      project: { failOn: 'warning', rules: { 'ui/wide-table': 'error' }, profile: 'publication' },
      invocation: { failOn: 'info' },
    });
    expect(policy).toMatchObject({ enforcement: 'enforce', failOn: 'info', preset: 'publication' });
  });

  it('treats the project policy as a floor on MCP: a tool call may tighten, never weaken', async () => {
    const dir = mkdtempSync(join(root, 'project-'));
    writeFileSync(
      join(dir, QGP_PROJECT_FILE),
      JSON.stringify({ enforcement: 'enforce', failOn: 'warning' }),
    );
    const context: McpContext = { cwd: dir, home: dir };
    const call = async (name: string, args: Record<string, unknown>) =>
      (
        await handleMcpMessage(
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
          context,
        )
      )?.result as { content: { text: string }[]; isError?: boolean };
    for (const qgp of [
      { rules: { 'ui/wide-table': 'off' } },
      { allow: [{ rule: 'ui/wide-table', reason: 'because' }] },
      { failOn: 'error' },
      'observe',
      'off',
    ]) {
      const result = await call('audit-ui', { spec: WIDE, qgp });
      expect(result.isError, JSON.stringify(qgp)).toBe(true);
      expect(result.content[0]?.text).toContain('the project QGP policy is a floor here');
    }
    const motion = await call('audit-motion', { spec: WIDE, qgp: { failOn: 'error' } });
    expect(motion.isError).toBe(true);
    const tightened = await call('audit-ui', { spec: WIDE, qgp: { failOn: 'info' } });
    expect(tightened.isError).toBeFalsy();
    expect(JSON.parse(tightened.content[0]?.text ?? '').qgp.decision).toMatchObject({
      verdict: 'fail',
      blocking: true,
    });
  });
});

describe('QGP vision stays advisory', () => {
  const manifest = {
    contract: QGP_VISION_CONTRACT,
    id: 'jev-vision',
    version: '2026.12.1',
    inputKinds: ['image'],
    maxRegions: 4,
    supportsAbort: true,
    calibration: { threshold: 0.7, fixtureSet: 'ak-render-ui-defects@1' },
    paid: true,
  };

  it('counts a vision suspect but never lets it block, even at failOn warning', async () => {
    const report = await auditUi(
      { version: 1, meta: { title: 'v' }, blocks: [{ type: 'text', id: 'intro', text: 'hello' }] },
      {
        preset: 'publication',
        timeoutMs: 30_000,
        launch: fakeBrowser({ scrollWidth: (width) => (width === 375 ? 500 : width) }),
        qgp: {
          invocation: {
            vision: { enabled: true },
            strategy: 'adaptive',
            failOn: 'warning',
            allow: [{ rule: 'ui/horizontal-overflow', reason: 'deliberate bleed' }],
          },
          grant: { vision: true },
          now: new Date('2026-12-15T00:00:00Z'),
          vision: {
            manifest,
            consent: { granted: true, tenant: 'tenant-a' },
            evaluate: async (regions) =>
              regions.map((region) => ({ id: region.id, verdict: 'defect', confidence: 0.99 })),
          },
        },
      },
    );
    const receipt = qgpOf(report).receipt;
    expect(report.findings.some((finding) => finding.rule === 'vision/suspect')).toBe(true);
    expect(receipt.domains.find((domain) => domain.id === 'vision')?.counts.warning).toBe(1);
    expect(receipt.findings.blocking).toEqual([]);
    expect(receipt.verdict).toBe('pass');
  });

  it('refuses an evaluator that cannot abort on timeout, without calling it', async () => {
    const evaluate = vi.fn(async () => []);
    const host: QgpVisionHost = {
      manifest: { ...manifest, supportsAbort: false },
      consent: { granted: true, tenant: 'tenant-a' },
      evaluate,
    };
    const overflow = {
      rule: 'ui/horizontal-overflow',
      severity: 'error',
      message: 'wide',
      path: '$.blocks[0]',
      nodeId: 'hero',
      fix: 'x',
    } as unknown as Parameters<typeof runQgpVision>[1][number];
    const outcome = await runQgpVision(
      host,
      [overflow],
      resolveUiQgpPolicy({
        invocation: { vision: { enabled: true }, strategy: 'adaptive' },
        grant: { vision: true },
      }),
    );
    expect(outcome).toMatchObject({ status: 'skipped' });
    expect(outcome?.reason).toContain('supportsAbort');
    expect(evaluate).not.toHaveBeenCalled();
  });
});

describe('QGP ignores a malformed --qgp-previous instead of throwing', () => {
  const MALFORMED: [string, unknown][] = [
    ['a null receipt', { qgp: { receipt: null } }],
    ['a string receipt', { qgp: { receipt: 'receipt' }, findings: [] }],
    ['an array receipt', { qgp: { receipt: [] }, findings: [] }],
    ['a null envelope', { qgp: null, findings: [] }],
    ['no envelope', { findings: [] }],
    ['an empty receipt object', { qgp: { receipt: {} }, findings: [] }],
    [
      'a receipt of the wrong types',
      { qgp: { receipt: { evaluator: 1, digest: [] } }, findings: [] },
    ],
    ['findings that are not a list', { qgp: { receipt: {} }, findings: 'none' }],
    ['a report that is not an object', 'report'],
    ['a null report', null],
  ];

  it.each(MALFORMED)('runs everything again for %s', async (_label, previous) => {
    for (const key of [undefined, KEY]) {
      const fresh = await auditUi(WIDE, { qgp: observeOptions(key) });
      const again = await auditUi(WIDE, { qgp: { ...observeOptions(key), previous } });
      expect(qgpOf(again).incremental.basis).not.toBe('reused');
      expect(qgpOf(again).incremental.reason).toMatch(/^not reused: /);
      expect(again.counts).toEqual(fresh.counts);
      expect(qgpOf(again).decision.verdict).toBe(qgpOf(fresh).decision.verdict);
    }
  });

  it('exits 0 on the CLI under --fail-on none, with no stack trace', async () => {
    const spec = join(root, 'malformed-wide.json');
    writeFileSync(spec, JSON.stringify(WIDE));
    const previousFile = join(root, 'malformed-previous.json');
    writeFileSync(previousFile, JSON.stringify({ qgp: { receipt: null } }));
    let stdout = '';
    let stderr = '';
    const io = {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: (text: string) => {
        stderr += text;
      },
    };
    const code = await run(
      [
        'audit-ui',
        spec,
        '--qgp',
        'observe',
        '--fail-on',
        'none',
        '--qgp-previous',
        previousFile,
        '--json',
      ],
      io,
    );
    expect(code).toBe(0);
    expect(`${stdout}${stderr}`).not.toMatch(/TypeError|\n\s+at /);
    const report = JSON.parse(stdout) as UiAuditReport;
    expect(qgpOf(report).incremental.basis).not.toBe('reused');
    expect(qgpOf(report).incremental.reason).toContain('no QGP receipt object');
  });
});
