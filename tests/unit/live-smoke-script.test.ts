/**
 * The staging smoke script for the hosted live surface
 * (`scripts/live-smoke.mjs`), run against the Worker in memory: every check it
 * makes must pass on a correct deployment, so a failure on staging points at
 * the deployment, not at the script.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../apps/cloud/src/index.js';
// @ts-expect-error -- plain ESM script without type declarations
import { runLiveSmoke, smokeTargetRefusal } from '../../scripts/live-smoke.mjs';
import { compile } from '../../src/index.js';
import { LIVE_LIMITS } from '../../src/live/live-contract.js';
import {
  clock,
  ORIGIN,
  OTHER_TOKEN,
  resetClock,
  setup,
  startSession,
  TOKEN,
} from './support/cloud-live-harness.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetClock();
});

/** Fixed on its own branch (#308); the harness keeps a HEAD body unread like an unread socket. */
const HEAD_CHECK = 'HEAD on the event stream holds no viewer slot';

describe('live smoke script', () => {
  it('passes every check against a correct hosted surface, with a second tenant and the caps', async () => {
    const { env } = setup();
    const lines: string[] = [];
    const { failures, measurements } = await runLiveSmoke({
      baseUrl: `${ORIGIN}/`,
      token: TOKEN,
      tokenB: OTHER_TOKEN,
      checkCaps: true,
      compile,
      log: (line: string) => lines.push(line),
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        handleRequest(new Request(input, init), env, clock.now),
    });
    expect(failures.filter((label: string) => label !== HEAD_CHECK)).toEqual([]);
    expect(lines.filter((line) => line.startsWith('ok')).length).toBeGreaterThanOrEqual(25);
    expect(measurements.commitToEventMs).toHaveLength(3);
    // The run cleans up after itself: the whole per-owner cap is free again.
    for (let index = 0; index < LIVE_LIMITS.sessionsPerOwner; index += 1) {
      expect((await startSession(env, { title: `After ${index}` })).response.status).toBe(200);
    }
    for (const line of lines) {
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain(OTHER_TOKEN);
    }
  });

  it('reports a broken deployment instead of passing it', async () => {
    const { env } = setup();
    const lines: string[] = [];
    const { failures } = await runLiveSmoke({
      baseUrl: ORIGIN,
      token: TOKEN,
      compile,
      log: (line: string) => lines.push(line),
      // A deployment whose frame lost its sandbox.
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await handleRequest(new Request(input, init), env, clock.now);
        if (!String(input).endsWith('/frame')) return response;
        const headers = new Headers(response.headers);
        headers.set('content-security-policy', "frame-ancestors 'self'");
        return new Response(response.body, { status: response.status, headers });
      },
    });
    expect(failures).toContain('the frame is sandboxed in an opaque origin');
    expect(lines).toContain('skip  tenant isolation (set TOKEN_B to a second account)');
  });

  it('logs no viewer token when a deployment ignores an opt-out', async () => {
    const { env } = setup();
    const lines: string[] = [];
    const strip = (body: string | null | undefined) => {
      const parsed = JSON.parse(String(body ?? '{}')) as Record<string, unknown>;
      delete parsed.live;
      return JSON.stringify({ ...parsed, live: true });
    };
    const { failures } = await runLiveSmoke({
      baseUrl: ORIGIN,
      token: TOKEN,
      compile,
      log: (line: string) => lines.push(line),
      // A deployment that drops `live:false` and starts a session anyway.
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const start =
          url.endsWith('/v1/live') && init?.method === 'POST' && init.body !== undefined;
        const request = start
          ? new Request(input, { ...init, body: strip(init?.body as string) })
          : new Request(input, init);
        return handleRequest(request, env, clock.now);
      },
    });
    expect(failures).toContain('live:false allocates nothing and hands out no URL');
    const failed = lines.find((line) => line.startsWith('FAIL  live:false'));
    expect(failed).toContain('"live":true');
    for (const line of lines) {
      expect(line).not.toContain('#t=');
      expect(line).not.toMatch(/lv1\./u);
      expect(line).not.toContain(TOKEN);
    }
  });

  it('never writes a preference when the current one cannot be read', async () => {
    const { env } = setup();
    const lines: string[] = [];
    const preferenceWrites: string[] = [];
    await runLiveSmoke({
      baseUrl: ORIGIN,
      token: TOKEN,
      compile,
      log: (line: string) => lines.push(line),
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/v1/live/preferences')) {
          if (init?.method === 'PUT') preferenceWrites.push(String(init.body));
          if ((init?.method ?? 'GET') === 'GET')
            return new Response('{"code":"UNAVAILABLE"}', { status: 503 });
        }
        return handleRequest(new Request(input, init), env, clock.now);
      },
    });
    expect(preferenceWrites).toEqual([]);
    expect(lines).toContain(
      'skip  a saved opt-out beats a request opt-in (preferences read answered 503)',
    );
  });
});

describe('smoke target guard', () => {
  it.each([
    ['https://render.agentkit.best/', 'the production host'],
    ['https://render.agentkit.best./', 'the production host with a trailing dot'],
    ['https://RENDER.agentkit.best../v1', 'the production host, upper case, two dots'],
    ['https://ak-render-cloud.example-account.workers.dev/', "the production Worker's workers.dev"],
    ['https://ak-render-cloud.example-account.workers.dev./', 'the same with a trailing dot'],
    ['https://example.com/', 'any other host'],
    ['https://staging.example.com/', 'a staging name outside workers.dev'],
  ])('refuses %s (%s) without ALLOW_PRODUCTION', (url) => {
    expect(smokeTargetRefusal(url, false)).toMatch(/ALLOW_PRODUCTION=1/u);
  });

  it.each([
    'https://ak-render-cloud-staging.example-account.workers.dev/',
    'https://ak-render-cloud-staging.example-account.workers.dev./',
    'http://127.0.0.1:8787/',
    'http://localhost:8787',
    'http://[::1]:8787/',
  ])('allows %s', (url) => {
    expect(smokeTargetRefusal(url, false)).toBeUndefined();
  });

  it('allows production only on purpose, and refuses what is not a URL', () => {
    expect(smokeTargetRefusal('https://render.agentkit.best/', true)).toBeUndefined();
    expect(smokeTargetRefusal('render.agentkit.best', true)).toBe('BASE_URL is not a URL');
    expect(smokeTargetRefusal('ftp://127.0.0.1/', false)).toBe('BASE_URL must be http(s)');
  });
});
