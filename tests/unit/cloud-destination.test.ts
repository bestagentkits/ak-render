import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { destinationsOf } from '../../apps/cloud/src/destinations.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { compile } from '../../src/render/render.js';
import {
  activeEntitlements,
  FakeR2,
  harness,
  ORIGIN,
  SPEC,
  stubEntitlements,
  TOKEN,
} from './support/cloud-worker-harness.js';

// A pass-through spy: every test compiles for real, and the refusal tests can
// prove a request refused up front never reached the compiler.
vi.mock('../../src/render/render.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/render/render.js')>();
  return { ...actual, compile: vi.fn(actual.compile) };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(compile).mockClear();
});

const sha256 = (text: string) =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
const NOW = new Date('2026-12-14T12:00:00.000Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const DESTINATIONS = JSON.stringify({
  daily: { bucket: 'REPORTS', visibilities: ['private', 'public'], keepVersions: 5 },
  locked: { bucket: 'REPORTS', visibilities: ['private'] },
  brand: {
    bucket: 'REPORTS',
    baseUrl: 'https://reports.example.test',
    visibilities: ['private', 'public'],
    owner: 'user-1',
  },
});

function hosted(destinations = DESTINATIONS) {
  const made = harness();
  const reports = new FakeR2();
  made.env.REPORTS = reports;
  if (destinations !== '') made.env.PUBLISH_DESTINATIONS = destinations;
  return { ...made, reports };
}

async function call(
  env: ReturnType<typeof hosted>['env'],
  name: string,
  args: Record<string, unknown>,
  now = NOW,
  token: string | null = TOKEN,
) {
  const response = await handleRequest(
    new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
    env,
    now,
  );
  const body = (await response.json()) as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  const raw = body.result.content[0]?.text ?? '{}';
  return {
    isError: body.result.isError === true,
    raw,
    value: JSON.parse(raw) as Record<string, unknown>,
  };
}

const get = (env: ReturnType<typeof hosted>['env'], url: string, now = NOW) =>
  handleRequest(new Request(url), env, now);

describe('destination configuration', () => {
  it('accepts only allowlisted buckets and https base URLs, failing closed', () => {
    expect(destinationsOf({})).toEqual({ ok: true, destinations: [] });
    expect(destinationsOf({ PUBLISH_DESTINATIONS: DESTINATIONS })).toMatchObject({ ok: true });
    for (const bad of [
      '{',
      '[]',
      JSON.stringify({ daily: { bucket: 'OTHER_BUCKET' } }),
      JSON.stringify({ daily: { baseUrl: 'http://reports.example.test' } }),
      JSON.stringify({ daily: { baseUrl: 'https://user:pw@reports.example.test' } }),
      JSON.stringify({ daily: { baseUrl: 'https://reports.example.test/?to=x' } }),
      JSON.stringify({ 'Bad Name': {} }),
      JSON.stringify({ daily: { visibilities: ['share'] } }),
      JSON.stringify({ daily: { keepVersions: 1000 } }),
    ]) {
      expect(destinationsOf({ PUBLISH_DESTINATIONS: bad }).ok, bad).toBe(false);
    }
    // Defaults are the conservative ones: private only, REPORTS bucket.
    expect(destinationsOf({ PUBLISH_DESTINATIONS: '{"d":{}}' })).toMatchObject({
      ok: true,
      destinations: [{ name: 'd', bucket: 'REPORTS', visibilities: ['private'], keepVersions: 10 }],
    });
  });
});

describe('remote MCP publish to a destination', () => {
  it('publishes a public report that outlives every preview TTL, while previews keep theirs', async () => {
    const { env, limits } = hosted();
    const report = await call(env, 'publish', {
      spec: SPEC,
      destination: 'daily',
      path: 'ai/2026-10-19',
      visibility: 'public',
    });
    expect(report.isError).toBe(false);
    expect(report.value).toMatchObject({
      ok: true,
      status: 'published',
      visibility: 'public',
      store: { provider: 'r2', destination: 'daily' },
      verifiedAt: NOW.toISOString(),
      retentionPolicy: { mode: 'until-revoked', keepVersions: 5 },
    });
    const canonicalUrl = String(report.value.canonicalUrl);
    expect(canonicalUrl).toMatch(
      new RegExp(`^${ORIGIN}/v1/reports/daily/[0-9a-f]{24}/ai/2026-10-19/$`, 'u'),
    );
    expect(limits.share.counts.size).toBe(1);
    // Nothing in the answer is the page, the bearer or a storage key.
    expect(report.raw).not.toContain('<html');
    expect(report.raw).not.toContain(TOKEN);
    expect(report.raw).not.toContain('report/daily/');

    const preview = await call(env, 'publish', { spec: SPEC });
    const share = await call(env, 'publish', { spec: SPEC, visibility: 'share' });
    for (const [at, previewStatus, shareStatus] of [
      [HOUR / 2, 200, 200],
      [2 * HOUR, 410, 200],
      [31 * DAY, 410, 410],
      [400 * DAY, 410, 410],
    ] as const) {
      const served = await get(env, canonicalUrl, later(at));
      expect(served.status, `report at +${at}`).toBe(200);
      expect(served.headers.get('content-security-policy')).toContain('sandbox');
      expect(sha256(await served.text())).toBe(report.value.artifactHash);
      expect((await get(env, String(preview.value.artifactUrl), later(at))).status).toBe(
        previewStatus,
      );
      expect((await get(env, String(share.value.artifactUrl), later(at))).status).toBe(shareStatus);
    }
    const version = await get(env, String(report.value.versionUrl), later(400 * DAY));
    expect(sha256(await version.text())).toBe(report.value.artifactHash);
  });

  it('keeps a private report unserved until the owner makes it public, then rolls back and revokes', async () => {
    const { env, reports } = hosted();
    const first = await call(env, 'publish', { spec: SPEC, destination: 'daily', path: 'weekly' });
    expect(first.value).toMatchObject({ ok: true, status: 'saved-private', visibility: 'private' });
    const url = String(first.value.canonicalUrl);
    expect((await get(env, url)).status).toBe(404);
    expect([...reports.objects.keys()].some((key) => key.endsWith('.spec.json'))).toBe(false);

    const opened = await call(env, 'destination', {
      action: 'visibility',
      destination: 'daily',
      path: 'weekly',
      visibility: 'public',
    });
    expect(opened.value).toMatchObject({ visibility: 'public', version: first.value.version });
    expect((await get(env, url)).status).toBe(200);

    const second = await call(env, 'publish', {
      spec: { ...SPEC, meta: { title: 'Second' } },
      destination: 'daily',
      path: 'weekly',
      visibility: 'public',
      retainSpec: true,
    });
    expect(second.value).toMatchObject({ ok: true, previousVersion: first.value.version });
    expect(sha256(await (await get(env, url)).text())).toBe(second.value.artifactHash);
    const listed = await call(env, 'destination', {
      action: 'versions',
      destination: 'daily',
      path: 'weekly',
    });
    expect((listed.value.versions as unknown[]).length).toBe(2);
    expect(listed.raw).not.toContain('<html');

    await call(env, 'destination', { action: 'rollback', destination: 'daily', path: 'weekly' });
    expect(sha256(await (await get(env, url)).text())).toBe(first.value.artifactHash);
    const revoked = await call(env, 'destination', {
      action: 'revoke',
      destination: 'daily',
      path: 'weekly',
    });
    expect(revoked.value).toMatchObject({ revoked: { objects: 4 } });
    expect((await get(env, url)).status).toBe(404);
  });

  it('refuses public where the policy does not allow it, unknown destinations and bad paths', async () => {
    const { env, reports } = hosted();
    const locked = await call(env, 'publish', {
      spec: SPEC,
      destination: 'locked',
      path: 'a',
      visibility: 'public',
    });
    expect(locked).toMatchObject({
      isError: true,
      value: { failure: { code: 'DESTINATION_FORBIDDEN', failure: 'DESTINATION_FORBIDDEN' } },
    });
    const unknown = await call(env, 'publish', { spec: SPEC, destination: 'elsewhere', path: 'a' });
    expect(unknown.value).toMatchObject({
      failure: { code: 'DESTINATION_UNAVAILABLE', requestId: expect.any(String) },
    });
    const traversal = await call(env, 'publish', {
      spec: SPEC,
      destination: 'daily',
      path: '../../share/x',
    });
    expect(traversal.value).toMatchObject({ failure: { code: 'BAD_REQUEST' } });
    const publicWithout = await call(env, 'publish', { spec: SPEC, visibility: 'public' });
    expect(publicWithout.value).toMatchObject({ failure: { code: 'DESTINATION_UNAVAILABLE' } });
    expect(reports.objects.size).toBe(0);
    const unconfigured = hosted('');
    const none = await call(unconfigured.env, 'publish', {
      spec: SPEC,
      destination: 'daily',
      path: 'a',
    });
    expect(none.value).toMatchObject({ failure: { code: 'DESTINATION_UNAVAILABLE' } });
    const anonymous = await call(env, 'destination', { action: 'list' }, NOW, null);
    expect(anonymous.isError).toBe(true);
  });

  it.each([
    ['an unknown destination', { destination: 'elsewhere', path: 'a' }, 'DESTINATION_UNAVAILABLE'],
    ['a traversal path', { destination: 'daily', path: '../../share/x' }, 'BAD_REQUEST'],
    ['a reserved path segment', { destination: 'daily', path: 'ai/index.html' }, 'BAD_REQUEST'],
    ['another owner', { destination: 'brand', path: 'a' }, 'DESTINATION_FORBIDDEN', 'user-2'],
    [
      'a visibility the policy refuses',
      { destination: 'locked', path: 'a' },
      'DESTINATION_FORBIDDEN',
    ],
  ] as const)(
    'refuses %s before compiling, with the visibility the caller asked for',
    async (_label, target, code, subject?: string) => {
      const { env, reports } = hosted();
      if (subject !== undefined) stubEntitlements(activeEntitlements(subject));
      const refused = await call(env, 'publish', {
        spec: SPEC,
        ...target,
        visibility: 'public',
        retainSpec: true,
      });
      expect(refused).toMatchObject({
        isError: true,
        value: {
          ok: false,
          phase: 'input',
          visibility: 'public',
          failure: { code, requestId: expect.any(String) },
        },
      });
      expect(vi.mocked(compile)).not.toHaveBeenCalled();
      expect(reports.objects.size).toBe(0);
    },
  );

  it('keeps the hosted budget, visibility and retainSpec on an accepted destination publish', async () => {
    const { env, reports } = hosted();
    const kept = await call(env, 'publish', {
      spec: SPEC,
      destination: 'daily',
      path: 'ai/kept',
      visibility: 'public',
      retainSpec: true,
    });
    expect(kept.value).toMatchObject({ ok: true, visibility: 'public', shared: true });
    expect(String(kept.value.spec)).toMatch(/_v\/[0-9a-f]{16}\.spec\.json$/u);
    expect(vi.mocked(compile)).toHaveBeenCalledTimes(1);

    const actual = vi.mocked(compile).getMockImplementation() as typeof compile;
    vi.mocked(compile).mockImplementationOnce((...args) => {
      const result = actual(...args);
      return { ...result, ir: { ...result.ir, nodes: new Array(2_001).fill(result.ir.nodes[0]) } };
    });
    const before = reports.objects.size;
    const tooBig = await call(env, 'publish', {
      spec: SPEC,
      destination: 'daily',
      path: 'ai/too-big',
      visibility: 'public',
    });
    expect(tooBig.value).toMatchObject({
      ok: false,
      visibility: 'public',
      failure: { code: 'OUTPUT_TOO_LARGE' },
    });
    expect(reports.objects.size).toBe(before);
  });

  it('serves a single-owner destination on its own base URL and refuses other subjects', async () => {
    const { env } = hosted();
    const listed = await call(env, 'destination', { action: 'list' });
    expect((listed.value.destinations as { name: string }[]).map((item) => item.name)).toEqual([
      'daily',
      'locked',
      'brand',
    ]);
    const report = await call(env, 'publish', {
      spec: SPEC,
      destination: 'brand',
      path: 'ai/2026-10-19',
      visibility: 'public',
    });
    expect(report.value.canonicalUrl).toBe('https://reports.example.test/ai/2026-10-19/');
    const served = await get(env, 'https://reports.example.test/ai/2026-10-19/', later(365 * DAY));
    expect(sha256(await served.text())).toBe(report.value.artifactHash);
    expect((await get(env, 'https://reports.example.test/ai/../share/x')).status).toBe(404);
  });
});
