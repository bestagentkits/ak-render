import { describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import { LIVE_LIMITS } from '../../src/live/live-contract.js';
import { routeLocalLive, startLocalLiveServer } from '../../src/live/live-local-server.js';
import { parseSavedPreferences, resolveLivePreferences } from '../../src/live/live-preferences.js';
import type { LivePatchPayload } from '../../src/live/live-reconcile.js';
import { type LiveFinalStore, LiveRegistry } from '../../src/live/live-registry.js';
import { signViewerToken, verifyViewerToken } from '../../src/live/live-viewer-token.js';

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

const ORIGIN = 'http://127.0.0.1:4555';
const HOSTS = new Set(['127.0.0.1:4555']);
let clockNow = new Date('2026-12-15T10:00:00.000Z');

function registry(extra: Partial<ConstructorParameters<typeof LiveRegistry>[0]> = {}) {
  let counter = 0;
  return new LiveRegistry({
    signingKey: 'test-signing-key-test-signing-key',
    origin: () => ORIGIN,
    clock: () => clockNow,
    newId: () => {
      counter += 1;
      return `session${String(counter).padStart(12, '0')}`;
    },
    ...extra,
  });
}

async function started(reg: LiveRegistry, owner = 'alice', input: Record<string, unknown> = {}) {
  const outcome = await reg.start(owner, { title: 'Live', theme: 'swiss-clean', ...input });
  if (!('sessionId' in outcome)) throw new Error(JSON.stringify(outcome));
  return outcome;
}

const tokenOf = (previewUrl: string) => decodeURIComponent(previewUrl.split('#t=')[1] ?? '');

const block = (id: string) => ({ type: 'text', id, text: `Block ${id}` });
const addOp = (id: string) => [{ op: 'add', path: '/blocks/-', value: block(id) }];

function get(path: string, headers: Record<string, string> = {}, signal?: AbortSignal) {
  return new Request(`${ORIGIN}${path}`, {
    headers: { host: '127.0.0.1:4555', ...headers },
    ...(signal ? { signal } : {}),
  });
}

/** A viewer read presenting the token the way a non-browser client does: a header. */
function view(
  path: string,
  token: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  return get(path, { 'x-live-viewer': token, ...headers }, signal);
}

async function readFrames(response: Response, count: number): Promise<string[]> {
  const reader = defined(response.body).getReader();
  const decoder = new TextDecoder();
  let text = '';
  const frames: string[] = [];
  while (frames.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    const parts = text.split('\n\n');
    text = parts.pop() ?? '';
    frames.push(...parts.filter((part) => part.includes('event:')));
  }
  await reader.cancel();
  return frames;
}

describe('live preferences', () => {
  it('any opt-out wins; policy wins over everything; defaults on', () => {
    expect(resolveLivePreferences()).toEqual({
      live: { enabled: true, source: 'default' },
      motion: { enabled: true, source: 'default' },
    });
    expect(
      resolveLivePreferences({ saved: { live: false }, requested: { live: true } }).live,
    ).toEqual({
      enabled: false,
      source: 'saved',
    });
    expect(
      resolveLivePreferences({ saved: { live: true }, requested: { live: false } }).live,
    ).toEqual({
      enabled: false,
      source: 'request',
    });
    expect(resolveLivePreferences({ saved: { motion: true } }).motion).toEqual({
      enabled: true,
      source: 'saved',
    });
    expect(
      resolveLivePreferences({
        requested: { live: true, motion: true },
        policy: { networkDenied: true, motionDenied: true },
      }),
    ).toEqual({
      live: { enabled: false, source: 'policy' },
      motion: { enabled: false, source: 'policy' },
    });
  });

  it('parses saved preferences strictly', () => {
    expect(parseSavedPreferences({ live: false, motion: null })).toEqual({
      ok: true,
      saved: { live: false },
    });
    expect(parseSavedPreferences({ live: 'no' })).toMatchObject({ ok: false });
    expect(parseSavedPreferences({ autoplay: true })).toMatchObject({ ok: false });
    expect(parseSavedPreferences([])).toMatchObject({ ok: false });
  });
});

describe('viewer tokens', () => {
  it('verify only for the session, epoch and lifetime they were signed for', async () => {
    const now = new Date('2026-12-15T10:00:00Z');
    const token = await signViewerToken(
      'k'.repeat(32),
      'session-a',
      0,
      new Date(now.getTime() + 60_000),
    );
    expect(await verifyViewerToken('k'.repeat(32), 'session-a', 0, token, now)).toEqual({
      ok: true,
    });
    expect(await verifyViewerToken('k'.repeat(32), 'session-b', 0, token, now)).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(await verifyViewerToken('x'.repeat(32), 'session-a', 0, token, now)).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(await verifyViewerToken('k'.repeat(32), 'session-a', 1, token, now)).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(
      await verifyViewerToken(
        'k'.repeat(32),
        'session-a',
        0,
        token,
        new Date(now.getTime() + 61_000),
      ),
    ).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(await verifyViewerToken('k'.repeat(32), 'session-a', 0, `${token}x`, now)).toMatchObject(
      { ok: false },
    );
  });
});

describe('LiveRegistry', () => {
  it('start answers a preview URL at revision 0 and the same session for the same key', async () => {
    const reg = registry();
    const first = await started(reg, 'alice', { idempotencyKey: 'job-1' });
    expect(first).toMatchObject({
      live: true,
      revision: 0,
      status: 'active',
      motion: true,
      replayed: false,
    });
    expect(first.previewUrl.startsWith(`${ORIGIN}/v1/live/${first.sessionId}#t=lv1.`)).toBe(true);
    const again = await started(reg, 'alice', { idempotencyKey: 'job-1' });
    expect(again.sessionId).toBe(first.sessionId);
    expect(again.replayed).toBe(true);
    // Another owner's identical key is a different session.
    const other = await started(reg, 'bob', { idempotencyKey: 'job-1' });
    expect(other.sessionId).not.toBe(first.sessionId);
  });

  it('refuses a reused start key with other options, like a reused update key', async () => {
    const reg = registry();
    const first = await started(reg, 'alice', { idempotencyKey: 'job-2' });
    for (const changed of [{ title: 'Other' }, { theme: 'midnight' }, { motion: false }]) {
      expect(
        await reg.start('alice', {
          title: 'Live',
          theme: 'swiss-clean',
          idempotencyKey: 'job-2',
          ...changed,
        }),
      ).toMatchObject({
        ok: false,
        code: 'LIVE_CONFLICT',
      });
    }
    // The same options still replay the session.
    expect((await started(reg, 'alice', { idempotencyKey: 'job-2' })).sessionId).toBe(
      first.sessionId,
    );
  });

  it('never replays a disabled session: LIVE_CLOSED, no preview URL', async () => {
    const reg = registry();
    const { sessionId } = await started(reg, 'alice', { idempotencyKey: 'job-3' });
    reg.disable('alice', sessionId);
    const replay = await reg.start('alice', {
      title: 'Live',
      theme: 'swiss-clean',
      idempotencyKey: 'job-3',
    });
    expect(replay).toMatchObject({ ok: false, code: 'LIVE_CLOSED' });
    expect('previewUrl' in replay).toBe(false);
    // Nor any other closed session.
    const cancelled = await started(reg, 'alice', { idempotencyKey: 'job-4' });
    reg.cancel('alice', cancelled.sessionId);
    expect(
      await reg.start('alice', { title: 'Live', theme: 'swiss-clean', idempotencyKey: 'job-4' }),
    ).toMatchObject({ code: 'LIVE_CLOSED' });
  });

  it('declines without a session when live is off, by request or saved preference', async () => {
    const reg = registry({
      savedPreferences: (owner) => (owner === 'carol' ? { live: false } : undefined),
    });
    expect(await reg.start('alice', { live: false })).toMatchObject({
      live: false,
      source: 'request',
    });
    expect(await reg.start('carol', { live: true })).toMatchObject({
      live: false,
      source: 'saved',
    });
    expect(reg.viewerSession('session000000000001')).toBeUndefined();
    const policy = registry({ policy: { networkDenied: true } });
    expect(await policy.start('alice', {})).toMatchObject({ live: false, source: 'policy' });
  });

  it('carries the motion opt-out into the session', async () => {
    const reg = registry({ savedPreferences: () => ({ motion: false }) });
    expect((await started(reg, 'alice', { motion: true })).motion).toBe(false);
  });

  it('refuses public visibility and unknown options', async () => {
    const reg = registry();
    expect(await reg.start('alice', { visibility: 'share' })).toMatchObject({
      code: 'LIVE_BAD_REQUEST',
    });
    expect(await reg.start('alice', { autoplay: true })).toMatchObject({
      code: 'LIVE_BAD_REQUEST',
    });
  });

  it('isolates owners: another owner reads and writes nothing', async () => {
    const reg = registry();
    const { sessionId } = await started(reg);
    const update = { sessionId, baseRevision: 0, ops: addOp('a'), idempotencyKey: 'k' };
    expect(reg.update('mallory', update)).toMatchObject({ code: 'LIVE_NOT_FOUND' });
    expect(reg.snapshot('mallory', sessionId)).toMatchObject({ code: 'LIVE_NOT_FOUND' });
    expect(await reg.finish('mallory', sessionId)).toMatchObject({ code: 'LIVE_NOT_FOUND' });
    expect(reg.cancel('mallory', sessionId)).toMatchObject({ code: 'LIVE_NOT_FOUND' });
    expect(reg.disable('mallory', sessionId)).toMatchObject({ code: 'LIVE_NOT_FOUND' });
    expect(reg.update('alice', update)).toMatchObject({ ok: true, revision: 1 });
  });

  it('serializes simultaneous writers: one commit per revision, the loser rebases', async () => {
    const reg = registry();
    const { sessionId } = await started(reg);
    const outcomes = await Promise.all(
      ['w1', 'w2', 'w3'].map(async (key) =>
        reg.update('alice', { sessionId, baseRevision: 0, ops: addOp(key), idempotencyKey: key }),
      ),
    );
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(
      outcomes.filter((o) => !o.ok).every((o) => 'code' in o && o.code === 'LIVE_CONFLICT'),
    ).toBe(true);
  });

  it('rate-limits updates and starts per owner, and caps open sessions', async () => {
    const reg = registry();
    const { sessionId } = await started(reg);
    let last: unknown;
    for (let index = 0; index <= LIVE_LIMITS.updatesPerWindow; index += 1) {
      last = reg.update('alice', {
        sessionId,
        baseRevision: 999,
        ops: [],
        idempotencyKey: `r${index}`,
      });
    }
    expect(last).toMatchObject({ code: 'LIVE_RATE_LIMITED' });
    expect((last as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(0);

    const capped = registry();
    for (let index = 0; index < LIVE_LIMITS.sessionsPerOwner; index += 1)
      await started(capped, 'dave');
    expect(await capped.start('dave', {})).toMatchObject({ code: 'LIVE_LIMIT' });
    expect(await capped.start('erin', {})).toMatchObject({ live: true });
  });

  it('finishes: stores, reads back, and reports the plain compile hash once', async () => {
    const reg = registry();
    const { sessionId } = await started(reg);
    for (const [index, id] of ['a', 'b', 'c'].entries()) {
      reg.update('alice', { sessionId, baseRevision: index, ops: addOp(id), idempotencyKey: id });
    }
    const snapshot = reg.snapshot('alice', sessionId);
    if (!('spec' in snapshot)) throw new Error('no spec');
    const files = new Map<string, string>();
    const store: LiveFinalStore = {
      put: async (id, html) => {
        files.set(id, html);
        return { location: id };
      },
      read: async (location) => files.get(location) ?? null,
    };
    const receipt = await reg.finish('alice', sessionId, store);
    expect(receipt).toMatchObject({
      ok: true,
      status: 'completed',
      revision: 3,
      stored: { location: sessionId, verified: true },
    });
    expect((receipt as { hash: string }).hash).toBe(compile(snapshot.spec).hash);
    expect(files.get(sessionId)).toBe(compile(snapshot.spec).html);
    expect(await reg.finish('alice', sessionId, store)).toMatchObject({ replayed: true });
  });

  it('never claims success when the store does not read back', async () => {
    const reg = registry();
    const { sessionId } = await started(reg);
    reg.update('alice', { sessionId, baseRevision: 0, ops: addOp('a'), idempotencyKey: 'a' });
    const corrupt: LiveFinalStore = {
      put: async () => ({ location: 'x' }),
      read: async () => '<html>other',
    };
    expect(await reg.finish('alice', sessionId, corrupt)).toMatchObject({
      code: 'LIVE_STORE_FAILED',
    });
    const broken: LiveFinalStore = {
      put: async () => {
        throw new Error('outage');
      },
      read: async () => null,
    };
    expect(await reg.finish('alice', sessionId, broken)).toMatchObject({
      code: 'LIVE_STORE_FAILED',
    });
    // Still open: a retry without a store completes.
    expect(await reg.finish('alice', sessionId)).toMatchObject({ ok: true, stored: null });
  });

  it('expires sessions and forgets them after a grace period', async () => {
    const reg = registry({ ttlSeconds: 60 });
    const { sessionId } = await started(reg);
    clockNow = new Date(clockNow.getTime() + 61_000);
    expect(
      reg.update('alice', { sessionId, baseRevision: 0, ops: addOp('a'), idempotencyKey: 'a' }),
    ).toMatchObject({
      code: 'LIVE_CLOSED',
    });
    clockNow = new Date(clockNow.getTime() + LIVE_LIMITS.ttlSeconds * 1000 + 61_000);
    reg.sweep();
    expect(reg.viewerSession(sessionId)).toBeUndefined();
  });
});

describe('viewer routes', () => {
  it('serves the shell with a strict CSP and no session data', async () => {
    const reg = registry();
    const { sessionId } = await started(reg);
    const response = await routeLocalLive(reg, get(`/v1/live/${sessionId}`), HOSTS);
    expect(response.status).toBe(200);
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    const html = await response.text();
    expect(html).not.toContain(sessionId);
    expect(html).toContain('Pause updates');
    expect(html).toContain('Disable animations');
  });

  it('refuses a foreign Host, a bad token, and writes over HTTP', async () => {
    const reg = registry();
    const { sessionId, previewUrl } = await started(reg);
    const token = encodeURIComponent(tokenOf(previewUrl));
    expect(
      (
        await routeLocalLive(
          reg,
          view(`/v1/live/${sessionId}/snapshot`, token, { host: 'evil.test' }),
          HOSTS,
        )
      ).status,
    ).toBe(421);
    expect(
      (await routeLocalLive(reg, view(`/v1/live/${sessionId}/snapshot`, 'nope'), HOSTS)).status,
    ).toBe(404);
    const post = new Request(`${ORIGIN}/v1/live/${sessionId}/snapshot`, {
      method: 'POST',
      headers: { host: '127.0.0.1:4555', 'x-live-viewer': token },
    });
    expect((await routeLocalLive(reg, post, HOSTS)).status).toBe(405);
    const snapshot = await routeLocalLive(
      reg,
      view(`/v1/live/${sessionId}/snapshot`, token),
      HOSTS,
    );
    expect(snapshot.status).toBe(200);
    const body = (await snapshot.json()) as Record<string, unknown>;
    expect(body.revision).toBe(0);
    expect(body.spec).toBeUndefined();
  });

  it('serves the compiled frame sandboxed, and the motion-off variant', async () => {
    const reg = registry();
    const { sessionId, previewUrl } = await started(reg);
    const token = encodeURIComponent(tokenOf(previewUrl));
    expect(
      (await routeLocalLive(reg, view(`/v1/live/${sessionId}/frame`, token), HOSTS)).status,
    ).toBe(404);
    reg.update('alice', { sessionId, baseRevision: 0, ops: addOp('a'), idempotencyKey: 'a' });
    const frame = await routeLocalLive(reg, view(`/v1/live/${sessionId}/frame`, token), HOSTS);
    expect(frame.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect(frame.headers.get('content-security-policy')).not.toContain('allow-same-origin');
    const snapshot = reg.snapshot('alice', sessionId);
    if (!('spec' in snapshot)) throw new Error('no spec');
    expect(await frame.text()).toBe(compile(snapshot.spec).html);
    const still = await routeLocalLive(
      reg,
      view(`/v1/live/${sessionId}/frame?still=1`, token),
      HOSTS,
    );
    expect(await still.text()).toContain('data-motion="none"');
    // The shell's live=1 frame carries the choreography; still=1 wins over it.
    const live = await routeLocalLive(
      reg,
      view(`/v1/live/${sessionId}/frame?live=1&enter=a,zzz`, token),
      HOSTS,
    );
    expect(live.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    const liveHtml = await live.text();
    expect(liveHtml).toContain('data-ak-live-block="enter"');
    expect(liveHtml).not.toBe(compile(snapshot.spec).html);
    const stillLive = await routeLocalLive(
      reg,
      view(`/v1/live/${sessionId}/frame?live=1&still=1&enter=a`, token),
      HOSTS,
    );
    // live=1&still=1 is the motion-off live frame: reconcilable, every block held.
    const stillHtml = await stillLive.text();
    expect(stillHtml).toContain('data-motion="none"');
    expect(stillHtml).toContain('data-ak-live-block="hold"');
    expect(stillHtml).not.toContain('data-ak-live-block="enter" data-ak-live-kind');
    expect(stillHtml).toContain('data-ak-live-manifest="');
    // The reconcile payload: keyed blocks, manifest, and only blocks not held.
    const patched = await routeLocalLive(
      reg,
      view(`/v1/live/${sessionId}/patch?enter=a`, token),
      HOSTS,
    );
    expect(patched.status).toBe(200);
    const payload = (await patched.json()) as LivePatchPayload;
    expect(payload).toMatchObject({ schema: 'ak-render.live-patch/v1', revision: 1, order: ['a'] });
    expect(liveHtml).toContain(`data-ak-live-manifest="${payload.manifest}"`);
    const block = payload.blocks.a;
    expect(block?.html).toContain('data-ak-live-key="a"');
    expect(block?.html).toContain('data-ak-live-block="enter"');
    const held = await routeLocalLive(
      reg,
      view(`/v1/live/${sessionId}/patch?have=${block?.hash},Not-A-Hash`, token),
      HOSTS,
    );
    const heldPayload = (await held.json()) as LivePatchPayload;
    expect(heldPayload.blocks.a).toEqual({ hash: block?.hash, life: block?.life });
    expect(JSON.stringify(heldPayload)).not.toContain('"spec"');
    expect((await routeLocalLive(reg, get(`/v1/live/${sessionId}/patch`, {}), HOSTS)).status).toBe(
      404,
    );
  });

  it('streams events, resumes after Last-Event-ID, and falls back to a snapshot after eviction', async () => {
    const reg = registry();
    const { sessionId, previewUrl } = await started(reg);
    const token = encodeURIComponent(tokenOf(previewUrl));
    reg.update('alice', { sessionId, baseRevision: 0, ops: addOp('a'), idempotencyKey: 'a' });
    const first = await readFrames(
      await routeLocalLive(reg, view(`/v1/live/${sessionId}/events`, token), HOSTS),
      4,
    );
    expect(first.map((frame) => /event: (\S+)/u.exec(frame)?.[1])).toEqual([
      'session.started',
      'layout.planned',
      'layout.planned',
      'block.committed',
    ]);
    expect(first.join('')).not.toContain('Block a');

    // Reconnect from seq 3: only what came after.
    reg.update('alice', { sessionId, baseRevision: 1, ops: addOp('b'), idempotencyKey: 'b' });
    const resumed = await readFrames(
      await routeLocalLive(
        reg,
        view(`/v1/live/${sessionId}/events`, token, { 'last-event-id': '3' }),
        HOSTS,
      ),
      3,
    );
    expect(resumed.map((frame) => /id: (\d+)/u.exec(frame)?.[1])).toEqual(['4', '5', '6']);

    // Evict past the cursor: the stream answers with one snapshot frame.
    for (let index = 0; index < LIVE_LIMITS.eventBuffer; index += 1) {
      // Stay under the per-owner update rate by moving to the next window.
      if (index % 200 === 199) clockNow = new Date(clockNow.getTime() + 60_000);
      reg.update('alice', {
        sessionId,
        baseRevision: 2 + index,
        ops: [{ op: 'replace', path: '/blocks/@a/text', value: `v${index}` }],
        idempotencyKey: `e${index}`,
      });
    }
    const reset = await readFrames(
      await routeLocalLive(
        reg,
        view(`/v1/live/${sessionId}/events`, token, { 'last-event-id': '2' }),
        HOSTS,
      ),
      1,
    );
    expect(reset[0]).toContain('event: snapshot');
    expect(reset[0]).toContain(`"revision":${2 + LIVE_LIMITS.eventBuffer}`);
  });

  it('delivers live events to simultaneous viewers and closes them on disable', async () => {
    const reg = registry();
    const { sessionId, previewUrl } = await started(reg);
    const token = encodeURIComponent(tokenOf(previewUrl));
    const cursor = { 'last-event-id': '2' };
    const viewers = await Promise.all(
      [1, 2].map(() =>
        routeLocalLive(reg, view(`/v1/live/${sessionId}/events`, token, cursor), HOSTS),
      ),
    );
    const reads = viewers.map((response) => readFrames(response, 3));
    reg.update('alice', { sessionId, baseRevision: 0, ops: addOp('a'), idempotencyKey: 'a' });
    reg.disable('alice', sessionId);
    for (const frames of await Promise.all(reads)) {
      expect(frames.map((frame) => /event: (\S+)/u.exec(frame)?.[1])).toEqual([
        'layout.planned',
        'block.committed',
        'session.cancelled',
      ]);
    }
    // Access is revoked for every later read.
    expect(
      (await routeLocalLive(reg, view(`/v1/live/${sessionId}/snapshot`, token), HOSTS)).status,
    ).toBe(404);
  });

  it('keeps viewers out after disable, even once finish completes the session', async () => {
    const reg = registry();
    const { sessionId, previewUrl } = await started(reg, 'alice', { idempotencyKey: 'job-5' });
    const before = tokenOf(previewUrl);
    reg.update('alice', { sessionId, baseRevision: 0, ops: addOp('a'), idempotencyKey: 'a' });
    reg.disable('alice', sessionId);
    // Every token issued after the disable, at the session's current epoch.
    const session = defined(reg.viewerSession(sessionId)).session;
    const after = await signViewerToken(
      'test-signing-key-test-signing-key',
      sessionId,
      session.viewerEpoch,
      new Date(session.expiresAt),
    );
    expect(await reg.finish('alice', sessionId)).toMatchObject({ ok: true, status: 'completed' });
    for (const token of [before, after]) {
      for (const route of ['snapshot', 'frame', 'events', 'access']) {
        const request =
          route === 'access'
            ? new Request(`${ORIGIN}/v1/live/${sessionId}/access`, {
                method: 'POST',
                headers: { host: '127.0.0.1:4555', 'x-live-viewer': token },
              })
            : view(`/v1/live/${sessionId}/${route}`, token);
        expect((await routeLocalLive(reg, request, HOSTS)).status, route).toBe(404);
      }
    }
  });

  it('exchanges the token for an HttpOnly, SameSite=Strict cookie and never reads it from the URL', async () => {
    const reg = registry();
    const session = await started(reg);
    const { sessionId, previewUrl } = session;
    const token = tokenOf(previewUrl);
    const exchange = (headers: Record<string, string>, method = 'POST') =>
      routeLocalLive(
        reg,
        new Request(`${ORIGIN}/v1/live/${sessionId}/access`, {
          method,
          headers: { host: '127.0.0.1:4555', ...headers },
        }),
        HOSTS,
      );
    expect((await exchange({ 'x-live-viewer': 'lv1.0.1.forged' })).status).toBe(404);
    expect((await exchange({ 'x-live-viewer': token }, 'GET')).status).toBe(405);
    const granted = await exchange({ 'x-live-viewer': token });
    expect(granted.status).toBe(204);
    const cookie = granted.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(new RegExp(`^ak_live_viewer=${token.replace(/\./gu, '\\.')}; `, 'u'));
    expect(cookie).toContain(`Path=/v1/live/${sessionId}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    // Loopback is http: no Secure flag, or the browser would drop the cookie.
    expect(cookie).not.toContain('Secure');
    const maxAge = Number(/Max-Age=(\d+)/u.exec(cookie)?.[1]);
    // The cookie ends with the session.
    expect(maxAge).toBe(Math.floor((Date.parse(session.expiresAt) - clockNow.getTime()) / 1000));
    // The cookie alone opens the data routes; the query parameter opens nothing.
    const withCookie = get(`/v1/live/${sessionId}/snapshot`, {
      cookie: `other=1; ak_live_viewer=${token}`,
    });
    expect((await routeLocalLive(reg, withCookie, HOSTS)).status).toBe(200);
    expect(
      (await routeLocalLive(reg, get(`/v1/live/${sessionId}/snapshot?t=${token}`), HOSTS)).status,
    ).toBe(404);
  });

  it('caps open streams per session', async () => {
    const reg = registry();
    const { sessionId, previewUrl } = await started(reg);
    const token = encodeURIComponent(tokenOf(previewUrl));
    const open: Response[] = [];
    for (let index = 0; index < LIVE_LIMITS.streamsPerSession; index += 1) {
      open.push(await routeLocalLive(reg, view(`/v1/live/${sessionId}/events`, token), HOSTS));
    }
    const refused = await routeLocalLive(reg, view(`/v1/live/${sessionId}/events`, token), HOSTS);
    expect(refused.status).toBe(429);
    await open[0]?.body?.cancel();
    expect(
      (await routeLocalLive(reg, view(`/v1/live/${sessionId}/events`, token), HOSTS)).status,
    ).toBe(200);
    for (const response of open.slice(1)) await response.body?.cancel();
  });

  it('answers HEAD on the event stream without opening one or holding a slot', async () => {
    const reg = registry();
    const { sessionId, previewUrl } = await started(reg);
    const token = encodeURIComponent(tokenOf(previewUrl));
    const head = () => {
      const request = view(`/v1/live/${sessionId}/events`, token);
      return routeLocalLive(reg, new Request(request, { method: 'HEAD' }), HOSTS);
    };
    for (let index = 0; index <= LIVE_LIMITS.streamsPerSession; index += 1) {
      const answer = await head();
      expect(answer.status).toBe(200);
      expect(answer.headers.get('content-type')).toContain('text/event-stream');
      expect(answer.body).toBeNull();
    }
    const stream = await routeLocalLive(reg, view(`/v1/live/${sessionId}/events`, token), HOSTS);
    expect(stream.status).toBe(200);
    await stream.body?.cancel();
    reg.disable('alice', sessionId);
    expect((await head()).status).toBe(404);
  });

  it('answers HEAD at the viewer cap with the same refusal, without taking a slot', async () => {
    const reg = registry();
    const { sessionId, previewUrl } = await started(reg);
    const token = encodeURIComponent(tokenOf(previewUrl));
    const open: Response[] = [];
    for (let index = 0; index < LIVE_LIMITS.streamsPerSession; index += 1) {
      open.push(await routeLocalLive(reg, view(`/v1/live/${sessionId}/events`, token), HOSTS));
    }
    const streams = defined(reg.viewerSession(sessionId)).streams;
    expect(streams.open).toBe(LIVE_LIMITS.streamsPerSession);
    const request = view(`/v1/live/${sessionId}/events`, token);
    const head = await routeLocalLive(reg, new Request(request, { method: 'HEAD' }), HOSTS);
    // At the cap HEAD answers with the same refusal GET gets.
    expect(head.status).toBe(429);
    expect(head.headers.get('retry-after')).toBe('10');
    expect(await head.json()).toMatchObject({ code: 'LIVE_LIMIT' });
    // It opened no stream and took no slot.
    expect(streams.open).toBe(LIVE_LIMITS.streamsPerSession);
    for (const response of open) await response.body?.cancel();
  });
});

describe('local live server', () => {
  it('binds loopback only and serves the shell over a real socket', async () => {
    const server = await startLocalLiveServer();
    try {
      expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
      const outcome = await server.registry.start('local', { title: 'Socket' });
      if (!('previewUrl' in outcome)) throw new Error('no preview');
      expect(outcome.previewUrl.startsWith(server.origin)).toBe(true);
      const shell = await fetch(outcome.previewUrl.split('#')[0] ?? '');
      expect(shell.status).toBe(200);
      expect(shell.headers.get('content-type')).toContain('text/html');
    } finally {
      await server.close();
    }
  });
});
