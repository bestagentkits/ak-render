/**
 * The hosted live surface under test: the Worker's real routing, auth and rate
 * limits, with an in-memory Durable Object namespace that runs the real
 * `LiveSessionObject` and `LiveOwnerObject` (one instance per name, its storage
 * and alarm kept in memory, like the platform does per object). Shared by the
 * hosted live suites and the staging smoke script's own test.
 */

import { vi } from 'vitest';
import type {
  DurableObjectId,
  DurableObjectNamespace,
  DurableObjectState,
  DurableObjectStorage,
  DurableObjectStub,
  Env,
  LiveMediaBucket,
  R2Listing,
  R2ObjectHead,
  R2RangedObject,
} from '../../../apps/cloud/src/bindings.js';
import { handleRequest } from '../../../apps/cloud/src/index.js';
import { LiveOwnerObject } from '../../../apps/cloud/src/live-owner-object.js';
import { LiveSessionObject } from '../../../apps/cloud/src/live-session-object.js';
import { activeEntitlements, harness, ORIGIN, TOKEN } from './cloud-worker-harness.js';

export { ORIGIN, TOKEN };

export function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

export const LIVE_KEY = 'test-live-signing-key-0123456789abcdef';
export const OTHER_TOKEN = 'other-tenant-bearer-token';
/** The clock every request and object sees; tests move it forward. */
export const clock = { now: new Date('2026-12-15T12:00:00.000Z') };

/** Back to the start time, between tests. */
export function resetClock(): void {
  clock.now = new Date('2026-12-15T12:00:00.000Z');
}

export class MemoryStorage implements DurableObjectStorage {
  readonly data = new Map<string, unknown>();
  alarm: number | undefined;
  async get<T>(key: string): Promise<T | undefined> {
    return structuredClone(this.data.get(key)) as T | undefined;
  }
  /** Makes the next write naming a matching key throw, storing nothing. */
  failPut: ((key: string) => boolean) | undefined;
  async put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    const entries = typeof key === 'string' ? { [key]: value } : key;
    if (this.failPut !== undefined && Object.keys(entries).some(this.failPut)) {
      this.failPut = undefined;
      throw new Error('injected storage failure');
    }
    if (Object.keys(entries).length > 128) throw new Error('at most 128 keys per put');
    for (const [name, entry] of Object.entries(entries))
      this.data.set(name, structuredClone(entry));
  }
  async delete(key: string | string[]): Promise<boolean> {
    const keys = typeof key === 'string' ? [key] : key;
    if (keys.length > 128) throw new Error('at most 128 keys per delete');
    return keys.map((name) => this.data.delete(name)).includes(true);
  }
  async getAlarm(): Promise<number | null> {
    return this.alarm ?? null;
  }
  async setAlarm(time: number): Promise<void> {
    this.alarm = time;
  }
}

interface FakeObject {
  fetch(request: Request): Promise<Response>;
  alarm(): Promise<void>;
}

export class FakeNamespace<T extends FakeObject> implements DurableObjectNamespace {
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
  /** Deliver the alarm as the platform does: it is no longer set while the handler runs. */
  async fire(name: string): Promise<void> {
    const entry = this.objects.get(name);
    if (entry === undefined) return;
    entry.storage.alarm = undefined;
    await entry.object.alarm();
  }
  /** Simulate an eviction: a new instance over the same storage. */
  evict(name: string): void {
    const entry = this.objects.get(name);
    if (entry === undefined) return;
    entry.object = this.build(entry.storage);
  }
}

/** In-memory hosted media bucket with ranged reads, recording every call. */
export class FakeMediaBucket implements LiveMediaBucket {
  readonly objects = new Map<
    string,
    { bytes: Uint8Array; contentType?: string; meta?: Record<string, string> }
  >();
  readonly calls: { method: string; key: string }[] = [];
  async head(key: string): Promise<R2ObjectHead | null> {
    this.calls.push({ method: 'head', key });
    const entry = this.objects.get(key);
    return entry === undefined ? null : { key, size: entry.bytes.byteLength };
  }
  async get(
    key: string,
    options: { range: { offset: number; length: number } },
  ): Promise<R2RangedObject | null> {
    this.calls.push({ method: 'get', key });
    const entry = this.objects.get(key);
    if (entry === undefined) return null;
    const { offset, length } = options.range;
    const slice = entry.bytes.slice(offset, offset + length);
    return {
      size: entry.bytes.byteLength,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(slice);
          controller.close();
        },
      }),
      arrayBuffer: async () => slice.slice().buffer,
    };
  }
  async put(
    key: string,
    value: ArrayBuffer,
    options: { customMetadata?: Record<string, string>; httpMetadata?: { contentType?: string } },
  ): Promise<unknown> {
    this.calls.push({ method: 'put', key });
    this.objects.set(key, {
      bytes: new Uint8Array(value.slice(0)),
      ...(options.httpMetadata?.contentType === undefined
        ? {}
        : { contentType: options.httpMetadata.contentType }),
      ...(options.customMetadata === undefined ? {} : { meta: options.customMetadata }),
    });
    return {};
  }
  async delete(keys: string | string[]): Promise<void> {
    for (const key of typeof keys === 'string' ? [keys] : keys) {
      this.calls.push({ method: 'delete', key });
      this.objects.delete(key);
    }
  }
  async list(options: { prefix: string; limit?: number }): Promise<R2Listing> {
    const keys = [...this.objects.keys()].filter((key) => key.startsWith(options.prefix)).sort();
    const page = keys.slice(0, options.limit ?? 1000);
    return { objects: page.map((key) => ({ key })), truncated: page.length < keys.length };
  }
}

export function setup(
  options: {
    live?: boolean;
    media?: boolean;
    limits?: NonNullable<Parameters<typeof harness>[0]>['limits'];
  } = {},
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
    (state, env) => new LiveSessionObject(state, env, () => clock.now),
  );
  const owners = new FakeNamespace(
    () => h.env,
    (state, env) => new LiveOwnerObject(state, env, () => clock.now),
  );
  if (options.live !== false) {
    h.env.LIVE_SESSIONS = namespace;
    h.env.LIVE_OWNERS = owners;
    h.env.LIVE_SIGNING_KEY = LIVE_KEY;
  }
  const media = new FakeMediaBucket();
  if (options.media === true) h.env.LIVE_MEDIA = media;
  return { ...h, namespace, owners, media };
}

export async function call(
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
    clock.now,
  );
  return response;
}

/** A viewer read with the token in the header a non-browser client sends; never the URL. */
export async function view(env: Env, path: string, token: string, init: RequestInit = {}) {
  return handleRequest(
    new Request(`${ORIGIN}${path}`, {
      ...init,
      headers: { 'x-live-viewer': token, ...(init.headers as Record<string, string> | undefined) },
    }),
    env,
    clock.now,
  );
}

export async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

export const block = (id: string) => ({ type: 'text', id, text: `Block ${id}` });

export async function startSession(env: Env, extra: Record<string, unknown> = {}) {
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
