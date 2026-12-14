import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeOperation } from '../../apps/cloud/src/failure-classify.js';
import worker, { handleRequest } from '../../apps/cloud/src/index.js';
import { MISSING_LIMITER_REMEDIATION } from '../../apps/cloud/src/rate-limit.js';
import { harness, ORIGIN, post, SPEC, TOKEN } from './support/cloud-worker-harness.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Env = ReturnType<typeof harness>['env'];

/** Capture the redacted server-side failure events. */
function captureEvents(): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    events.push(JSON.parse(String(line)) as Record<string, unknown>);
  });
  return events;
}

let nextId = 1;

function mcpRequest(name: string, args: Record<string, unknown>, token: string | null): Request {
  return new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: nextId++,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
}

async function tool(env: Env, name: string, args: Record<string, unknown>) {
  const response = await handleRequest(mcpRequest(name, args, TOKEN), env);
  const body = (await response.json()) as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  return JSON.parse(body.result.content[0]?.text ?? '{}') as Record<string, unknown>;
}

describe('failure events name the route pattern, never an id', () => {
  it('maps every served id-bearing route to its pattern and unrouted paths to other', () => {
    expect(routeOperation('GET', '/v1/share/abc')).toBe('GET /v1/share/:id');
    expect(routeOperation('GET', '/v1/artifact/abc')).toBe('GET /v1/artifact/:id');
    expect(routeOperation('GET', '/v1/download/share/abc/html')).toBe(
      'GET /v1/download/:kind/:id/:format',
    );
    expect(routeOperation('POST', '/v1/render')).toBe('POST /v1/render');
    expect(routeOperation('GET', '/v1/secret-thing/abc')).toBe('GET other');
    expect(routeOperation('GET', '/v1/share/abc/extra')).toBe('GET other');
  });

  it('keeps share, artifact and download ids out of the event when R2 get throws', async () => {
    const { env, r2 } = harness();
    const rendered = await tool(env, 'render', { spec: SPEC, share: true });
    const shareUrl = rendered['artifactUrl'] as string;
    const artifactUrl = (await tool(env, 'render', { spec: SPEC }))['artifactUrl'] as string;
    const exported = await tool(env, 'artifact-export', { artifact: artifactUrl });
    const downloadUrl = (exported['downloads'] as Record<string, string>)['html'] as string;
    const ids = [shareUrl, artifactUrl].map((url) => url.split('/').at(-1) as string);
    expect(downloadUrl).toContain(ids[1]);

    const events = captureEvents();
    const fault = async () => {
      throw new Error('R2 get failed for a stored key');
    };
    r2.get = fault;
    r2.head = fault;
    const cases: [string, string][] = [
      [shareUrl, 'GET /v1/share/:id'],
      [artifactUrl, 'GET /v1/artifact/:id'],
      [downloadUrl, 'GET /v1/download/:kind/:id/:format'],
    ];
    for (const [url, operation] of cases) {
      const response = await worker.fetch(new Request(url), env);
      expect(response.status).toBe(500);
      const body = (await response.json()) as Record<string, unknown>;
      expect(events.at(-1)).toMatchObject({ operation, requestId: body['requestId'] });
    }
    expect(events).toHaveLength(3);
    const logged = JSON.stringify(events);
    for (const id of ids) expect(logged).not.toContain(id);
    // No storage key (`share/<id>`, `artifact/<id>`): only the `:id` placeholder.
    expect(logged).not.toMatch(/(?:share|artifact)\/(?!:id)|R2 get failed/u);
  });
});

describe('CONTRACT_MISMATCH only for a newer integer version', () => {
  it('REST: version 99 is a contract mismatch; malformed versions are invalid specs', async () => {
    const cases: [unknown, string][] = [
      [99, 'CONTRACT_MISMATCH'],
      ['abc', 'SPEC_INVALID'],
      [-1, 'SPEC_INVALID'],
      [1.5, 'SPEC_INVALID'],
    ];
    for (const [version, failure] of cases) {
      const response = await handleRequest(
        post('/v1/render', { spec: { ...SPEC, version } }),
        harness().env,
      );
      expect(response.status).toBe(422);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body, `version ${String(version)}`).toMatchObject({ failure, phase: 'compile' });
    }
  });

  it('MCP: version 99 is a contract mismatch; malformed versions are invalid specs', async () => {
    for (const [version, failure] of [
      [99, 'CONTRACT_MISMATCH'],
      ['abc', 'SPEC_INVALID'],
      [-1, 'SPEC_INVALID'],
      [1.5, 'SPEC_INVALID'],
    ] as const) {
      const payload = await tool(harness().env, 'render', { spec: { ...SPEC, version } });
      expect(payload, `version ${String(version)}`).toMatchObject({ failure });
      if (failure === 'SPEC_INVALID')
        expect(String(payload['remediation'])).not.toContain('/v1/version');
    }
  });

  it('MCP: tools other than render class the same spec the same way', async () => {
    for (const name of ['audit-ui'] as const) {
      for (const [version, failure] of [
        [99, 'CONTRACT_MISMATCH'],
        ['abc', 'SPEC_INVALID'],
      ] as const) {
        const events = captureEvents();
        const payload = await tool(harness().env, name, { spec: { ...SPEC, version } });
        expect(payload, `${name} version ${String(version)}`).toMatchObject({ failure });
        expect(events.at(-1), `${name} version ${String(version)}`).toMatchObject({ failure });
        vi.restoreAllMocks();
      }
    }
  });
});

describe('a rejected MCP bearer is traceable', () => {
  it('sends x-request-id and logs exactly one redacted event under it', async () => {
    const { env } = harness({ entitlements: { status: 'inactive' }, status: 401 });
    const events = captureEvents();
    const response = await handleRequest(
      mcpRequest('render', { spec: SPEC }, 'wrong-token-value'),
      env,
    );
    expect(response.status).toBe(401);
    const requestId = response.headers.get('x-request-id');
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/u);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ jsonrpc: '2.0', error: expect.any(Object) });
    expect(events).toEqual([
      expect.objectContaining({
        event: 'ak-render.failure',
        requestId,
        surface: 'mcp',
        failure: 'UNAUTHENTICATED',
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain('wrong-token-value');
  });
});

describe('rate limiter remediation follows the reason', () => {
  it('never tells a caller to retry a missing binding, but does for a thrown call', async () => {
    const missing = harness();
    delete (missing.env as Partial<Env>).RATE_LIMIT_RENDER;
    const refused = await handleRequest(post('/v1/render', { spec: SPEC }), missing.env);
    expect(refused.status).toBe(503);
    const body = (await refused.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ code: 'RATE_LIMITER_UNAVAILABLE', retryable: false });
    expect(body['remediation']).toBe(MISSING_LIMITER_REMEDIATION);
    expect(String(body['remediation'])).not.toMatch(/retry/iu);

    const thrown = harness();
    thrown.limits.render.fault = new Error('limiter fault');
    const faulted = await handleRequest(post('/v1/render', { spec: SPEC }), thrown.env);
    const faultBody = (await faulted.json()) as Record<string, unknown>;
    expect(faultBody).toMatchObject({ code: 'RATE_LIMITER_UNAVAILABLE', retryable: true });
    expect(String(faultBody['remediation'])).toMatch(/Retry later/u);
  });
});
