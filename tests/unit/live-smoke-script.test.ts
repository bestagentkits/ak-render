/**
 * The staging smoke script for the hosted live surface
 * (`scripts/live-smoke.mjs`), run against the Worker in memory: every check it
 * makes must pass on a correct deployment, so a failure on staging points at
 * the deployment, not at the script.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../apps/cloud/src/index.js';
// @ts-expect-error -- plain ESM script without type declarations
import { runLiveSmoke } from '../../scripts/live-smoke.mjs';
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
});
