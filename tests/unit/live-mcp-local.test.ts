import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import { createLocalLiveHost, type LocalLiveHost } from '../../src/mcp/mcp-live-local.js';
import { LOCAL_TOOLS } from '../../src/mcp/mcp-local-tools.js';
import { handleMcpMessage, type McpContext } from '../../src/mcp-server.js';

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

const dirs: string[] = [];
const hosts: LocalLiveHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function context(live: boolean): McpContext {
  const cwd = mkdtempSync(join(tmpdir(), 'ak-live-mcp-'));
  dirs.push(cwd);
  if (!live) return { cwd, home: cwd };
  const host = createLocalLiveHost(cwd, cwd);
  hosts.push(host);
  return { cwd, home: cwd, live: host };
}

async function call(ctx: McpContext, method: string, params: Record<string, unknown> = {}) {
  const response = (await handleMcpMessage({ jsonrpc: '2.0', id: 1, method, params }, ctx)) as {
    result?: {
      tools?: { name: string }[];
      isError?: boolean;
      content?: { text: string }[];
      instructions?: string;
    };
    error?: unknown;
  };
  // An unknown tool is a protocol error; surface it as a tool error for the assertions.
  return response.result ?? { isError: true, content: [{ text: '{}' }] };
}

async function live(ctx: McpContext, args: Record<string, unknown>) {
  const result = await call(ctx, 'tools/call', { name: 'live', arguments: args });
  const raw = result.content?.[0]?.text ?? '{}';
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    body = { message: raw };
  }
  return { isError: result.isError === true, body };
}

describe('local MCP live tool', () => {
  it('is not listed, and nothing listens, unless the server is started with --live', async () => {
    const plain = context(false);
    const listed = await call(plain, 'tools/list');
    expect(listed.tools?.map((tool) => tool.name)).not.toContain('live');
    expect(LOCAL_TOOLS.map((tool) => tool.name)).not.toContain('live');
    const refused = await call(plain, 'tools/call', {
      name: 'live',
      arguments: { action: 'start' },
    });
    expect(refused.isError).toBe(true);
  });

  it('adds one compact tool and one instruction line with --live', async () => {
    const ctx = context(true);
    const tools = (await call(ctx, 'tools/list')).tools ?? [];
    expect(tools.at(-1)?.name).toBe('live');
    // The whole definition stays small: it is read at the start of every session.
    expect(JSON.stringify(tools.at(-1)).length).toBeLessThan(1600);
    const init = await call(ctx, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 't', version: '1' },
    });
    expect(init.instructions).toContain('live start');
  });

  it('declines live:false without starting a listener', async () => {
    const ctx = context(true);
    let started = false;
    const host = defined(ctx.live);
    ctx.live = {
      server: () => {
        started = true;
        return host.server();
      },
      close: host.close,
    };
    const outcome = await live(ctx, { action: 'start', live: false });
    expect(outcome.body).toMatchObject({ live: false, source: 'request' });
    expect(outcome.body.previewUrl).toBeUndefined();
    expect(started).toBe(false);
  });

  it('runs start, three updates, snapshot and finish to a verified file', async () => {
    const ctx = context(true);
    const start = await live(ctx, {
      action: 'start',
      title: 'Agent page',
      theme: 'swiss-clean',
      idempotencyKey: 'job',
    });
    expect(start.isError).toBe(false);
    const sessionId = start.body.sessionId as string;
    expect(String(start.body.previewUrl)).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/live\//u);
    // The preview shell is reachable before any content exists.
    const shell = await fetch(String(start.body.previewUrl).split('#')[0] ?? '');
    expect(shell.status).toBe(200);

    let revision = 0;
    for (const id of ['one', 'two', 'three']) {
      const update = await live(ctx, {
        action: 'update',
        sessionId,
        baseRevision: revision,
        ops: [{ op: 'add', path: '/blocks/-', value: { type: 'text', id, text: `Block ${id}` } }],
        idempotencyKey: id,
      });
      expect(update.isError).toBe(false);
      revision = update.body.revision as number;
    }
    expect(revision).toBe(3);
    const stale = await live(ctx, {
      action: 'update',
      sessionId,
      baseRevision: 1,
      ops: [],
      idempotencyKey: 'x',
    });
    expect(stale).toMatchObject({ isError: true, body: { code: 'LIVE_CONFLICT', revision: 3 } });

    const snapshot = await live(ctx, { action: 'snapshot', sessionId });
    const finish = await live(ctx, { action: 'finish', sessionId, out: 'page.html' });
    expect(finish.body).toMatchObject({
      ok: true,
      status: 'completed',
      stored: { verified: true },
    });
    const written = readFileSync(join(ctx.cwd, 'page.html'), 'utf8');
    expect(written).toBe(compile(snapshot.body.spec).html);
    expect(finish.body.hash).toBe(compile(snapshot.body.spec).hash);
    // The final page is ordinary offline output: nothing live in it.
    expect(written).not.toContain('/v1/live/');
    expect(written).not.toContain('EventSource');
  });

  it('refuses a finish target that is not HTML', async () => {
    const ctx = context(true);
    const start = await live(ctx, { action: 'start' });
    const outcome = await live(ctx, {
      action: 'finish',
      sessionId: start.body.sessionId,
      out: 'notes.md',
    });
    expect(outcome.isError).toBe(true);
  });
});

describe('ak-render mcp --port', () => {
  it('is refused without --live, so a port is never opened by accident', async () => {
    const { run } = await import('../../src/cli.js');
    const errors: string[] = [];
    const code = await run(['mcp', '--port', '4555'], {
      stdout: () => {},
      stderr: (text: string) => errors.push(text),
    } as never);
    expect(code).toBe(2);
    expect(errors.join('')).toContain('--live');
  });
});
