import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { run } from '../../src/cli.js';
import { handleMcpMessage } from '../../src/mcp-server.js';
import { STAGE_PROFILE_SCHEMA, type StageProfileReport } from '../../src/profile/stage-profile.js';
import { harness, post } from './support/cloud-worker-harness.js';

// The browser is replaced so the CLI export wiring is tested without Chromium;
// `pnpm bench:stages --browser` times the real export.
vi.mock('../../src/export/page-export.js', async (original) => ({
  ...(await original<typeof import('../../src/export/page-export.js')>()),
  exportPage: async (options: { out: string; format: 'png' | 'pdf' }) => ({
    format: options.format,
    out: options.out,
    bytes: 3,
    ms: 1,
    browser: { source: 'playwright', path: '/fake', version: '1' },
    renderer: '',
    quality: 'high',
    tiles: 1,
    scenes: 0,
    frames: [],
    blockedRequests: 0,
    missingAssets: 0,
  }),
}));

const workspace = mkdtempSync(join(tmpdir(), 'ak-render-profile-coverage-'));
afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

const GOOD = 'version: 1\nmeta:\n  title: Coverage\nblocks:\n  - type: hero\n    title: Coverage\n';

/** Specs that stop in each compile stage, with the stage a profile must name. */
const FAILURES: [string, string, string][] = [
  ['malformed YAML', 'version: 1\nmeta: [unclosed\n', 'parse'],
  ['malformed JSON', '{"version": 1,', 'parse'],
  [
    'an unknown block',
    'version: 1\nmeta:\n  title: x\nblocks:\n  - type: nope\n',
    'compile.normalize',
  ],
  [
    'an unknown theme preset',
    'version: 1\nmeta:\n  title: x\ntheme:\n  preset: nope-zz\nblocks:\n  - type: hero\n    title: x\n',
    'compile.theme',
  ],
];

async function cliProfiles(
  argv: string[],
): Promise<{ code: number; reports: StageProfileReport[] }> {
  let stderr = '';
  const code = await run(argv, {
    stdout: () => undefined,
    stderr: (text: string) => {
      stderr += text;
    },
  });
  const reports = stderr
    .split('\n')
    .filter((line) => line.includes(STAGE_PROFILE_SCHEMA))
    .map((line) => JSON.parse(line) as StageProfileReport);
  return { code, reports };
}

describe('a failed compile names the stage it stopped in', () => {
  for (const [label, text, stage] of FAILURES) {
    it(`CLI: ${label} → ${stage}`, async () => {
      const file = join(workspace, `${stage}-${label.length}.yaml`);
      writeFileSync(file, text);
      const { code, reports } = await cliProfiles(['compile', file, '--profile']);
      expect(code).toBe(1);
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({ status: 'failed', failedStage: stage });
    });

    it(`Worker: ${label} → ${stage}`, async () => {
      const { env } = harness();
      env.AK_RENDER_PROFILE = '1';
      const lines: Record<string, unknown>[] = [];
      vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
        lines.push(JSON.parse(String(line)) as Record<string, unknown>);
      });
      const response = await handleRequest(post('/v1/render', { spec: text }), env);
      expect(response.status).toBe(422);
      const profile = lines.find((line) => line['event'] === 'ak-render.stage-profile');
      expect(profile).toMatchObject({
        status: 'failed',
        failedStage: stage,
        requestId: response.headers.get('x-request-id'),
      });
      vi.restoreAllMocks();
    });
  }
});

describe('every profiled step reports its own stage', () => {
  const call = async (name: string, args: Record<string, unknown>) => {
    const reports: StageProfileReport[] = [];
    await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      { cwd: workspace, home: workspace, profile: (report) => reports.push(report) },
    );
    expect(reports).toHaveLength(1);
    return reports[0] as StageProfileReport;
  };
  const stagesOf = (report: StageProfileReport) => report.stages.map((record) => record.stage);

  it('MCP validate, repair and patch', async () => {
    expect(stagesOf(await call('validate', { spec: GOOD }))).toContain('validate');
    expect(stagesOf(await call('repair', { spec: GOOD }))).toContain('repair');
    const patched = await call('patch', {
      spec: GOOD,
      ops: [{ op: 'replace', path: '/meta/title', value: 'Patched' }],
    });
    expect(patched.operation).toBe('patch');
    expect(stagesOf(patched)).toContain('patch');
  });

  it('CLI patch', async () => {
    const file = join(workspace, 'patch.yaml');
    writeFileSync(file, GOOD);
    const { code, reports } = await cliProfiles([
      'patch',
      file,
      '[{"op":"replace","path":"/meta/title","value":"Patched"}]',
      '--profile',
    ]);
    expect(code).toBe(0);
    expect(reports[0]?.operation).toBe('patch');
    expect(stagesOf(reports[0] as StageProfileReport)).toContain('patch');
  });

  it('CLI export times read, compile and the browser export', async () => {
    const file = join(workspace, 'export.yaml');
    writeFileSync(file, GOOD);
    const { code, reports } = await cliProfiles([
      'export',
      file,
      '--format',
      'png',
      '--out',
      join(workspace, 'export.png'),
      '--profile',
    ]);
    expect(code).toBe(0);
    expect(reports).toHaveLength(1);
    expect(stagesOf(reports[0] as StageProfileReport)).toEqual(
      expect.arrayContaining(['read', 'compile', 'compile.body', 'export']),
    );
  });
});
