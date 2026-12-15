/**
 * The hosted live-preview routes, driven through the Worker's real routing,
 * auth and rate limits, with an in-memory Durable Object namespace that runs
 * the real `LiveSessionObject` (one instance per name, its storage and alarm
 * kept in memory, like the platform does per object).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  DurableObjectId,
  DurableObjectNamespace,
  DurableObjectState,
  DurableObjectStorage,
  DurableObjectStub,
  Env,
} from '../../apps/cloud/src/bindings.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { LiveOwnerObject } from '../../apps/cloud/src/live-owner-object.js';
import { LiveSessionObject } from '../../apps/cloud/src/live-session-object.js';
import { compile } from '../../src/index.js';
import { LIVE_LIMITS } from '../../src/live/live-contract.js';
import { activeEntitlements, harness, ORIGIN, TOKEN } from './support/cloud-worker-harness.js';

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

const LIVE_KEY = 'test-live-signing-key-0123456789abcdef';
const OTHER_TOKEN = 'other-tenant-bearer-token';
let now = new Date('2026-12-15T12:00:00.000Z');

class MemoryStorage implements DurableObjectStorage {
  readonly data = new Map<string, unknown>();
  alarm: number | undefined;
  async get<T>(key: string): Promise<T | undefined> {
    return structuredClone(this.data.get(key)) as T | undefined;
  }
  async put(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value));
  }
  async delete(key: string): Promise<boolean> {
    return this.data.delete(key);
  }
  async setAlarm(time: number): Promise<void> {
    this.alarm = time;
  }
}

interface FakeObject {
  fetch(request: Request): Promise<Response>;
  alarm(): Promise<void>;
}

class FakeNamespace<T extends FakeObject> implements DurableObjectNamespace {
  readonly objects = new Map<string, { object: T; storage: MemoryStorage }>();
  constructor(
    private readonly env: () => Env,
    private readonly create: (state: DurableObjectState, env: Env) => T,
  ) {}
  idFromName(name: string): DurableObjectId {
    return { toString: () => name };
  }
  private build(storage: MemoryStorage): T {
    const state: DurableObjectState = {
      storage,
      blockConcurrencyWhile: (callback) => callback(),
    };
    return this.create(state, this.env());
  }
  get(id: DurableObjectId): DurableObjectStub {
    const name = id.toString();
    let entry = this.objects.get(name);
    if (entry === undefined) {
      const storage = new MemoryStorage();
      entry = { object: this.build(storage), storage };
      this.objects.set(name, entry);
    }
    const object = entry.object;
    return { fetch: (request) => object.fetch(request) };
  }
  /** Simulate an eviction: a new instance over the same storage. */
  evict(name: string): void {
    const entry = this.objects.get(name);
    if (entry === undefined) return;
    entry.object = this.build(entry.storage);
  }
}

function setup(
  options: { live?: boolean; limits?: NonNullable<Parameters<typeof harness>[0]>['limits'] } = {},
) {
  const h = harness(options.limits === undefined ? {} : { limits: options.limits });
  // Two tenants: the bearer decides the subject.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      const user = auth.endsWith(OTHER_TOKEN) ? 'user-2' : 'user-1';
      return new Response(JSON.stringify(activeEntitlements(user)), {
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  const namespace = new FakeNamespace(
    () => h.env,
    (state, env) => new LiveSessionObject(state, env, () => now),
  );
  const owners = new FakeNamespace(
    () => h.env,
    (state, env) => new LiveOwnerObject(state, env, () => now),
  );
  if (options.live !== false) {
    h.env.LIVE_SESSIONS = namespace;
    h.env.LIVE_OWNERS = owners;
    h.env.LIVE_SIGNING_KEY = LIVE_KEY;
  }
  return { ...h, namespace, owners };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  now = new Date('2026-12-15T12:00:00.000Z');
});

async function call(
  env: Env,
  method: string,
  path: string,
  body?: unknown,
  token: string | null = TOKEN,
) {
  const response = await handleRequest(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
    now,
  );
  return response;
}

/** A viewer read with the token in the header a non-browser client sends; never the URL. */
async function view(env: Env, path: string, token: string, init: RequestInit = {}) {
  return handleRequest(
    new Request(`${ORIGIN}${path}`, {
      ...init,
      headers: { 'x-live-viewer': token, ...(init.headers as Record<string, string> | undefined) },
    }),
    env,
    now,
  );
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

const block = (id: string) => ({ type: 'text', id, text: `Block ${id}` });

async function startSession(env: Env, extra: Record<string, unknown> = {}) {
  const response = await call(env, 'POST', '/v1/live', {
    title: 'Cloud live',
    theme: 'swiss-clean',
    ...extra,
  });
  const body = await json(response);
  return {
    response,
    body,
    sessionId: body.sessionId as string,
    token: String(body.previewUrl).split('#t=')[1] ?? '',
  };
}

describe('hosted live preview', () => {
  it('is off without the binding and secret, and never hands out a URL', async () => {
    const { env } = setup({ live: false });
    const response = await call(env, 'POST', '/v1/live', {});
    expect(response.status).toBe(503);
    expect(await json(response)).toMatchObject({ code: 'LIVE_UNAVAILABLE' });
    // An opt-out still answers the ordinary-path hint, with nothing allocated.
    expect(await json(await call(env, 'POST', '/v1/live', { live: false }))).toMatchObject({
      live: false,
    });
  });

  it('needs a bearer to start', async () => {
    const { env } = setup();
    expect((await call(env, 'POST', '/v1/live', {}, null)).status).toBe(401);
  });

  it('starts with a routable preview shell before any block, idempotently', async () => {
    const { env, namespace } = setup();
    const first = await startSession(env, { idempotencyKey: 'job-7' });
    expect(first.response.status).toBe(200);
    expect(first.body).toMatchObject({
      live: true,
      revision: 0,
      status: 'active',
      replayed: false,
    });
    expect(String(first.body.previewUrl)).toMatch(
      new RegExp(`^${ORIGIN}/v1/live/[A-Za-z0-9_-]{22}#t=lv1\\.`, 'u'),
    );
    const shell = await call(env, 'GET', `/v1/live/${first.sessionId}`, undefined, null);
    expect(shell.status).toBe(200);
    expect(shell.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const again = await startSession(env, { idempotencyKey: 'job-7' });
    expect(again.sessionId).toBe(first.sessionId);
    expect(again.body.replayed).toBe(true);
    expect(namespace.objects.size).toBe(1);
  });

  it('allocates no object for live:false or a saved opt-out', async () => {
    const { env, namespace } = setup();
    expect(await json(await call(env, 'POST', '/v1/live', { live: false }))).toMatchObject({
      live: false,
      source: 'request',
    });
    const saved = await call(env, 'PUT', '/v1/live/preferences', { live: false, motion: false });
    expect(await json(saved)).toMatchObject({
      saved: { live: false, motion: false },
      effective: { live: { enabled: false } },
    });
    // A saved opt-out beats a request's opt-in.
    expect(await json(await call(env, 'POST', '/v1/live', { live: true }))).toMatchObject({
      live: false,
      source: 'saved',
    });
    expect(namespace.objects.size).toBe(0);
    // Clearing it brings the default back; motion stays off.
    await call(env, 'PUT', '/v1/live/preferences', { live: null });
    expect(await json(await call(env, 'GET', '/v1/live/preferences'))).toMatchObject({
      saved: { motion: false },
    });
    const started = await startSession(env);
    expect(started.body).toMatchObject({ live: true, motion: false });
  });

  it('commits three blocks, streams them, and finishes with the plain compile hash stored and read back', async () => {
    const { env } = setup();
    const { sessionId, token } = await startSession(env);
    let revision = 0;
    for (const id of ['a', 'b', 'c']) {
      const response = await call(env, 'POST', `/v1/live/${sessionId}/update`, {
        baseRevision: revision,
        ops: [{ op: 'add', path: '/blocks/-', value: block(id) }],
        idempotencyKey: id,
      });
      const body = await json(response);
      expect(response.status, JSON.stringify(body)).toBe(200);
      revision = body.revision as number;
    }
    // A viewer sees every commit in order, without any content.
    const events = await view(env, `/v1/live/${sessionId}/events`, token);
    expect(events.headers.get('content-type')).toContain('text/event-stream');
    const reader = defined(events.body).getReader();
    let text = '';
    while ((text.match(/event: block\.committed/gu) ?? []).length < 3) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    await reader.cancel();
    expect(text).not.toContain('Block a');

    const snapshot = await json(await call(env, 'GET', `/v1/live/${sessionId}/snapshot`));
    expect(snapshot.revision).toBe(3);
    const viewerSnapshot = await json(await view(env, `/v1/live/${sessionId}/snapshot`, token));
    expect(viewerSnapshot.spec).toBeUndefined();

    const receipt = await json(await call(env, 'POST', `/v1/live/${sessionId}/finish`, {}));
    expect(receipt).toMatchObject({
      ok: true,
      status: 'completed',
      revision: 3,
      stored: { verified: true },
    });
    expect(receipt.hash).toBe(compile(snapshot.spec).hash);
    const location = (receipt.stored as { location: string }).location;
    const page = await call(env, 'GET', new URL(location).pathname, undefined, null);
    expect(await page.text()).toBe(compile(snapshot.spec).html);
    expect(await json(await call(env, 'POST', `/v1/live/${sessionId}/finish`, {}))).toMatchObject({
      replayed: true,
    });
  });

  it('refuses stale revisions, rejected patches and duplicate keys with different ops', async () => {
    const { env } = setup();
    const { sessionId } = await startSession(env);
    const add = (id: string, baseRevision: number, key = id) =>
      call(env, 'POST', `/v1/live/${sessionId}/update`, {
        baseRevision,
        ops: [{ op: 'add', path: '/blocks/-', value: block(id) }],
        idempotencyKey: key,
      });
    expect((await add('a', 0)).status).toBe(200);
    const stale = await add('b', 0);
    expect(stale.status).toBe(409);
    expect(await json(stale)).toMatchObject({ code: 'LIVE_CONFLICT', revision: 1 });
    const replay = await add('a', 0, 'a');
    expect(await json(replay)).toMatchObject({ replayed: true, revision: 1 });
    const reused = await add('z', 1, 'a');
    expect(reused.status).toBe(409);
    const rejected = await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 1,
      ops: [{ op: 'add', path: '/blocks/-', value: { type: 'nope' } }],
      idempotencyKey: 'bad',
    });
    expect(rejected.status).toBe(422);
    expect(await json(rejected)).toMatchObject({ code: 'LIVE_REJECTED' });
  });

  it('keeps tenants apart: another subject cannot read, write, finish or cancel', async () => {
    const { env } = setup();
    const { sessionId } = await startSession(env, { idempotencyKey: 'shared-key' });
    for (const [method, path] of [
      ['GET', `/v1/live/${sessionId}/snapshot`],
      ['POST', `/v1/live/${sessionId}/update`],
      ['POST', `/v1/live/${sessionId}/finish`],
      ['POST', `/v1/live/${sessionId}/cancel`],
      ['POST', `/v1/live/${sessionId}/disable`],
    ] as const) {
      const response = await call(
        env,
        method,
        path,
        method === 'POST' ? { baseRevision: 0, ops: [], idempotencyKey: 'x' } : undefined,
        OTHER_TOKEN,
      );
      expect(response.status, path).toBe(404);
    }
    // The same idempotency key under another subject is another session.
    const other = await call(
      env,
      'POST',
      '/v1/live',
      { idempotencyKey: 'shared-key' },
      OTHER_TOKEN,
    );
    expect((await json(other)).sessionId).not.toBe(sessionId);
    // There is no listing route.
    expect((await call(env, 'GET', '/v1/live')).status).toBe(400);
  });

  it('revokes viewers on disable but still finishes an ordinary page', async () => {
    const { env } = setup();
    const { sessionId, token } = await startSession(env);
    await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 0,
      ops: [{ op: 'add', path: '/blocks/-', value: block('a') }],
      idempotencyKey: 'a',
    });
    expect((await view(env, `/v1/live/${sessionId}/frame`, token)).status).toBe(200);
    expect(await json(await call(env, 'POST', `/v1/live/${sessionId}/disable`, {}))).toMatchObject({
      status: 'disabled',
    });
    expect((await view(env, `/v1/live/${sessionId}/frame`, token)).status).toBe(404);
    const update = await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 1,
      ops: [],
      idempotencyKey: 'b',
    });
    expect(await json(update)).toMatchObject({ code: 'LIVE_CLOSED' });
    expect(await json(await call(env, 'POST', `/v1/live/${sessionId}/finish`, {}))).toMatchObject({
      ok: true,
      status: 'completed',
    });
  });

  it('cancels, and expires on its alarm', async () => {
    const { env, namespace } = setup();
    const { sessionId } = await startSession(env);
    expect(await json(await call(env, 'POST', `/v1/live/${sessionId}/cancel`, {}))).toMatchObject({
      status: 'cancelled',
    });
    expect(await json(await call(env, 'POST', `/v1/live/${sessionId}/finish`, {}))).toMatchObject({
      code: 'LIVE_CLOSED',
    });

    const second = await startSession(env);
    const entry = defined(namespace.objects.get(second.sessionId));
    now = new Date(defined(entry.storage.alarm) + 1);
    await entry.object.alarm();
    expect(
      await json(await call(env, 'GET', `/v1/live/${second.sessionId}/snapshot`)),
    ).toMatchObject({ status: 'expired' });
    // After the grace period the object forgets everything.
    now = new Date(defined(entry.storage.alarm) + 1);
    await entry.object.alarm();
    expect(entry.storage.data.size).toBe(0);
  });

  it('survives an object eviction: state persists, a stale cursor gets a snapshot frame', async () => {
    const { env, namespace } = setup();
    const { sessionId, token } = await startSession(env);
    await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 0,
      ops: [{ op: 'add', path: '/blocks/-', value: block('a') }],
      idempotencyKey: 'a',
    });
    namespace.evict(sessionId);
    const response = await view(env, `/v1/live/${sessionId}/events`, token, {
      headers: { 'last-event-id': '2' },
    });
    const reader = defined(response.body).getReader();
    let text = '';
    while (!text.includes('event: snapshot'))
      text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(text).toContain('"revision":1');
    // The writer continues from the persisted revision.
    const next = await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 1,
      ops: [{ op: 'add', path: '/blocks/-', value: block('b') }],
      idempotencyKey: 'b',
    });
    expect(await json(next)).toMatchObject({ ok: true, revision: 2 });
  });

  it('rate-limits writers per subject and viewers per IP', async () => {
    const { env } = setup({ limits: { validate: 1, 'anon-ip': 1 } });
    const { sessionId, token } = await startSession(env);
    const update = () =>
      call(env, 'POST', `/v1/live/${sessionId}/update`, {
        baseRevision: 0,
        ops: [{ op: 'add', path: '/blocks/-', value: block('a') }],
        idempotencyKey: 'k',
      });
    expect((await update()).status).toBe(200);
    expect((await update()).status).toBe(429);
    expect((await view(env, `/v1/live/${sessionId}/snapshot`, token)).status).toBe(200);
    expect((await view(env, `/v1/live/${sessionId}/snapshot`, token)).status).toBe(429);
  });

  it('answers HEAD on the event stream without holding a viewer slot', async () => {
    const { env } = setup();
    const { sessionId, token } = await startSession(env);
    for (let index = 0; index <= LIVE_LIMITS.streamsPerSession; index += 1) {
      const head = await view(env, `/v1/live/${sessionId}/events`, token, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(head.body).toBeNull();
    }
    const stream = await view(env, `/v1/live/${sessionId}/events`, token);
    expect(stream.status).toBe(200);
    await stream.body?.cancel();
  });

  it('answers HEAD at the viewer cap with the same refusal, without taking a slot', async () => {
    const { env, namespace } = setup();
    const { sessionId, token } = await startSession(env);
    const open: Response[] = [];
    for (let index = 0; index < LIVE_LIMITS.streamsPerSession; index += 1) {
      const stream = await view(env, `/v1/live/${sessionId}/events`, token);
      expect(stream.status).toBe(200);
      open.push(stream);
    }
    const object = defined(namespace.objects.get(sessionId)).object as unknown as {
      streams: { open: number };
    };
    expect(object.streams.open).toBe(LIVE_LIMITS.streamsPerSession);
    const head = await view(env, `/v1/live/${sessionId}/events`, token, { method: 'HEAD' });
    // At the cap HEAD answers with the same refusal GET gets.
    expect(head.status).toBe(429);
    expect(head.headers.get('retry-after')).toBe('10');
    expect(await head.json()).toMatchObject({ code: 'LIVE_LIMIT' });
    // It opened no stream and took no slot.
    expect(object.streams.open).toBe(LIVE_LIMITS.streamsPerSession);
    for (const response of open) await response.body?.cancel();
  });

  it('caps open sessions per owner across objects, and frees a slot on cancel, disable, finish and expiry', async () => {
    const { env, owners } = setup();
    const ids: string[] = [];
    for (let index = 0; index < LIVE_LIMITS.sessionsPerOwner; index += 1) {
      const started = await startSession(env);
      expect(started.response.status).toBe(200);
      ids.push(started.sessionId);
    }
    const over = await startSession(env);
    expect(over.response.status).toBe(429);
    expect(over.body).toMatchObject({ ok: false, code: 'LIVE_LIMIT' });
    expect(over.body.previewUrl).toBeUndefined();
    // Another owner has its own count.
    expect((await call(env, 'POST', '/v1/live', {}, OTHER_TOKEN)).status).toBe(200);
    // An idempotent replay of a held session takes no second slot.
    const keyed = defined(ids[0]);
    await call(env, 'POST', `/v1/live/${keyed}/cancel`, {});
    const replayable = await startSession(env, { idempotencyKey: 'hold' });
    expect(replayable.response.status).toBe(200);
    expect((await startSession(env, { idempotencyKey: 'hold' })).body.replayed).toBe(true);
    expect((await startSession(env)).response.status).toBe(429);

    // Each way out of a session gives its slot back.
    const free = async (action: () => Promise<unknown>) => {
      await action();
      const next = await startSession(env);
      expect(next.response.status, JSON.stringify(next.body)).toBe(200);
      expect((await startSession(env)).response.status).toBe(429);
      return next.sessionId;
    };
    await free(() => call(env, 'POST', `/v1/live/${defined(ids[1])}/disable`, {}));
    await free(async () => {
      await call(env, 'POST', `/v1/live/${defined(ids[2])}/update`, {
        baseRevision: 0,
        ops: [{ op: 'add', path: '/blocks/-', value: block('a') }],
        idempotencyKey: 'a',
      });
      await call(env, 'POST', `/v1/live/${defined(ids[2])}/finish`, {});
    });
    // Expiry: every remaining session runs out; the counter forgets them by itself.
    now = new Date(now.getTime() + LIVE_LIMITS.ttlSeconds * 1000 + 1);
    expect((await startSession(env)).response.status).toBe(200);
    // The counter is keyed by a digest, never the subject itself.
    for (const name of owners.objects.keys()) expect(name).toMatch(/^owner:[0-9a-f]{64}$/u);
  });

  it('refuses a reused start key with other options', async () => {
    const { env } = setup();
    const first = await startSession(env, { idempotencyKey: 'job-9' });
    for (const changed of [{ title: 'Other' }, { theme: 'midnight' }, { motion: false }]) {
      const reused = await startSession(env, { idempotencyKey: 'job-9', ...changed });
      expect(reused.response.status).toBe(409);
      expect(reused.body).toMatchObject({ code: 'LIVE_CONFLICT' });
    }
    expect((await startSession(env, { idempotencyKey: 'job-9' })).sessionId).toBe(first.sessionId);
  });

  // Hai start đồng thời cùng key rơi vào cùng một object; request thứ hai không
  // được ghi đè phiên mà request thứ nhất tạo trong lúc chờ counter.
  it('settles concurrent starts with one key: one session, one slot, the winner’s options', async () => {
    const slots = (owners: ReturnType<typeof setup>['owners']) =>
      [...owners.objects.values()].map((entry) =>
        Object.keys((entry.storage.data.get('held') ?? {}) as object),
      );
    const storedFingerprint = (namespace: ReturnType<typeof setup>['namespace'], id: string) =>
      (
        defined(namespace.objects.get(id)).storage.data.get('session') as {
          startFingerprint?: string;
        }
      ).startFingerprint;

    {
      const { env, namespace, owners } = setup();
      const results = await Promise.all([
        startSession(env, { idempotencyKey: 'k1', title: 'A' }),
        startSession(env, { idempotencyKey: 'k1', title: 'B' }),
      ]);
      const statuses = results.map((result) => result.response.status).sort();
      expect(statuses).toEqual([200, 409]);
      const winner = defined(results.find((result) => result.response.status === 200));
      const loser = defined(results.find((result) => result.response.status === 409));
      expect(loser.body).toMatchObject({ ok: false, code: 'LIVE_CONFLICT' });
      expect(loser.body.previewUrl).toBeUndefined();
      expect(winner.body).toMatchObject({ replayed: false });
      // Fingerprint đã lưu là của request thắng: replay của nó vẫn thành công.
      const winnerTitle = results[0] === winner ? 'A' : 'B';
      const loserTitle = winnerTitle === 'A' ? 'B' : 'A';
      const fingerprint = storedFingerprint(namespace, winner.sessionId);
      expect(fingerprint).toBeTypeOf('string');
      const replay = await startSession(env, { idempotencyKey: 'k1', title: winnerTitle });
      expect(replay.body).toMatchObject({ replayed: true, sessionId: winner.sessionId });
      expect(
        (await startSession(env, { idempotencyKey: 'k1', title: loserTitle })).response.status,
      ).toBe(409);
      expect(storedFingerprint(namespace, winner.sessionId)).toBe(fingerprint);
      expect(slots(owners)).toEqual([[winner.sessionId]]);
    }

    {
      const { env, namespace, owners } = setup();
      const results = await Promise.all([
        startSession(env, { idempotencyKey: 'k2' }),
        startSession(env, { idempotencyKey: 'k2' }),
      ]);
      expect(results.map((result) => result.response.status)).toEqual([200, 200]);
      expect(results.map((result) => result.body.replayed).sort()).toEqual([false, true]);
      const [first, second] = results.map((result) => result.sessionId);
      expect(first).toBe(second);
      expect(namespace.objects.size).toBe(1);
      expect(slots(owners)).toEqual([[first]]);
      // Cả hai URL đều mở được cùng một phiên.
      for (const result of results)
        expect(
          (await view(env, `/v1/live/${result.sessionId}/snapshot`, result.token)).status,
        ).toBe(200);
    }
  });

  it('never replays a disabled session, and a disabled-then-finished session stays closed to viewers', async () => {
    const { env } = setup();
    const { sessionId, token } = await startSession(env, { idempotencyKey: 'job-10' });
    await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 0,
      ops: [{ op: 'add', path: '/blocks/-', value: block('a') }],
      idempotencyKey: 'a',
    });
    await call(env, 'POST', `/v1/live/${sessionId}/disable`, {});
    const replay = await startSession(env, { idempotencyKey: 'job-10' });
    expect(replay.response.status).toBe(409);
    expect(replay.body).toMatchObject({ code: 'LIVE_CLOSED' });
    expect(replay.body.previewUrl).toBeUndefined();
    expect(await json(await call(env, 'POST', `/v1/live/${sessionId}/finish`, {}))).toMatchObject({
      status: 'completed',
    });
    for (const route of ['snapshot', 'frame', 'events']) {
      expect((await view(env, `/v1/live/${sessionId}/${route}`, token)).status, route).toBe(404);
    }
  });

  it('exchanges the viewer token for a Secure, HttpOnly, SameSite=Strict cookie; the URL carries nothing', async () => {
    const { env } = setup();
    const { sessionId, token } = await startSession(env);
    const granted = await view(env, `/v1/live/${sessionId}/access`, token, { method: 'POST' });
    expect(granted.status).toBe(204);
    const cookie = granted.headers.get('set-cookie') ?? '';
    for (const part of [
      `ak_live_viewer=${token}`,
      `Path=/v1/live/${sessionId}`,
      'HttpOnly',
      'SameSite=Strict',
      'Secure',
    ]) {
      expect(cookie).toContain(part);
    }
    expect((await view(env, `/v1/live/${sessionId}/access`, token)).status).toBe(400);
    const withCookie = await handleRequest(
      new Request(`${ORIGIN}/v1/live/${sessionId}/snapshot`, {
        headers: { cookie: `ak_live_viewer=${token}` },
      }),
      env,
      now,
    );
    expect(withCookie.status).toBe(200);
    expect(
      (await call(env, 'GET', `/v1/live/${sessionId}/snapshot?t=${token}`, undefined, null)).status,
    ).toBe(404);
  });

  it('refuses a forged viewer token and public visibility', async () => {
    const { env } = setup();
    const { sessionId } = await startSession(env);
    expect(
      (await view(env, `/v1/live/${sessionId}/snapshot`, 'lv1.0.9999999999.forged')).status,
    ).toBe(404);
    expect((await call(env, 'POST', '/v1/live', { visibility: 'share' })).status).toBe(400);
  });
});
