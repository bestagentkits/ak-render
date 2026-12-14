import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkNodes,
  checkOutputBytes,
  checkRequestBytes,
  DEFAULT_SHARE_RETENTION_DAYS,
  MAX_SHARE_RETENTION_DAYS,
  retentionDays,
} from '../../apps/cloud/src/config.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { cachedDigests } from '../../apps/cloud/src/principal-cache.js';
import { purgeExpiredShares } from '../../apps/cloud/src/share.js';
import { browserRunBody } from '../../src/export/cloud-export.js';
import { compile, VERSION } from '../../src/index.js';
import {
  activeEntitlements,
  ENTITLEMENTS_ORIGIN,
  harness,
  limiterKeys,
  post,
  SPEC,
  stubEntitlements,
  TOKEN,
  YAML_SPEC,
} from './support/cloud-worker-harness.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('cloud renderer: parity with local compilation', () => {
  it('returns byte-identical HTML to a local compile for the same spec and version', async () => {
    const { env } = harness();
    const response = await handleRequest(post('/v1/render', { spec: SPEC }), env);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toBe(compile(SPEC).html);
    expect(response.headers.get('content-type')).toContain('text/html');
  });

  it('compiles YAML through the same path', async () => {
    const { env } = harness();
    const response = await handleRequest(
      new Request('https://render.example.test/v1/render', {
        method: 'POST',
        headers: { 'content-type': 'application/yaml', authorization: `Bearer ${TOKEN}` },
        body: YAML_SPEC,
      }),
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(compile(YAML_SPEC).html);
  });

  it('reports the same compiler version locally and in the cloud', async () => {
    const { env } = harness();
    const response = await handleRequest(post('/v1/render', { spec: SPEC }), env);
    expect(response.status).toBe(200);
    // /v1/render returns the artifact itself, so the compiler version is the one
    // stamped into the document. Comparing it with the local VERSION asserts the
    // real contract, where a pinned literal breaks on every version bump.
    const html = await response.text();
    expect(html).toContain(`@bestagentkits/render ${VERSION}`);
  });
});

describe('cloud renderer: authorization', () => {
  it('rejects a request without a bearer', async () => {
    const { env } = harness();
    const response = await handleRequest(post('/v1/render', { spec: SPEC }, null), env);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('refuses every scoped route to an inactive entitlement', async () => {
    const { env } = harness({ entitlements: { ...activeEntitlements(), status: 'inactive' } });
    for (const path of ['/v1/render', '/v1/share', '/v1/pdf']) {
      const response = await handleRequest(post(path, { spec: SPEC }), env);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'ENTITLEMENT_INACTIVE' });
    }
  });

  it('refuses render and share to an active account with no active kit or app grant', async () => {
    const { env } = harness({
      entitlements: {
        ...activeEntitlements(),
        entitlements: { agentkitApp: false, kits: { engineer: false } },
      },
    });
    const render = await handleRequest(post('/v1/render', { spec: SPEC }), env);
    expect(render.status).toBe(403);
    expect(await render.json()).toMatchObject({ code: 'FORBIDDEN' });
    const share = await handleRequest(post('/v1/share', { spec: SPEC }), env);
    expect(share.status).toBe(403);
  });

  it('forwards the bearer only to the canonical entitlements endpoint', async () => {
    const { env, fetchMock } = harness();
    await handleRequest(post('/v1/render', { spec: SPEC }), env);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${ENTITLEMENTS_ORIGIN}/api/agentkit/entitlements`);
    expect(init.method).toBe('GET');
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(init.redirect).toBe('manual');
  });

  it('fails closed when the entitlements endpoint is unreachable', async () => {
    const { env } = harness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    const response = await handleRequest(post('/v1/render', { spec: SPEC }), env);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'ENTITLEMENTS_UNREACHABLE' });
  });

  it('fails closed when the entitlements answer is malformed', async () => {
    const { env } = harness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not json', { status: 200 })),
    );
    const response = await handleRequest(post('/v1/render', { spec: SPEC }), env);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'ENTITLEMENTS_MALFORMED' });
  });

  it('never persists the bearer token', async () => {
    const { env, r2, limits } = harness();
    await handleRequest(post('/v1/render', { spec: SPEC }), env);
    const shared = await handleRequest(post('/v1/share', { spec: SPEC }), env);
    expect(shared.status).toBe(201);
    expect(r2.values.join('\n')).not.toContain(TOKEN);
    expect(limiterKeys(limits).join('\n')).not.toContain(TOKEN);
    // The principal cache holds a SHA-256 digest of the bearer, never the bearer.
    expect(cachedDigests()).toHaveLength(1);
    expect(cachedDigests()[0]).toMatch(/^[0-9a-f]{64}$/u);
    expect(cachedDigests().join('\n')).not.toContain(TOKEN);
    for (const entry of r2.objects.values()) {
      expect(JSON.stringify(entry.customMetadata ?? {})).not.toContain(TOKEN);
    }
  });
});

describe('cloud renderer: budgets and rate limits', () => {
  it('rejects an oversized request body before compiling', async () => {
    const { env } = harness();
    const huge = `{"spec":"${'x'.repeat(1024 * 1024 + 16)}"}`;
    const response = await handleRequest(
      new Request('https://render.example.test/v1/render', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: huge,
      }),
      env,
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: 'BUDGET_EXCEEDED' });
  });

  it('rate limits per subject and route', async () => {
    // A one-call allowance reaches the limit without compiling sixty pages.
    const { env, limits } = harness({ limits: { render: 1 } });
    const first = await handleRequest(post('/v1/render', { spec: SPEC }), env);
    expect(first.status).toBe(200);
    expect([...limits.render.counts.keys()]).toEqual(['user-1']);
    const limited = await handleRequest(post('/v1/render', { spec: SPEC }), env);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: 'RATE_LIMITED' });
    // Another route class keeps its own allowance.
    expect((await handleRequest(post('/v1/share', { spec: SPEC }), env)).status).toBe(201);
    // Another subject keeps its own allowance.
    stubEntitlements(activeEntitlements('user-2'));
    expect((await handleRequest(post('/v1/render', { spec: SPEC }, 'other'), env)).status).toBe(
      200,
    );
  });

  it('fails closed with RATE_LIMITER_UNAVAILABLE, not RATE_LIMITED, when the limiter faults', async () => {
    const { env, limits } = harness();
    limits.render.fault = new Error('rate limiter internal detail');
    const response = await handleRequest(post('/v1/render', { spec: SPEC }), env);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBeNull();
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({
      code: 'RATE_LIMITER_UNAVAILABLE',
      failure: 'RATE_LIMITER_UNAVAILABLE',
      phase: 'rate-limit',
      retryable: true,
    });
    expect(body).not.toContain('internal detail');
  });

  it('fails closed when a limiter binding is missing, and says retrying cannot help', async () => {
    const { env } = harness();
    delete (env as Partial<typeof env>).RATE_LIMIT_EXPORT;
    const response = await handleRequest(post('/v1/pdf', { spec: SPEC }), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: 'RATE_LIMITER_UNAVAILABLE',
      retryable: false,
    });
  });

  it('keeps app budgets well below the platform limits', () => {
    expect(checkRequestBytes(1024)).toBeUndefined();
    expect(checkRequestBytes(2 * 1024 * 1024)).toMatchObject({ budget: 'request-bytes' });
    expect(checkOutputBytes(1024)).toBeUndefined();
    expect(checkOutputBytes(3 * 1024 * 1024)).toMatchObject({ budget: 'output-bytes' });
    expect(checkNodes(10)).toBeUndefined();
    expect(checkNodes(2_001)).toMatchObject({ budget: 'nodes', limit: 2000 });
  });
});

describe('cloud renderer: storage policy', () => {
  it('does not store a render response', async () => {
    const { env, r2 } = harness();
    const response = await handleRequest(post('/v1/render', { spec: SPEC }), env);
    expect(response.status).toBe(200);
    expect(r2.objects.size).toBe(0);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('stores a share only when one is explicitly created', async () => {
    const { env, r2 } = harness();
    const response = await handleRequest(post('/v1/share', { spec: SPEC }), env);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { id: string; url: string; expiresAt: string };
    expect(body.url).toBe(`/v1/share/${body.id}`);
    expect(r2.objects.size).toBe(1);
    const [entry] = [...r2.objects.values()];
    expect(entry?.value).toBe(compile(SPEC).html);
    expect(entry?.customMetadata?.['owner']).toBe('user-1');
  });

  it('sends no content anywhere except the entitlements endpoint', async () => {
    const { env, fetchMock } = harness();
    await handleRequest(post('/v1/render', { spec: SPEC }), env);
    await handleRequest(post('/v1/share', { spec: SPEC }), env);
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => url.startsWith(ENTITLEMENTS_ORIGIN))).toBe(true);
    // Nothing in the outbound call carries page content.
    for (const call of fetchMock.mock.calls) {
      expect(JSON.stringify(call[1] ?? {})).not.toContain('Cloud parity');
    }
  });
});

describe('cloud renderer: shares', () => {
  it('serves a valid share without a bearer and with the artifact intact', async () => {
    const { env } = harness();
    const created = await handleRequest(post('/v1/share', { spec: SPEC }), env);
    const { id } = (await created.json()) as { id: string };
    const preview = await handleRequest(
      new Request(`https://render.example.test/v1/share/${id}`, { method: 'GET' }),
      env,
    );
    expect(preview.status).toBe(200);
    expect(preview.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await preview.text()).toBe(compile(SPEC).html);
  });

  it('stops serving a share once it expires', async () => {
    const { env } = harness();
    const created = await handleRequest(post('/v1/share', { spec: SPEC }), env);
    const { id } = (await created.json()) as { id: string };
    const later = new Date(Date.now() + (DEFAULT_SHARE_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000);
    const preview = await handleRequest(
      new Request(`https://render.example.test/v1/share/${id}`, { method: 'GET' }),
      env,
      later,
    );
    expect(preview.status).toBe(410);
    expect(await preview.json()).toMatchObject({ code: 'EXPIRED' });
  });

  it('refuses a share id that is not an opaque id', async () => {
    const { env } = harness();
    const preview = await handleRequest(
      new Request('https://render.example.test/v1/share/..%2Fsecret', { method: 'GET' }),
      env,
    );
    expect(preview.status).toBe(404);
  });

  it('lets only the owner revoke, and revoking stops resolution', async () => {
    const { env } = harness();
    const created = await handleRequest(post('/v1/share', { spec: SPEC }), env);
    const { id } = (await created.json()) as { id: string };

    // A different valid principal cannot revoke someone else's share.
    stubEntitlements(activeEntitlements('user-2'));
    const denied = await handleRequest(
      new Request(`https://render.example.test/v1/share/${id}`, {
        method: 'DELETE',
        headers: { authorization: 'Bearer other' },
      }),
      env,
    );
    expect(denied.status).toBe(403);

    // The owner can.
    stubEntitlements(activeEntitlements('user-1'));
    const revoked = await handleRequest(
      new Request(`https://render.example.test/v1/share/${id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
      env,
    );
    expect(revoked.status).toBe(200);

    const after = await handleRequest(
      new Request(`https://render.example.test/v1/share/${id}`, { method: 'GET' }),
      env,
    );
    expect(after.status).toBe(404);
  });

  it('sweeps expired shares', async () => {
    const { env, r2 } = harness();
    await handleRequest(post('/v1/share', { spec: SPEC }), env);
    expect(r2.objects.size).toBe(1);
    const removed = await purgeExpiredShares(
      env,
      new Date(Date.now() + (DEFAULT_SHARE_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000),
    );
    expect(removed).toBe(1);
    expect(r2.objects.size).toBe(0);
  });

  it('defaults retention conservatively and caps a configuration that asks for more', () => {
    expect(retentionDays({})).toBe(DEFAULT_SHARE_RETENTION_DAYS);
    expect(DEFAULT_SHARE_RETENTION_DAYS).toBe(30);
    expect(retentionDays({ SHARE_RETENTION_DAYS: '7' })).toBe(7);
    expect(retentionDays({ SHARE_RETENTION_DAYS: '9999' })).toBe(MAX_SHARE_RETENTION_DAYS);
    expect(retentionDays({ SHARE_RETENTION_DAYS: 'nonsense' })).toBe(DEFAULT_SHARE_RETENTION_DAYS);
  });
});

describe('cloud renderer: export', () => {
  it('answers 501 when the deployment has no browser binding', async () => {
    const { env, browserCalls } = harness();
    const response = await handleRequest(post('/v1/screenshot', { spec: SPEC }), env);
    expect(response.status).toBe(501);
    expect(await response.json()).toMatchObject({ code: 'EXPORT_UNAVAILABLE' });
    expect(browserCalls).toEqual([]);
  });

  it('routes export through the browser binding only', async () => {
    const { env, browserCalls, fetchMock } = harness({ browser: true });
    const response = await handleRequest(post('/v1/pdf', { spec: SPEC }), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(browserCalls.map((call) => call.action)).toEqual(['pdf']);
    // The global fetch is used for entitlements only, never for export.
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.every((url) => url.startsWith(ENTITLEMENTS_ORIGIN))).toBe(true);
  });

  it('hands Browser Run the compiled HTML inline, never a URL to fetch', async () => {
    const { env, browserCalls } = harness({ browser: true });
    const response = await handleRequest(post('/v1/screenshot', { spec: SPEC }), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    const [call] = browserCalls;
    expect(call?.action).toBe('screenshot');
    // The compiled page itself, pinned to high quality (and ready-gated when it has scenes).
    expect(call?.options['html']).toBe(browserRunBody(compile(SPEC).html, 'png')['html']);
    expect(String(call?.options['html'])).toContain(compile(SPEC).html.slice(-200));
    expect(call?.options['url']).toBeUndefined();
  });

  it('reports a failing browser binding as EXPORT_FAILED', async () => {
    const { env } = harness();
    env.BROWSER = {
      quickAction: async () => new Response('busy', { status: 503 }),
    };
    const response = await handleRequest(post('/v1/pdf', { spec: SPEC }), env);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'EXPORT_FAILED' });
  });

  it('never sends page content to a non-browser destination', async () => {
    const { env, fetchMock } = harness({ browser: true });
    await handleRequest(post('/v1/screenshot', { spec: SPEC }), env);
    for (const call of fetchMock.mock.calls) {
      expect(JSON.stringify(call[1] ?? {})).not.toContain('<html');
    }
  });
});

describe('cloud renderer: routing', () => {
  it('404s an unknown route', async () => {
    const { env } = harness();
    const response = await handleRequest(
      new Request('https://render.example.test/v1/unknown', { method: 'POST' }),
      env,
    );
    expect(response.status).toBe(404);
  });

  it('rejects a malformed body', async () => {
    const { env } = harness();
    const response = await handleRequest(
      new Request('https://render.example.test/v1/render', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: '{not json',
      }),
      env,
    );
    expect(response.status).toBe(400);
  });

  it('reports a spec error without leaking internals', async () => {
    const { env } = harness();
    const response = await handleRequest(
      post('/v1/render', {
        spec: { version: 1, meta: { title: 'x' }, blocks: [{ type: 'nope' }] },
      }),
      env,
    );
    expect(response.status).toBe(422);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('SPEC_UNKNOWN_BLOCK');
  });
});
