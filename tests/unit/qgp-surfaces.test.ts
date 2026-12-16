import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { run } from '../../src/cli.js';
import { LOCAL_TOOLS } from '../../src/mcp/mcp-local-tools.js';
import { AUDIT_UI_QUICK_TOOL, auditMotionTool } from '../../src/mcp/mcp-tool-definitions.js';
import { handleMcpMessage, type McpContext } from '../../src/mcp-server.js';
import { QGP_PROJECT_FILE } from '../../src/quality/qgp-project-file.js';
import { harness, ORIGIN, SPEC, TOKEN } from './support/cloud-worker-harness.js';

const WIDE = {
  version: 1,
  meta: { title: 'QGP surfaces' },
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

function io() {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: (text: string) => {
        stderr += text;
      },
    },
    out: () => stdout,
    err: () => stderr,
  };
}

const root = mkdtempSync(join(tmpdir(), 'qgp-surfaces-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('QGP on the CLI', () => {
  const file = join(root, 'wide.json');
  writeFileSync(file, JSON.stringify(WIDE));

  it('adds a receipt with --qgp and gates on the decision under enforce', async () => {
    const observe = io();
    expect(await run(['audit-ui', file, '--qgp', 'observe', '--json'], observe.io)).toBe(0);
    const report = JSON.parse(observe.out());
    expect(report.qgp.receipt.schema).toBe('ak-render.qgp-receipt/1');
    expect(report.findings[0].rule).toBe('ui/wide-table');

    const enforce = io();
    expect(
      await run(['audit-ui', file, '--qgp', 'enforce', '--fail-on', 'warning'], enforce.io),
    ).toBe(1);
    expect(enforce.out()).toContain('qgp: fail (enforce, blocking)');
    expect(enforce.out()).toContain('gate failed: QGP verdict fail under enforce');

    const override = io();
    expect(
      await run(
        [
          'audit-ui',
          file,
          '--qgp',
          'enforce',
          '--fail-on',
          'warning',
          '--qgp-override-by',
          'release-manager',
          '--qgp-override-reason',
          'appendix table',
        ],
        override.io,
      ),
    ).toBe(0);
    expect(override.out()).toContain('qgp: overridden by release-manager: appendix table');
  });

  it('reads a project policy and honours its explicit opt-out', async () => {
    const project = join(root, 'project.qgp.json');
    writeFileSync(project, JSON.stringify({ activation: 'off' }));
    const c = io();
    expect(
      await run(
        ['audit-ui', file, '--qgp-config', project, '--qgp', 'publication', '--json'],
        c.io,
      ),
    ).toBe(0);
    expect(JSON.parse(c.out())).not.toHaveProperty('qgp');
  });

  it('refuses a bad policy with exit 2 and says why', async () => {
    const c = io();
    expect(await run(['audit-ui', file, '--qgp', '{"rules":{"ui/nope":"off"}}'], c.io)).toBe(2);
    expect(c.err()).toContain('unknown rule "ui/nope"');
    const motion = io();
    expect(await run(['motion', 'audit', file, '--qgp-previous', file], motion.io)).toBe(2);
    expect(motion.err()).toContain('--qgp-previous applies to audit-ui');
  });

  it('adds a receipt to motion audit too', async () => {
    const c = io();
    expect(await run(['motion', 'audit', file, '--qgp', 'enforce', '--json'], c.io)).toBe(0);
    expect(JSON.parse(c.out()).qgp.receipt.evaluator.id).toBe('ak-render/audit-motion');
  });
});

describe('QGP on the local MCP server', () => {
  const context: McpContext = { cwd: root, home: root };
  const call = async (name: string, args: Record<string, unknown>, ctx = context) =>
    (
      await handleMcpMessage(
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        ctx,
      )
    )?.result as { content: { text: string }[]; isError?: boolean };

  it('adds the envelope only when asked, and refuses a bad policy as a bad argument', async () => {
    const plain = JSON.parse((await call('audit-ui', { spec: WIDE })).content[0]?.text ?? '');
    expect(plain).not.toHaveProperty('qgp');
    const withQgp = JSON.parse(
      (await call('audit-ui', { spec: WIDE, qgp: 'observe' })).content[0]?.text ?? '',
    );
    expect(withQgp.qgp.receipt.evaluator.executionSite).toBe('local');
    const bad = await call('audit-ui', { spec: WIDE, qgp: { vision: 'yes' } });
    expect(bad.isError).toBe(true);
    const motion = JSON.parse(
      (await call('audit-motion', { spec: WIDE, qgp: 'observe' })).content[0]?.text ?? '',
    );
    expect(motion.qgp.receipt.evaluator.id).toBe('ak-render/audit-motion');
  });

  it('reads ak-render.qgp.json from the working directory as the project layer', async () => {
    const dir = mkdtempSync(join(root, 'project-'));
    writeFileSync(
      join(dir, QGP_PROJECT_FILE),
      JSON.stringify({ enforcement: 'enforce', failOn: 'warning' }),
    );
    const result = await call('audit-ui', { spec: WIDE }, { cwd: dir, home: dir });
    const report = JSON.parse(result.content[0]?.text ?? '');
    expect(report.qgp.decision).toMatchObject({ verdict: 'fail', blocking: true });
    expect(report.qgp.policy.sources.enforcement).toBe('project');
  });
});

describe('QGP on the remote MCP server', () => {
  async function remote(args: Record<string, unknown>) {
    const worker = harness();
    const response = await handleRequest(
      new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25',
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'audit-ui', arguments: args },
        }),
      }),
      worker.env,
    );
    const body = (await response.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    return body.result;
  }

  it('runs a publication profile as quick without Browser Run and says what is missing', async () => {
    const result = await remote({ spec: SPEC, qgp: 'publication' });
    expect(result.isError).toBeUndefined();
    const report = JSON.parse(result.content[0]?.text ?? '');
    expect(report.preset).toBe('quick');
    expect(report.qgp.receipt.evaluator.executionSite).toBe('remote');
    expect(report.qgp.receipt.verdict).toBe('inconclusive');
    expect(report.qgp.receipt.coverage.limitations[0]).toContain('this server has no browser');
  });

  it('serves the same qgp argument schema locally and remotely', () => {
    const local = LOCAL_TOOLS.find((tool) => tool.name === 'audit-ui')?.inputSchema
      .properties as Record<string, unknown>;
    const quick = AUDIT_UI_QUICK_TOOL.inputSchema.properties as Record<string, unknown>;
    expect(quick.qgp).toEqual(local.qgp);
    const motionLocal = auditMotionTool('local').inputSchema.properties as Record<string, unknown>;
    const motionRemote = auditMotionTool('remote').inputSchema.properties as Record<
      string,
      unknown
    >;
    expect(motionRemote.qgp).toEqual(motionLocal.qgp);
    expect(motionLocal.qgp).toEqual(local.qgp);
  });
});
