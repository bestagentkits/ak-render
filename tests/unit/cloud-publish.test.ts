import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { createR2PublishStore } from '../../apps/cloud/src/publish-store.js';
import type { PublishArtifact } from '../../src/publish/publish-types.js';
import { composeSpec, render } from '../../src/index.js';
import {
  activeEntitlements,
  harness,
  ORIGIN,
  SPEC,
  TOKEN,
} from './support/cloud-worker-harness.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const INPUT = parse(
  readFileSync(
    fileURLToPath(new URL('../../fixtures/compose/investment-report.input.yaml', import.meta.url)),
    'utf8',
  ),
) as { intent: string; content: Record<string, unknown> };

const sha256 = (text: string) =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

const NOW = new Date('2026-12-14T12:00:00.000Z');

async function callPublish(
  env: ReturnType<typeof harness>['env'],
  args: Record<string, unknown>,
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
        params: { name: 'publish', arguments: args },
      }),
    }),
    env,
    NOW,
  );
  const body = (await response.json()) as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  return {
    isError: body.result.isError === true,
    receipt: JSON.parse(body.result.content[0]?.text ?? '{}') as Record<string, unknown>,
  };
}

/** Silence and capture the redacted failure events. */
function captureEvents(): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    events.push(JSON.parse(String(line)) as Record<string, unknown>);
  });
  return events;
}

describe('remote MCP publish', () => {
  it('publishes typed content and returns the confirmed URL and expiry', async () => {
    const { env, limits } = harness();
    const { isError, receipt } = await callPublish(env, { ...INPUT });
    const html = render(composeSpec(INPUT).spec);
    expect(isError).toBe(false);
    expect(receipt).toMatchObject({
      ok: true,
      status: 'saved-private',
      phase: 'verify',
      shared: false,
      artifactHash: sha256(html),
      expiresAt: '2026-12-14T13:00:00.000Z',
      attempts: { store: 1 },
      build: { name: '@bestagentkits/render' },
    });
    const url = String(receipt.artifactUrl);
    expect(url).toMatch(new RegExp(`^${ORIGIN}/v1/artifact/[0-9a-f-]{36}$`, 'u'));
    // The URL serves exactly the bytes the receipt's hash names.
    const served = await handleRequest(new Request(url), env, NOW);
    expect(served.status).toBe(200);
    expect(sha256(await served.text())).toBe(receipt.artifactHash);
    expect(limits.render.counts.size).toBe(1);
  });

  it('publishes a share link counted against share', async () => {
    const { env, limits } = harness();
    const { receipt } = await callPublish(env, { spec: SPEC, visibility: 'share' });
    expect(receipt).toMatchObject({ ok: true, status: 'published', shared: true });
    expect(String(receipt.artifactUrl)).toContain('/v1/share/');
    expect(limits.share.counts.size).toBe(1);
    expect(limits.render.counts.size).toBe(0);
    const served = await handleRequest(new Request(String(receipt.artifactUrl)), env, NOW);
    expect(sha256(await served.text())).toBe(receipt.artifactHash);
  });

  it('replays under the same key without a second page, and refuses a changed request', async () => {
    const { env, r2 } = harness();
    const first = await callPublish(env, { spec: SPEC, idempotencyKey: 'weekly-1' });
    const pages = () => [...r2.objects.keys()].filter((key) => !key.includes('publish-'));
    expect(pages()).toHaveLength(1);
    const second = await callPublish(env, { spec: SPEC, idempotencyKey: 'weekly-1' });
    expect(second.receipt).toEqual({ ...first.receipt, replayed: true });
    expect(pages()).toHaveLength(1);
    captureEvents();
    const changed = await callPublish(env, {
      spec: { ...SPEC, meta: { title: 'Changed' } },
      idempotencyKey: 'weekly-1',
    });
    expect(changed.isError).toBe(true);
    expect(changed.receipt).toMatchObject({
      ok: false,
      failure: { code: 'IDEMPOTENCY_CONFLICT', failure: 'IDEMPOTENCY_CONFLICT', phase: 'request' },
    });
    // The record carries the page's owner and expiry, so the sweep removes it.
    const record = [...r2.objects.entries()].find(([key]) => key.includes('publish-'));
    expect(record?.[0]).toMatch(/^artifact\/publish-[0-9a-f]{64}\.json$/u);
    expect(record?.[1].customMetadata?.expiresAt).toBe('2026-12-14T13:00:00.000Z');
    expect(JSON.stringify(record?.[1].customMetadata)).not.toContain(TOKEN);
  });

  it('stores one page for two concurrent first calls under the same key', async () => {
    const { env, r2 } = harness();
    const [first, second] = await Promise.all([
      callPublish(env, { spec: SPEC, idempotencyKey: 'race-1' }),
      callPublish(env, { spec: SPEC, idempotencyKey: 'race-1' }),
    ]);
    expect(first.receipt.ok).toBe(true);
    expect(second.receipt.ok).toBe(true);
    expect(second.receipt.artifactUrl).toBe(first.receipt.artifactUrl);
    const pages = [...r2.objects.keys()].filter((key) => !key.includes('publish-'));
    expect(pages).toHaveLength(1);
    // The id is keyed by the signing secret and has the UUID form the routes serve.
    expect(String(first.receipt.artifactUrl)).toMatch(
      /\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });

  it('never hands out one URL for two different concurrent requests under a key', async () => {
    const { env, r2 } = harness();
    const servedHash = async (url: unknown) => {
      const served = await handleRequest(new Request(String(url)), env, NOW);
      return sha256(await served.text());
    };
    const [first, second] = await Promise.all([
      callPublish(env, { spec: SPEC, idempotencyKey: 'race-x' }),
      callPublish(env, { spec: { ...SPEC, meta: { title: 'Other' } }, idempotencyKey: 'race-x' }),
    ]);
    const succeeded = [first, second].filter(({ receipt }) => receipt.ok === true);
    expect(succeeded.length).toBeGreaterThan(0);
    // Every ok receipt names the bytes its own URL serves.
    for (const { receipt } of succeeded) {
      expect(await servedHash(receipt.artifactUrl)).toBe(receipt.artifactHash);
    }
    if (succeeded.length === 2) {
      expect(first.receipt.artifactUrl).not.toBe(second.receipt.artifactUrl);
    } else {
      const refused = [first, second].find(({ receipt }) => receipt.ok !== true);
      expect(refused?.receipt).toMatchObject({ failure: { code: 'IDEMPOTENCY_CONFLICT' } });
    }
    const pages = [...r2.objects.keys()].filter((key) => !key.includes('publish-'));
    expect(pages).toHaveLength(succeeded.length);
  });

  it('gives a different request its own page even when it finds a pending record', async () => {
    for (const secret of [true, false]) {
      const { env, r2 } = harness();
      if (!secret) delete env.DOWNLOAD_SIGNING_KEY;
      const principal = { subject: 'user-1', scopes: [] };
      const store = () =>
        createR2PublishStore({ env, principal, now: NOW, origin: ORIGIN });
      const artifact = (title: string, fingerprint: string): PublishArtifact => {
        const html = render({ ...SPEC, meta: { title } });
        return {
          html,
          artifactHash: sha256(html),
          specHash: `s-${title}`,
          spec: { ...SPEC, meta: { title } },
          visibility: 'private',
          fingerprint,
          idempotencyKey: 'race-y',
          retainSpec: false,
        };
      };
      // A has stored and verified (its pending record is in place); B raced past
      // recall before A's record existed and now stores under the same key.
      const a = artifact('A', 'f-a');
      const storedA = await store().put(a);
      const storedB = await store().put(artifact('B', 'f-b'));
      expect(storedB.url, `secret: ${secret}`).not.toBe(storedA.url);
      expect(sha256((await store().read(storedA)) ?? '')).toBe(a.artifactHash);
      // A retry of A itself still finds its own location.
      const pagesBefore = [...r2.objects.keys()].filter((key) => !key.includes('publish-'));
      expect(pagesBefore).toHaveLength(2);
      if (secret) expect((await store().put(a)).url).toBe(storedA.url);
    }
  });

  it('keeps two callers apart under the same key', async () => {
    const first = harness();
    const mine = await callPublish(first.env, { spec: SPEC, idempotencyKey: 'k' });
    expect(mine.receipt.ok).toBe(true);
    const pageOf = (url: unknown) => {
      const id = String(url).split('/').pop() ?? '';
      const entry = [...first.r2.objects.entries()].find(([key]) => key.endsWith(id));
      return entry?.[1].value;
    };
    const before = pageOf(mine.receipt.artifactUrl);
    const second = harness({ entitlements: activeEntitlements('user-2') });
    second.env.RENDER_SHARES = first.r2;
    const theirs = await callPublish(second.env, {
      spec: { ...SPEC, meta: { title: 'Theirs' } },
      idempotencyKey: 'k',
    });
    expect(theirs.isError).toBe(false);
    expect(theirs.receipt).toMatchObject({ ok: true });
    expect(theirs.receipt.replayed).toBeUndefined();
    expect(theirs.receipt.artifactUrl).not.toBe(mine.receipt.artifactUrl);
    expect(theirs.receipt.artifactHash).not.toBe(mine.receipt.artifactHash);
    expect(pageOf(mine.receipt.artifactUrl)).toBe(before);
    expect(sha256(String(before))).toBe(mine.receipt.artifactHash);
  });

  it('reports storage unavailable after compile in the hosted envelope, with no URL', async () => {
    const { env, r2 } = harness();
    const events = captureEvents();
    vi.spyOn(r2, 'put').mockRejectedValue(new Error('R2 down: bucket ak-render-shares'));
    const { isError, receipt } = await callPublish(env, { spec: SPEC });
    expect(isError).toBe(true);
    expect(receipt).toMatchObject({
      ok: false,
      status: 'failed',
      phase: 'store',
      shared: false,
      attempts: { store: 2 },
      failure: {
        code: 'STORAGE_UNAVAILABLE',
        failure: 'STORAGE_UNAVAILABLE',
        phase: 'storage',
        retryable: true,
      },
    });
    expect(receipt).not.toHaveProperty('artifactUrl');
    expect(receipt).not.toHaveProperty('expiresAt');
    const failure = receipt.failure as Record<string, unknown>;
    expect(typeof failure.requestId).toBe('string');
    expect(failure).toHaveProperty('buildSha');
    expect(JSON.stringify(receipt)).not.toContain('ak-render-shares');
    expect(events).toEqual([
      expect.objectContaining({
        event: 'ak-render.failure',
        operation: 'publish',
        failure: 'STORAGE_UNAVAILABLE',
        requestId: failure.requestId,
        internal: 'publish:store',
      }),
    ]);
  });

  it('refuses an invalid spec before storing anything', async () => {
    const { env, r2 } = harness();
    captureEvents();
    const { receipt } = await callPublish(env, {
      spec: { ...SPEC, blocks: [{ type: 'calout', title: 'Note' }] },
    });
    expect(receipt).toMatchObject({
      ok: false,
      phase: 'repair',
      failure: { code: 'SPEC_INVALID', phase: 'compile' },
    });
    expect(r2.objects.size).toBe(0);
  });

  it('answers a call without a bearer with a failed receipt at auth', async () => {
    const { env } = harness();
    captureEvents();
    const { isError, receipt } = await callPublish(env, { spec: SPEC }, null);
    expect(isError).toBe(true);
    expect(receipt).toMatchObject({
      ok: false,
      phase: 'auth',
      failure: { failure: 'UNAUTHENTICATED', phase: 'auth' },
    });
  });

  it('refuses an unknown visibility as a bad argument', async () => {
    const { env } = harness();
    captureEvents();
    const { isError, receipt } = await callPublish(env, { spec: SPEC, visibility: 'public' });
    expect(isError).toBe(true);
    expect(receipt).toMatchObject({ failure: 'BAD_REQUEST' });
  });
});
