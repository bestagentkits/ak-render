import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_NODES, MAX_OUTPUT_BYTES } from '../../apps/cloud/src/config.js';
import {
  FAILURE_CLASSES,
  FAILURE_CODES,
  RATE_LIMIT_RETRY_AFTER_MS,
} from '../../apps/cloud/src/failure.js';
import { classify } from '../../apps/cloud/src/failure-classify.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { harness, ORIGIN, post, SPEC, TOKEN } from './support/cloud-worker-harness.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ENVELOPE_KEYS = [
  'code',
  'message',
  'failure',
  'phase',
  'retryable',
  'requestId',
  'remediation',
  'buildSha',
];

/** Capture the redacted server-side failure events. */
function captureEvents(): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    events.push(JSON.parse(String(line)) as Record<string, unknown>);
  });
  return events;
}

/** A spec whose text is recognisable, to prove it never reaches a log line. */
const MARKED_SPEC = {
  ...SPEC,
  meta: { title: 'secret-marker-title' },
  blocks: [{ type: 'hero', title: 'secret-marker-title' }, { type: 'no-such-block' }],
};

async function restFailure(request: Request, env = harness().env) {
  const response = await handleRequest(request, env);
  const text = await response.text();
  return { response, text, body: JSON.parse(text) as Record<string, unknown> };
}

async function mcpTool(env: ReturnType<typeof harness>['env'], args: Record<string, unknown>) {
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
        params: { name: 'render', arguments: args },
      }),
    }),
    env,
  );
  const body = (await response.json()) as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  const text = body.result.content[0]?.text ?? '';
  return {
    isError: body.result.isError,
    text,
    payload: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('failure envelope: taxonomy', () => {
  it('gives every public class a phase, a retry policy and a remediation', () => {
    for (const code of FAILURE_CODES) {
      const policy = FAILURE_CLASSES[code];
      expect(policy.remediation.length).toBeGreaterThan(0);
      expect(policy.remediation.length).toBeLessThan(200);
      expect(typeof policy.retryable).toBe('boolean');
    }
  });

  it('splits budget failures into request and output classes', () => {
    const request = classify({
      status: 413,
      code: 'BUDGET_EXCEEDED',
      message: 'm',
      details: [{ budget: 'request-bytes', limit: 1, actual: 2 }],
    });
    expect(request.failure).toBe('REQUEST_TOO_LARGE');
    for (const violation of [
      { budget: 'output-bytes', limit: MAX_OUTPUT_BYTES, actual: MAX_OUTPUT_BYTES + 1 },
      { budget: 'nodes', limit: MAX_NODES, actual: MAX_NODES + 1 },
    ]) {
      const output = classify({
        status: 413,
        code: 'BUDGET_EXCEEDED',
        message: 'm',
        details: [violation],
      });
      expect(output).toMatchObject({ code: 'BUDGET_EXCEEDED', failure: 'OUTPUT_TOO_LARGE' });
    }
  });

  it('maps upstream auth faults apart from a rejected credential', () => {
    expect(classify({ status: 502, code: 'ENTITLEMENTS_UNREACHABLE', message: 'm' }).failure).toBe(
      'AUTH_UNAVAILABLE',
    );
    expect(classify({ status: 403, code: 'ENTITLEMENT_INACTIVE', message: 'm' }).failure).toBe(
      'FORBIDDEN',
    );
    expect(classify({ status: 401, code: 'UNAUTHENTICATED', message: 'm' }).failure).toBe(
      'UNAUTHENTICATED',
    );
  });
});

describe('failure envelope: REST', () => {
  it('reports a genuine quota hit with a known wait and Retry-After', async () => {
    const { env } = harness({ limits: { share: 0 } });
    const { response, body } = await restFailure(post('/v1/share', { spec: SPEC }), env);
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe(String(RATE_LIMIT_RETRY_AFTER_MS / 1000));
    expect(body).toMatchObject({
      code: 'RATE_LIMITED',
      failure: 'RATE_LIMITED',
      phase: 'rate-limit',
      retryable: true,
      retryAfterMs: RATE_LIMIT_RETRY_AFTER_MS,
    });
  });

  it('refuses when the bearer-check limiter faults, without calling it quota', async () => {
    const { env, limits, fetchMock } = harness();
    limits['auth-ip'].fault = new Error('internal detail');
    const { response, body, text } = await restFailure(post('/v1/render', { spec: SPEC }), env);
    expect(response.status).toBe(503);
    expect(body).toMatchObject({ code: 'RATE_LIMITER_UNAVAILABLE', phase: 'rate-limit' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text).not.toContain('internal detail');
  });

  it('answers a storage outage on share with STORAGE_UNAVAILABLE and no share fields', async () => {
    const events = captureEvents();
    const { env, r2 } = harness();
    r2.put = async () => {
      throw new Error('R2 bucket ak-render-shares put share/abc: internal detail');
    };
    const { response, body, text } = await restFailure(post('/v1/share', { spec: SPEC }), env);
    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
      failure: 'STORAGE_UNAVAILABLE',
      phase: 'storage',
      retryable: true,
    });
    for (const key of ['id', 'url', 'expiresAt']) expect(body).not.toHaveProperty(key);
    expect(text).not.toMatch(/internal detail|ak-render-shares|share\//u);
    // One event, keyed by the answer's requestId, naming the stage only.
    expect(events).toEqual([
      expect.objectContaining({
        event: 'ak-render.failure',
        requestId: body['requestId'],
        operation: 'POST /v1/share',
        failure: 'STORAGE_UNAVAILABLE',
        internal: 'storage:put:Error',
      }),
    ]);
    expect(JSON.stringify(events)).not.toMatch(/internal detail|ak-render-shares/u);
  });

  it('classifies a bad spec as SPEC_INVALID and keeps its code and path', async () => {
    const events = captureEvents();
    const { response, body, text } = await restFailure(post('/v1/render', { spec: MARKED_SPEC }));
    expect(response.status).toBe(422);
    expect(body).toMatchObject({
      code: 'SPEC_UNKNOWN_BLOCK',
      failure: 'SPEC_INVALID',
      phase: 'compile',
    });
    expect(body['details']).toBeDefined();
    expect(response.headers.get('x-request-id')).toBe(body['requestId']);
    // The answer and the event never carry the bearer, the subject or spec text.
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('user-1');
    const logged = JSON.stringify(events);
    expect(logged).not.toContain('secret-marker-title');
    expect(logged).not.toContain('no-such-block');
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain('user-1');
  });

  it('reports a spec for a newer contract as CONTRACT_MISMATCH', async () => {
    const { response, body } = await restFailure(
      post('/v1/render', { spec: { ...SPEC, version: 99 } }),
    );
    expect(response.status).toBe(422);
    expect(body).toMatchObject({ failure: 'CONTRACT_MISMATCH', retryable: false });
  });

  it('reports an oversized body as REQUEST_TOO_LARGE, keeping BUDGET_EXCEEDED', async () => {
    const huge = `{"spec":"${'x'.repeat(1024 * 1024 + 16)}"}`;
    const { response, body } = await restFailure(
      new Request(`${ORIGIN}/v1/render`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: huge,
      }),
    );
    expect(response.status).toBe(413);
    expect(body).toMatchObject({ code: 'BUDGET_EXCEEDED', failure: 'REQUEST_TOO_LARGE' });
  });

  it('answers an invalid bearer with UNAUTHENTICATED and its challenge', async () => {
    const { env } = harness({ entitlements: { status: 'inactive' }, status: 401 });
    const { response, body } = await restFailure(
      post('/v1/render', { spec: SPEC }, 'expired'),
      env,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('invalid_token');
    expect(body).toMatchObject({
      code: 'UNAUTHENTICATED',
      failure: 'UNAUTHENTICATED',
      phase: 'auth',
    });
  });

  it('puts the deployed build on every failure', async () => {
    const { env } = harness({ limits: { render: 0 } });
    env.BUILD_SHA = 'abc1234';
    const { body } = await restFailure(post('/v1/render', { spec: SPEC }), env);
    for (const key of ENVELOPE_KEYS) expect(body).toHaveProperty(key);
    expect(body['buildSha']).toBe('abc1234');
  });

  it('leaves a successful share unchanged', async () => {
    const response = await handleRequest(post('/v1/share', { spec: SPEC }), harness().env);
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'id', 'url']);
  });
});

describe('failure envelope: MCP', () => {
  it('fails a shared render on a storage outage without a URL, expiry or shared flag', async () => {
    const events = captureEvents();
    const { env, r2 } = harness();
    r2.put = async () => {
      throw new Error('internal detail');
    };
    const { isError, payload } = await mcpTool(env, { spec: SPEC, share: true });
    expect(isError).toBe(true);
    expect(payload).toMatchObject({ failure: 'STORAGE_UNAVAILABLE', phase: 'storage' });
    for (const key of ['artifactUrl', 'expiresAt', 'shared'])
      expect(payload).not.toHaveProperty(key);
    expect(events[0]).toMatchObject({
      surface: 'mcp',
      operation: 'render',
      requestId: payload['requestId'],
    });
  });

  it('carries the same envelope as REST for a quota hit', async () => {
    const { env } = harness({ limits: { render: 0 } });
    const { payload } = await mcpTool(env, { spec: SPEC });
    for (const key of ENVELOPE_KEYS) expect(payload).toHaveProperty(key);
    expect(payload).toMatchObject({
      failure: 'RATE_LIMITED',
      retryAfterMs: RATE_LIMIT_RETRY_AFTER_MS,
    });
  });

  it('keeps a compile error actionable', async () => {
    const { payload } = await mcpTool(harness().env, { spec: MARKED_SPEC });
    expect(payload).toMatchObject({ code: 'SPEC_UNKNOWN_BLOCK', failure: 'SPEC_INVALID' });
  });

  it('answers a successful render without failure fields', async () => {
    const { isError, payload } = await mcpTool(harness().env, { spec: SPEC, share: true });
    expect(isError).toBeFalsy();
    expect(payload).toMatchObject({ shared: true });
    expect(payload).not.toHaveProperty('failure');
  });
});
