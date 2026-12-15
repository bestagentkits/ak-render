import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { auditUi } from '../../src/audit/ui-audit.js';
import { harness, ORIGIN, SPEC, TOKEN } from './support/cloud-worker-harness.js';

// Wrap the audit core so the test sees exactly what the Worker hands it, while
// the real audit still runs.
vi.mock('../../src/audit/ui-audit.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/audit/ui-audit.js')>();
  return { ...actual, auditUi: vi.fn(actual.auditUi) };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(auditUi).mockClear();
});

async function callAuditUi(
  env: Parameters<typeof handleRequest>[1],
  args: Record<string, unknown>,
): Promise<void> {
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
    env,
  );
  await response.json();
}

describe('remote audit-ui: options forwarded to the audit core', () => {
  it('forwards only the allowlisted options, never a filesystem path', async () => {
    const { env } = harness();
    env.BROWSER = {
      quickAction: async () => new Response(null, { status: 501 }),
      // No session starts; the options are captured before the launch.
      fetch: async () => new Response('browser limit reached', { status: 429 }),
    };
    await callAuditUi(env, {
      spec: SPEC,
      preset: 'publication',
      rubric: 'editorial',
      theme: 'midnight',
      timeoutMs: 5_000,
      // Not in the schema: an unknown argument must never reach the core.
      baseDir: '/',
      evidenceDir: '/tmp',
      executablePath: '/usr/bin/chromium',
    });
    const calls = vi.mocked(auditUi).mock.calls;
    expect(calls).toHaveLength(1);
    const options = (calls[0]?.[1] ?? {}) as Record<string, unknown>;
    expect(Object.keys(options).sort()).toEqual([
      'launch',
      'preset',
      'rubric',
      'theme',
      'timeoutMs',
    ]);
    expect(options).toMatchObject({
      preset: 'publication',
      rubric: 'editorial',
      theme: 'midnight',
      timeoutMs: 5_000,
    });
    for (const key of ['baseDir', 'evidenceDir', 'executablePath']) {
      expect(options).not.toHaveProperty(key);
    }
  });

  it('leaves rubric, theme and budget out when the caller gives none', async () => {
    const { env } = harness();
    env.BROWSER = {
      quickAction: async () => new Response(null, { status: 501 }),
      fetch: async () => new Response('browser limit reached', { status: 429 }),
    };
    await callAuditUi(env, { spec: SPEC, preset: 'publication' });
    const options = (vi.mocked(auditUi).mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
    expect(Object.keys(options).sort()).toEqual(['launch', 'preset']);
  });

  it('forwards only the QGP invocation layer and the remote site: no grant, vision or path', async () => {
    const { env } = harness();
    env.BROWSER = {
      quickAction: async () => new Response(null, { status: 501 }),
      fetch: async () => new Response('browser limit reached', { status: 429 }),
    };
    await callAuditUi(env, { spec: SPEC, preset: 'publication', qgp: 'enforce' });
    const options = (vi.mocked(auditUi).mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
    expect(Object.keys(options).sort()).toEqual(['launch', 'preset', 'qgp']);
    expect(options.qgp).toEqual({ invocation: 'enforce', site: 'remote', projectFloor: true });
  });
});
