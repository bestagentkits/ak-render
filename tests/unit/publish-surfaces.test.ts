import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REMOTE_TOOLS } from '../../apps/cloud/src/remote-mcp-endpoint.js';
import { run } from '../../src/cli.js';
import { render } from '../../src/index.js';
import { LOCAL_TOOLS } from '../../src/mcp/mcp-local-tools.js';
import { handleMcpMessage } from '../../src/mcp-server.js';

/**
 * Agent token cost, not HTML size: every MCP client reads the whole
 * `tools/list` reply at the start of every session, whether or not it ever
 * calls `publish`. Its schema stays flat: `content` is an open object, and the
 * intent's full slot schema stays where `compose` already lists it. The
 * remote listing grew by `destination` and `path` (durable reports), about
 * 200 bytes; managing those reports lives in its own `destination` tool.
 */
const PUBLISH_SCHEMA_BUDGET_BYTES = 1_250;
const PUBLISH_LISTING_BUDGET_BYTES = 1_650;

const SPEC_YAML = `version: 1
meta:
  title: Surfaces
blocks:
  - type: hero
    title: Surfaces
`;

const workspace = mkdtempSync(join(tmpdir(), 'ak-render-publish-surfaces-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

function publishTool(tools: readonly { name: string }[]) {
  const found = tools.find((tool) => tool.name === 'publish') as
    | {
        name: string;
        description: string;
        annotations: Record<string, boolean>;
        inputSchema: Record<string, unknown>;
      }
    | undefined;
  if (found === undefined) throw new Error('publish is not listed');
  return found;
}

describe('publish in tools/list', () => {
  it.each([
    ['local', LOCAL_TOOLS],
    ['remote', REMOTE_TOOLS],
  ] as const)('keeps the %s publish listing within the token budget', (_, tools) => {
    const tool = publishTool(tools);
    expect(JSON.stringify(tool.inputSchema).length).toBeLessThanOrEqual(
      PUBLISH_SCHEMA_BUDGET_BYTES,
    );
    const { name, description, inputSchema, annotations } = tool;
    expect(
      JSON.stringify({ name, description, inputSchema, annotations }).length,
    ).toBeLessThanOrEqual(PUBLISH_LISTING_BUDGET_BYTES);
    const content = (inputSchema.properties as Record<string, Record<string, unknown>>).content;
    expect(content).toMatchObject({ type: 'object' });
    expect(content).not.toHaveProperty('properties');
    expect(content).not.toHaveProperty('oneOf');
  });

  it('states every hint: remote publishes to the open world, local writes a file', () => {
    expect(publishTool(REMOTE_TOOLS).annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    });
    expect(publishTool(LOCAL_TOOLS).annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    });
  });

  it('offers share only where it exists', () => {
    const remote = publishTool(REMOTE_TOOLS).inputSchema.properties as Record<string, unknown>;
    const local = publishTool(LOCAL_TOOLS).inputSchema.properties as Record<string, unknown>;
    expect(remote).toHaveProperty('visibility');
    expect(local).not.toHaveProperty('visibility');
    expect(local).toHaveProperty('out');
  });
});

describe('publish over local MCP', () => {
  it('writes the file and returns the receipt', async () => {
    const reply = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'publish', arguments: { spec: SPEC_YAML, out: 'mcp.html' } },
      },
      { cwd: workspace, home: workspace },
    );
    const result = reply?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBeUndefined();
    const receipt = JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;
    expect(receipt).toMatchObject({
      ok: true,
      status: 'saved-private',
      out: join(workspace, 'mcp.html'),
    });
    expect(readFileSync(join(workspace, 'mcp.html'), 'utf8')).toBe(render(SPEC_YAML));
  });

  it('answers a failed receipt as a tool error', async () => {
    const reply = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'publish',
          arguments: { spec: `${SPEC_YAML}  - type: calout\n`, out: 'bad.html' },
        },
      },
      { cwd: workspace, home: workspace },
    );
    const result = reply?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({
      ok: false,
      failure: { code: 'SPEC_INVALID' },
    });
  });
});

describe('publish over local MCP: a retained spec', () => {
  const answer = async (args: Record<string, unknown>) => {
    const reply = await handleMcpMessage(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'publish', arguments: args } },
      { cwd: workspace, home: workspace },
    );
    const result = reply?.result as { isError?: boolean; content: { text: string }[] };
    return { isError: result.isError === true, text: result.content[0]?.text ?? '' };
  };
  const call = async (args: Record<string, unknown>) =>
    JSON.parse((await answer(args)).text) as Record<string, unknown>;

  it('keeps an authored spec at the default path and replaces it only via specOut', async () => {
    const source = join(workspace, 'kept.spec.yaml');
    writeFileSync(source, `# authored\n${SPEC_YAML}`, 'utf8');
    const refused = await call({ spec: SPEC_YAML, out: 'kept.html', retainSpec: true });
    expect(refused).toMatchObject({ ok: false, failure: { code: 'BAD_REQUEST' } });
    expect(readFileSync(source, 'utf8')).toBe(`# authored\n${SPEC_YAML}`);
    const chosen = await call({
      spec: SPEC_YAML,
      out: 'kept.html',
      retainSpec: true,
      specOut: 'kept.spec.yaml',
    });
    expect(chosen).toMatchObject({ ok: true, spec: source });
    const misnamed = await answer({
      spec: SPEC_YAML,
      out: 'kept.html',
      retainSpec: true,
      specOut: 'kept.sh',
    });
    expect(misnamed).toEqual({
      isError: true,
      text: '"specOut" must end in .yaml, .yml or .json',
    });
  });
});

describe('publish over local MCP: an explicit specOut', () => {
  const call = async (args: Record<string, unknown>) => {
    const reply = await handleMcpMessage(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'publish', arguments: args } },
      { cwd: workspace, home: workspace },
    );
    const result = reply?.result as { content: { text: string }[] };
    return JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;
  };

  it('never replaces a file that is not a Page Spec', async () => {
    const config = join(workspace, 'package.json');
    const original = '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n';
    writeFileSync(config, original, 'utf8');
    const refused = await call({
      spec: SPEC_YAML,
      out: 'config.html',
      retainSpec: true,
      specOut: 'package.json',
    });
    expect(refused).toMatchObject({
      ok: false,
      failure: { code: 'BAD_REQUEST', retryable: false },
    });
    expect(String((refused.failure as { message: string }).message)).toContain('not a Page Spec');
    expect(readFileSync(config, 'utf8')).toBe(original);
    expect(() => readFileSync(join(workspace, 'config.html'), 'utf8')).toThrow();
  });

  it('writes a new .json specOut as JSON', async () => {
    const written = await call({
      spec: SPEC_YAML,
      out: 'json-out.html',
      retainSpec: true,
      specOut: 'json-out.spec.json',
    });
    expect(written).toMatchObject({ ok: true, spec: join(workspace, 'json-out.spec.json') });
    expect(JSON.parse(readFileSync(join(workspace, 'json-out.spec.json'), 'utf8'))).toEqual(
      parse(SPEC_YAML),
    );
  });

  it('refuses the publish record as specOut', async () => {
    const refused = await call({
      spec: SPEC_YAML,
      out: 'recorded.html',
      retainSpec: true,
      specOut: 'recorded.publish.json',
      idempotencyKey: 'r-1',
    });
    expect(refused).toMatchObject({ ok: false, failure: { code: 'BAD_REQUEST' } });
    expect(() => readFileSync(join(workspace, 'recorded.publish.json'), 'utf8')).toThrow();
    expect(() => readFileSync(join(workspace, 'recorded.html'), 'utf8')).toThrow();
  });

  it('replaces an older Page Spec', async () => {
    const older = join(workspace, 'older.spec.yaml');
    writeFileSync(older, 'version: 1\nmeta:\n  title: Old\nblocks: []\n', 'utf8');
    const replaced = await call({
      spec: SPEC_YAML,
      out: 'older.html',
      retainSpec: true,
      specOut: 'older.spec.yaml',
    });
    expect(replaced).toMatchObject({ ok: true, spec: older });
    expect(parse(readFileSync(older, 'utf8'))).toEqual(parse(SPEC_YAML));
  });
});

describe('ak-render publish', () => {
  function cli(args: string[]) {
    let stdout = '';
    let stderr = '';
    const code = run(args, {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    });
    return Promise.resolve(code).then((exit) => ({ exit, stdout, stderr }));
  }

  it('publishes a spec file and prints the receipt with --json', async () => {
    const input = join(workspace, 'page.yaml');
    const out = join(workspace, 'cli.html');
    writeFileSync(input, SPEC_YAML, 'utf8');
    const { exit, stdout } = await cli([
      'publish',
      input,
      '--out',
      out,
      '--idempotency-key',
      'cli-1',
      '--json',
    ]);
    expect(exit).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      ok: true,
      out,
      idempotencyKey: 'cli-1',
      quality: 'standard',
    });
    const again = await cli(['publish', input, '--out', out]);
    expect(again.exit).toBe(0);
    expect(again.stdout).toMatch(
      /^saved-private: .*cli\.html \(\d+ bytes, sha256:[0-9a-f]{64}, unchanged\)/u,
    );
  });

  it('exits 1 with the failure for an invalid spec, and 2 for a usage error', async () => {
    const input = join(workspace, 'bad.yaml');
    writeFileSync(input, `${SPEC_YAML}  - type: calout\n`, 'utf8');
    const failed = await cli(['publish', input, '--out', join(workspace, 'x.html')]);
    expect(failed.exit).toBe(1);
    expect(failed.stdout).toContain('failed at repair (SPEC_INVALID)');
    expect((await cli(['publish', input])).exit).toBe(2);
    expect((await cli(['publish', input, '--out', 'x.html', '--quality', 'best'])).exit).toBe(2);
  });
});
