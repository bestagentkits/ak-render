/**
 * One contract suite, run against every destination backend: the hosted R2
 * backend (over the in-memory bucket) and the local folder export. A new
 * provider joins by adding one line to BACKENDS.
 */

import { createHash } from 'node:crypto';
import {
  type Dirent,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { r2Backend } from '../../apps/cloud/src/destinations.js';
import type { DestinationAccess } from '../../src/publish/destination/destination.js';
import {
  createFileDestinationBackend,
  defaultStoreDir,
} from '../../src/publish/destination/destination-file-backend.js';
import {
  listVersions,
  resolvePublic,
  revoke,
  rollback,
  setVisibility,
} from '../../src/publish/destination/destination-operations.js';
import { namespaceOf } from '../../src/publish/destination/destination-path.js';
import { createDestinationStore } from '../../src/publish/destination/destination-store.js';
import type {
  DestinationBackend,
  DestinationPolicy,
} from '../../src/publish/destination/destination-types.js';
import { publish } from '../../src/publish/publish.js';
import { publishFailure } from '../../src/publish/publish-failure.js';
import type { PublishOptions } from '../../src/publish/publish-types.js';
import { FakeR2, SPEC } from './support/cloud-worker-harness.js';

const sha256 = (text: string) =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const BASE = 'https://reports.example.test';

const POLICY: DestinationPolicy = {
  name: 'daily',
  baseUrl: BASE,
  visibilities: ['private', 'public'],
  retention: { mode: 'until-revoked', keepVersions: 2 },
};

const folders: string[] = [];
// The local backend's default store lives in the user's state folder: keep it
// in a temporary one so tests never write into the real home directory.
const stateHome = mkdtempSync(join(tmpdir(), 'ak-render-state-'));
beforeAll(() => {
  vi.stubEnv('XDG_STATE_HOME', stateHome);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(stateHome, { recursive: true, force: true });
});
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const BACKENDS: Record<string, () => DestinationBackend> = {
  r2: () => {
    const env = { RENDER_SHARES: new FakeR2(), REPORTS: new FakeR2() } as never;
    const backend = r2Backend(env, {
      name: 'daily',
      bucket: 'REPORTS',
      visibilities: ['private', 'public'],
      keepVersions: 2,
    });
    if (backend === undefined) throw new Error('no backend');
    return backend;
  },
  local: () => {
    const folder = mkdtempSync(join(tmpdir(), 'ak-render-destination-'));
    folders.push(folder);
    return createFileDestinationBackend(folder);
  },
};

const specTitled = (title: string) => ({
  ...SPEC,
  meta: { title },
  blocks: [{ type: 'hero', title }],
});

describe.each(Object.keys(BACKENDS))('destination contract: %s', (name) => {
  function setup(policy: DestinationPolicy = POLICY) {
    const backend = BACKENDS[name]?.() as DestinationBackend;
    let now = NOW;
    const access = (
      subject = 'user-1',
      over: Partial<DestinationAccess> = {},
    ): DestinationAccess => ({
      backend,
      policy,
      subject,
      clock: () => now,
      ...over,
    });
    const send = async (
      title: string,
      options: Partial<PublishOptions> & {
        path?: string;
        subject?: string;
        backend?: DestinationBackend;
      } = {},
    ) => {
      const made = await createDestinationStore({
        ...access(
          options.subject ?? 'user-1',
          options.backend === undefined ? {} : { backend: options.backend },
        ),
        path: options.path ?? 'ai/2026-10-19',
      });
      if (!made.ok) return { ok: false as const, made };
      const { path: _path, subject: _subject, backend: _backend, ...rest } = options;
      return publish({ spec: specTitled(title) }, { store: made.store, clock: () => now, ...rest });
    };
    const serve = (rest: string, at = now) => resolvePublic(backend, policy, rest, at);
    return { backend, access, send, serve, tick: (ms: number) => (now += ms) };
  }

  it('publishes a version behind a canonical URL with a complete receipt', async () => {
    const { send, serve } = setup();
    const receipt = await send('Daily one', { visibility: 'public' });
    const ns = await namespaceOf('user-1', undefined);
    expect(receipt).toMatchObject({
      ok: true,
      status: 'published',
      visibility: 'public',
      canonicalUrl: `${BASE}/${ns}/ai/2026-10-19/`,
      path: 'ai/2026-10-19',
      store: { provider: name, destination: 'daily' },
      verifiedAt: '2026-12-14T12:00:00.000Z',
      retentionPolicy: { mode: 'until-revoked', keepVersions: 2 },
    });
    const { version, artifactHash, versionUrl } = receipt as unknown as Record<string, string>;
    expect(version).toBe(String(artifactHash).slice(7, 23));
    expect(versionUrl).toBe(`${BASE}/${ns}/ai/2026-10-19/_v/${version}.html`);
    const served = await serve(`${ns}/ai/2026-10-19/`);
    expect(served.ok && sha256(served.html)).toBe(artifactHash);
  });

  it('returns the same version for the same content and key, a new one for new content', async () => {
    const { send, access } = setup();
    const first = await send('Same', { idempotencyKey: 'day-1', visibility: 'public' });
    const again = await send('Same', { idempotencyKey: 'day-1', visibility: 'public' });
    expect(again).toEqual({ ...first, replayed: true });
    const unkeyed = await send('Same', { visibility: 'public' });
    expect(unkeyed).toMatchObject({
      ok: true,
      version: (first as { version: string }).version,
      replayed: true,
    });
    const conflict = await send('Changed', { idempotencyKey: 'day-1', visibility: 'public' });
    expect(conflict).toMatchObject({ ok: false, failure: { code: 'IDEMPOTENCY_CONFLICT' } });
    const changed = await send('Changed', { visibility: 'public' });
    expect(changed).toMatchObject({
      ok: true,
      previousVersion: (first as { version: string }).version,
    });
    expect((changed as { version: string }).version).not.toBe(
      (first as { version: string }).version,
    );
    const state = await listVersions(access(), 'ai/2026-10-19');
    expect(state.ok && state.value.versions.map((entry) => entry.current)).toEqual([true, false]);
  });

  it('never makes a private report public, and moves between visibilities only explicitly', async () => {
    const { send, serve, access } = setup();
    const ns = await namespaceOf('user-1', undefined);
    const privateReceipt = await send('Quiet');
    expect(privateReceipt).toMatchObject({
      ok: true,
      status: 'saved-private',
      visibility: 'private',
      shared: false,
    });
    expect(await serve(`${ns}/ai/2026-10-19/`)).toEqual({ ok: false, status: 404 });
    const opened = await setVisibility(access(), 'ai/2026-10-19', 'public');
    expect(opened).toMatchObject({ ok: true, value: { visibility: 'public' } });
    expect((await serve(`${ns}/ai/2026-10-19/`)).ok).toBe(true);
    // A republish without visibility narrows to private; it never widens.
    await send('Quiet again');
    expect(await serve(`${ns}/ai/2026-10-19/`)).toEqual({ ok: false, status: 404 });
    const closed = setup({ ...POLICY, visibilities: ['private'] });
    const refused = await closed.send('No public', { visibility: 'public' });
    expect(refused).toMatchObject({ ok: false, failure: { code: 'DESTINATION_FORBIDDEN' } });
    const flip = await setVisibility(closed.access(), 'ai/2026-10-19', 'public');
    expect(flip).toMatchObject({ ok: false, failure: { code: 'DESTINATION_FORBIDDEN' } });
  });

  it('rolls back to a kept version and prunes beyond keepVersions', async () => {
    const { send, serve, access } = setup();
    const ns = await namespaceOf('user-1', undefined);
    const receipts = [];
    for (const title of ['One', 'Two', 'Three', 'Four'])
      receipts.push(await send(title, { visibility: 'public' }));
    const versions = receipts.map((receipt) => (receipt as { version: string }).version);
    const state = await listVersions(access(), 'ai/2026-10-19');
    expect(state.ok && state.value.versions.map((entry) => entry.version)).toEqual([
      versions[3],
      versions[2],
      versions[1],
    ]);
    // The oldest version left the history and its bytes are gone.
    expect(await serve(`${ns}/ai/2026-10-19/_v/${versions[0]}.html`)).toEqual({
      ok: false,
      status: 404,
    });
    const back = await rollback(access(), 'ai/2026-10-19');
    expect(back).toMatchObject({ ok: true, value: { version: versions[2] } });
    const served = await serve(`${ns}/ai/2026-10-19/`);
    expect(served.ok && sha256(served.html)).toBe(
      (receipts[2] as { artifactHash: string }).artifactHash,
    );
    const pinned = await rollback(access(), 'ai/2026-10-19', versions[1]);
    expect(pinned).toMatchObject({ ok: true, value: { version: versions[1] } });
    expect(await rollback(access(), 'ai/2026-10-19', versions[0])).toMatchObject({
      ok: false,
      failure: { code: 'NOT_FOUND' },
    });
  });

  it('revokes one superseded version or the whole path', async () => {
    const { send, serve, access, backend } = setup();
    const ns = await namespaceOf('user-1', undefined);
    const one = (await send('One', { visibility: 'public' })) as { version: string };
    const two = (await send('Two', { visibility: 'public' })) as { version: string };
    expect(await revoke(access(), 'ai/2026-10-19', two.version)).toMatchObject({
      ok: false,
      failure: { code: 'BAD_REQUEST' },
    });
    expect(await revoke(access(), 'ai/2026-10-19', one.version)).toMatchObject({ ok: true });
    expect(await serve(`${ns}/ai/2026-10-19/_v/${one.version}.html`)).toEqual({
      ok: false,
      status: 404,
    });
    expect((await serve(`${ns}/ai/2026-10-19/`)).ok).toBe(true);
    expect(await revoke(access(), 'ai/2026-10-19')).toMatchObject({ ok: true });
    expect(await serve(`${ns}/ai/2026-10-19/`)).toEqual({ ok: false, status: 404 });
    expect(await backend.list(`${ns}/ai/2026-10-19/_v/`)).toEqual([]);
    expect(await listVersions(access(), 'ai/2026-10-19')).toMatchObject({
      ok: false,
      failure: { code: 'NOT_FOUND' },
    });
  });

  it('isolates tenants: another subject gets its own namespace and cannot touch the first', async () => {
    const { send, serve, access } = setup();
    const mine = (await send('Mine', { visibility: 'public' })) as {
      canonicalUrl: string;
      artifactHash: string;
    };
    const theirs = (await send('Theirs', { visibility: 'public', subject: 'user-2' })) as {
      canonicalUrl: string;
    };
    expect(theirs.canonicalUrl).not.toBe(mine.canonicalUrl);
    for (const operation of [
      listVersions(access('user-2'), 'ai/2026-10-19'),
      rollback(access('user-2'), 'ai/2026-10-19'),
      revoke(access('user-2'), 'ai/2026-10-19'),
    ]) {
      // user-2 sees its own path; it never resolves user-1's.
      const outcome = await operation;
      if (outcome.ok) expect(outcome.value.canonicalUrl).toBe(theirs.canonicalUrl);
    }
    const served = await serve(mine.canonicalUrl.slice(BASE.length + 1));
    expect(served.ok && sha256(served.html)).toBe(mine.artifactHash);
    // A single-owner destination refuses everyone else before writing.
    const single = setup({ ...POLICY, owner: 'user-1' });
    expect(await single.send('Intruder', { subject: 'user-2' })).toMatchObject({
      ok: false,
      made: { failure: { code: 'DESTINATION_FORBIDDEN' } },
    });
    // An alias owned by someone else (a colliding or forged record) is never moved.
    const owned = await single.send('Owner', { visibility: 'public' });
    expect(owned).toMatchObject({ ok: true, canonicalUrl: `${BASE}/ai/2026-10-19/` });
    const alias = await single.backend.get('ai/2026-10-19/_alias.json');
    const record = JSON.parse(alias?.body ?? '{}') as Record<string, unknown>;
    await single.backend.put(
      'ai/2026-10-19/_alias.json',
      JSON.stringify({ ...record, owner: 'user-9' }),
      {
        contentType: 'application/json',
      },
    );
    expect(await single.send('Overwrite', { visibility: 'public' })).toMatchObject({
      ok: false,
      failure: { code: 'DESTINATION_FORBIDDEN' },
    });
    expect(await rollback(single.access(), 'ai/2026-10-19')).toMatchObject({
      ok: false,
      failure: { code: 'NOT_FOUND' },
    });
  });

  it.each([
    '../etc/passwd',
    'a/../../b',
    '/',
    'a//b',
    'ai/_v',
    'ai/%2e%2e/x',
    'AI/Upper',
    'a\\b',
    'ai/.hidden',
    'x/'.repeat(9),
    '',
    'index.html',
    'ai/index.html',
    'ai/index.html/x',
  ])('refuses the path %j before writing anything', async (path) => {
    const { send } = setup();
    const result = await send('Bad', { path });
    expect(result).toMatchObject({ ok: false, made: { failure: { code: 'BAD_REQUEST' } } });
  });

  it('reports an upload failure without success and leaves the alias where it was', async () => {
    const { send, serve, backend } = setup();
    const ns = await namespaceOf('user-1', undefined);
    const first = (await send('Stable', { visibility: 'public' })) as { artifactHash: string };
    const failing: DestinationBackend = {
      ...backend,
      put: async (key, body, options) => {
        if (key.endsWith('.html')) throw new Error('upload refused');
        return backend.put(key, body, options);
      },
    };
    const failed = await send('Broken', { visibility: 'public', backend: failing });
    expect(failed).toMatchObject({
      ok: false,
      status: 'failed',
      failure: { code: 'STORAGE_UNAVAILABLE' },
    });
    expect(failed).not.toHaveProperty('canonicalUrl');
    const served = await serve(`${ns}/ai/2026-10-19/`);
    expect(served.ok && sha256(served.html)).toBe(first.artifactHash);
  });

  it('repairs a partial write on the next attempt and never reports a torn page', async () => {
    const { send, backend } = setup();
    let torn = 0;
    const tearing: DestinationBackend = {
      ...backend,
      put: async (key, body, options) => {
        if (key.endsWith('.html') && torn === 0) {
          torn += 1;
          return backend.put(key, body.slice(0, 100), options);
        }
        return backend.put(key, body, options);
      },
    };
    const receipt = await send('Torn', { visibility: 'public', backend: tearing });
    expect(receipt).toMatchObject({ ok: true, attempts: { store: 2 } });
    const once: DestinationBackend = {
      ...backend,
      put: async (key, body, options) =>
        backend.put(key, key.endsWith('.html') ? body.slice(0, 50) : body, options),
    };
    const never = await send('Always torn', {
      visibility: 'public',
      backend: once,
      storeAttempts: 2,
    });
    expect(never).toMatchObject({ ok: false, failure: { code: 'VERIFY_FAILED' } });
  });

  it('reports an interrupted promotion as a failure and keeps serving the earlier version', async () => {
    const { send, serve, backend } = setup();
    const ns = await namespaceOf('user-1', undefined);
    const first = (await send('Before', { visibility: 'public' })) as { artifactHash: string };
    const interrupted: DestinationBackend = {
      ...backend,
      put: async (key, body, options) => {
        if (key.endsWith('_alias.json')) throw new Error('connection reset');
        return backend.put(key, body, options);
      },
    };
    const failed = await send('After', { visibility: 'public', backend: interrupted });
    expect(failed).toMatchObject({ ok: false, failure: { code: 'STORAGE_UNAVAILABLE' } });
    const racing: DestinationBackend = {
      ...backend,
      put: async (key, body, options) =>
        key.endsWith('_alias.json') ? undefined : backend.put(key, body, options),
    };
    const lost = await send('Lost race', {
      visibility: 'public',
      backend: racing,
      storeAttempts: 1,
    });
    expect(lost).toMatchObject({
      ok: false,
      failure: { code: 'PROMOTION_FAILED', retryable: true },
    });
    const served = await serve(`${ns}/ai/2026-10-19/`);
    expect(served.ok && sha256(served.html)).toBe(first.artifactHash);
  });

  it('serializes concurrent publishes through the alias without losing a version', async () => {
    const { send, access } = setup({
      ...POLICY,
      retention: { mode: 'until-revoked', keepVersions: 5 },
    });
    const results = await Promise.all(
      ['A', 'B', 'C'].map((title) => send(title, { visibility: 'public' })),
    );
    for (const result of results) expect(result).toMatchObject({ ok: true });
    const state = await listVersions(access(), 'ai/2026-10-19');
    const kept = state.ok ? state.value.versions.map((entry) => entry.version).sort() : [];
    expect(kept).toEqual(results.map((result) => (result as { version: string }).version).sort());
  });

  it('keeps a public report retrievable long after preview TTLs, and expires it only by policy', async () => {
    const { send, serve, tick } = setup();
    const ns = await namespaceOf('user-1', undefined);
    const receipt = (await send('Durable', { visibility: 'public' })) as { artifactHash: string };
    tick(400 * DAY);
    const served = await serve(`${ns}/ai/2026-10-19/`);
    expect(served.ok && sha256(served.html)).toBe(receipt.artifactHash);
    const dated = setup({ ...POLICY, retention: { mode: 'days', days: 90, keepVersions: 2 } });
    const expiring = await dated.send('Dated', { visibility: 'public' });
    expect(expiring).toMatchObject({
      retentionPolicy: { mode: 'days', days: 90, expiresAt: '2027-03-14T12:00:00.000Z' },
    });
    expect((await dated.serve(`${ns}/ai/2026-10-19/`, NOW + 89 * DAY)).ok).toBe(true);
    expect(await dated.serve(`${ns}/ai/2026-10-19/`, NOW + 91 * DAY)).toEqual({
      ok: false,
      status: 410,
    });
  });

  it('reads a trailing index.html as the path itself, never as a path of that name', async () => {
    const { send, serve } = setup();
    const ns = await namespaceOf('user-1', undefined);
    const receipt = (await send('Indexed', { path: 'ai', visibility: 'public' })) as {
      artifactHash: string;
    };
    const viaIndex = await serve(`${ns}/ai/index.html`);
    expect(viaIndex.ok && sha256(viaIndex.html)).toBe(receipt.artifactHash);
    expect(await serve(`${ns}/ai/index.html/`)).toEqual({ ok: false, status: 404 });
    expect(await send('Shadow', { path: 'ai/index.html', visibility: 'public' })).toMatchObject({
      ok: false,
      made: { failure: { code: 'BAD_REQUEST' } },
    });
  });

  it('stores the Page Spec only when asked', async () => {
    const { send, backend } = setup();
    const ns = await namespaceOf('user-1', undefined);
    const plain = (await send('No spec')) as { version: string };
    expect(await backend.list(`${ns}/ai/2026-10-19/_v/`)).toEqual([
      `${ns}/ai/2026-10-19/_v/${plain.version}.html`,
    ]);
    const kept = (await send('With spec', { retainSpec: true })) as {
      version: string;
      spec: string;
    };
    expect(kept.spec).toBe(`${ns}/ai/2026-10-19/_v/${kept.version}.spec.json`);
    expect(JSON.parse((await backend.get(kept.spec))?.body ?? '{}')).toMatchObject({
      meta: { title: 'With spec' },
    });
  });
});

/** Every file under `folder`, relative to it. */
function filesUnder(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return (readdirSync(folder, { recursive: true, withFileTypes: true }) as Dirent[])
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

describe('local export folder', () => {
  function exportFolder() {
    const parent = mkdtempSync(join(tmpdir(), 'ak-render-export-'));
    folders.push(parent);
    const served = join(parent, 'site');
    const backend = createFileDestinationBackend(served);
    const access: DestinationAccess = {
      backend,
      policy: { ...POLICY, owner: 'me', retention: { mode: 'until-revoked', keepVersions: 1 } },
      subject: 'me',
    };
    const send = async (title: string, options: Partial<PublishOptions> = {}, over = access) => {
      const made = await createDestinationStore({ ...over, path: 'ai/2026-10-19' });
      if (!made.ok) throw new Error('refused');
      return publish({ spec: specTitled(title) }, { store: made.store, ...options });
    };
    return { parent, served, store: defaultStoreDir(served), backend, access, send };
  }

  it('keeps a private report out of the served folder entirely', async () => {
    const { served, store, send } = exportFolder();
    const receipt = await send('Private');
    expect(receipt).toMatchObject({ ok: true, status: 'saved-private' });
    expect(filesUnder(served)).toEqual([]);
    expect(filesUnder(store)).toContain(`ai/2026-10-19/_v/${receipt.version}.html`);
    expect(filesUnder(store)).toContain('ai/2026-10-19/_alias.json');
  });

  it('mirrors only public versions, and removes them when the path goes private or is revoked', async () => {
    const { served, access, send } = exportFolder();
    const one = await send('One', { visibility: 'public' });
    const two = await send('Two', { visibility: 'public' });
    expect(filesUnder(served)).toEqual(
      [
        'ai/2026-10-19/index.html',
        `ai/2026-10-19/_v/${one.version}.html`,
        `ai/2026-10-19/_v/${two.version}.html`,
      ].sort(),
    );
    const index = join(served, 'ai/2026-10-19/index.html');
    expect(sha256(readFileSync(index, 'utf8'))).toBe(two.artifactHash);
    // keepVersions 1: a third version prunes the first, from the store and the mirror.
    const three = await send('Three', { visibility: 'public' });
    expect(filesUnder(served)).toEqual(
      [
        'ai/2026-10-19/index.html',
        `ai/2026-10-19/_v/${two.version}.html`,
        `ai/2026-10-19/_v/${three.version}.html`,
      ].sort(),
    );
    await setVisibility(access, 'ai/2026-10-19', 'private');
    expect(filesUnder(served)).toEqual([]);
    expect(existsSync(join(served, 'ai'))).toBe(false);
    await setVisibility(access, 'ai/2026-10-19', 'public');
    expect(filesUnder(served)).toHaveLength(3);
    await revoke(access, 'ai/2026-10-19');
    expect(filesUnder(served)).toEqual([]);
  });

  /** Every file under `folder` with its bytes, for byte-identical checks. */
  const bytesUnder = (folder: string) =>
    Object.fromEntries(filesUnder(folder).map((name) => [name, readFileSync(join(folder, name))]));

  it("refuses another store's pages before writing, and its mirror never deletes them", async () => {
    const { parent, served, store, access, send } = exportFolder();
    const one = await send('One', { visibility: 'public' });
    expect(one).toMatchObject({ ok: true, status: 'published' });
    const before = bytesUnder(served);
    const otherStore = join(parent, 'other-store');
    const other = createFileDestinationBackend(served, { storeDir: otherStore });
    const otherAccess = { ...access, backend: other };
    for (const visibility of ['public', 'private'] as const) {
      const made = await createDestinationStore({ ...otherAccess, path: 'ai/2026-10-19' });
      if (!made.ok) throw new Error('refused');
      const refused = await publish({ spec: specTitled('Two') }, { store: made.store, visibility });
      expect(refused).toMatchObject({ ok: false, failure: { code: 'STORE_MISMATCH' } });
      expect(refused.failure?.message).toContain('ai/2026-10-19/index.html');
    }
    // Clearing removes only files the store recorded writing: none here.
    expect(await other.mirror?.('ai/2026-10-19', undefined)).toBeUndefined();
    expect(bytesUnder(served)).toEqual(before);
    expect(filesUnder(otherStore).filter((name) => name.endsWith('_alias.json'))).toEqual([]);
    // A path holding nothing is free for any store, and touches no other path.
    const made = await createDestinationStore({ ...otherAccess, path: 'news' });
    if (!made.ok) throw new Error('refused');
    const news = await publish(
      { spec: specTitled('News') },
      { store: made.store, visibility: 'public' },
    );
    expect(news).toMatchObject({ ok: true, status: 'published' });
    for (const [name, bytes] of Object.entries(before))
      expect(readFileSync(join(served, name))).toEqual(bytes);
    // The first store still owns its path.
    expect(await send('Three', { visibility: 'public' })).toMatchObject({ ok: true });
    expect(filesUnder(store)).toContain('ai/2026-10-19/.served.json');
  });

  it('refuses a hand-written page at the path, whether the publish is private or public', async () => {
    const { served, store, access } = exportFolder();
    mkdirSync(join(served, 'about'), { recursive: true });
    writeFileSync(join(served, 'about/index.html'), '<h1>mine</h1>\n');
    for (const visibility of ['private', 'public'] as const) {
      const made = await createDestinationStore({ ...access, path: 'about' });
      if (!made.ok) throw new Error('refused');
      const refused = await publish(
        { spec: specTitled('About') },
        { store: made.store, visibility },
      );
      expect(refused).toMatchObject({
        ok: false,
        failure: { code: 'STORE_MISMATCH', retryable: false },
      });
    }
    expect(bytesUnder(served)).toEqual({ 'about/index.html': Buffer.from('<h1>mine</h1>\n') });
    expect(existsSync(join(store, 'about/_alias.json'))).toBe(false);
  });

  it('treats its own page edited after mirroring as not its own', async () => {
    const { served, send } = exportFolder();
    await send('One', { visibility: 'public' });
    writeFileSync(join(served, 'ai/2026-10-19/index.html'), '<p>edited by hand</p>\n');
    const before = bytesUnder(served);
    const refused = await send('Two', { visibility: 'public' });
    expect(refused).toMatchObject({ ok: false, failure: { code: 'STORE_MISMATCH' } });
    expect(bytesUnder(served)).toEqual(before);
  });

  it('answers a store that lost the race to the mirror with STORE_MISMATCH and aliasMoved', async () => {
    const { served, access, backend, send } = exportFolder();
    const foreign = join(served, 'ai/2026-10-19/index.html');
    // Another store writes its page between this store's check and its mirror.
    const raced: DestinationBackend = {
      ...backend,
      mirror: async (root, view) => {
        mkdirSync(join(served, 'ai/2026-10-19'), { recursive: true });
        writeFileSync(foreign, '<p>the other store</p>\n');
        return backend.mirror?.(root, view);
      },
    };
    const lost = await send('Late', { visibility: 'public' }, { ...access, backend: raced });
    expect(lost).toMatchObject({
      ok: false,
      failure: {
        code: 'STORE_MISMATCH',
        retryable: false,
        details: { aliasMoved: true, visibility: 'public' },
      },
    });
    expect(lost.failure?.remediation).not.toContain('run the same command again');
    expect(lost.failure?.remediation).toContain('destination revoke');
    // The versions this call created were taken back; the other page is untouched.
    expect(bytesUnder(served)).toEqual({
      'ai/2026-10-19/index.html': Buffer.from('<p>the other store</p>\n'),
    });
    // Revoking resets this store's alias and leaves the other page alone.
    expect(await revoke(access, 'ai/2026-10-19')).toMatchObject({ ok: true });
    expect(await listVersions(access, 'ai/2026-10-19')).toMatchObject({
      ok: false,
      failure: { code: 'NOT_FOUND' },
    });
    expect(readFileSync(foreign, 'utf8')).toBe('<p>the other store</p>\n');
  });

  it('reports a failed mirror as MIRROR_FAILED that says the alias moved, and repairs on retry', async () => {
    const { served, access, backend, send } = exportFolder();
    const first = await send('First', { visibility: 'public' });
    const broken: DestinationBackend = {
      ...backend,
      mirror: async () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      },
    };
    const failed = await send('Second', { visibility: 'public' }, { ...access, backend: broken });
    expect(failed).toMatchObject({
      ok: false,
      phase: 'store',
      failure: {
        code: 'MIRROR_FAILED',
        retryable: false,
        details: { aliasMoved: true, visibility: 'public' },
      },
      attempts: { store: 1 },
    });
    expect(failed.failure?.message).toMatch(/alias now serves version [0-9a-f]{16} \(public\)/u);
    expect(failed.failure?.message).toContain('ENOSPC');
    expect(failed.failure?.remediation).not.toContain('no URL was issued');
    const state = await listVersions(access, 'ai/2026-10-19');
    expect(state.ok && state.value.version).not.toBe(first.version);
    expect(sha256(readFileSync(join(served, 'ai/2026-10-19/index.html'), 'utf8'))).toBe(
      first.artifactHash,
    );
    const repaired = await send('Second', { visibility: 'public' });
    expect(repaired).toMatchObject({ ok: true, status: 'published' });
    expect(sha256(readFileSync(join(served, 'ai/2026-10-19/index.html'), 'utf8'))).toBe(
      repaired.artifactHash,
    );
    const hidden = await setVisibility({ ...access, backend: broken }, 'ai/2026-10-19', 'private');
    expect(hidden).toMatchObject({ ok: false, failure: { code: 'MIRROR_FAILED' } });
  });

  it('keeps the alias when a revoke cannot clear the served folder, so revoking again finishes', async () => {
    const { served, store, access, backend, send } = exportFolder();
    await send('One', { visibility: 'public' });
    await send('Two', { visibility: 'public' });
    let failures = 1;
    const flaky: DestinationBackend = {
      ...backend,
      mirror: async (root, view) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error('another command is updating this path; try again');
        }
        return backend.mirror?.(root, view);
      },
    };
    const first = await revoke({ ...access, backend: flaky }, 'ai/2026-10-19');
    expect(first).toMatchObject({
      ok: false,
      failure: { code: 'MIRROR_FAILED', details: { aliasMoved: false } },
    });
    const failure = first.ok ? undefined : publishFailure(first.failure);
    expect(failure?.message).toContain('the path was not revoked');
    expect(failure?.remediation).not.toContain('rewrites the folder from the stored state');
    expect(failure?.remediation).toContain('destination revoke');
    // Nothing was revoked: the path is still found and still served.
    expect(await listVersions(access, 'ai/2026-10-19')).toMatchObject({ ok: true });
    expect(filesUnder(served)).toHaveLength(3);
    expect(await revoke({ ...access, backend: flaky }, 'ai/2026-10-19')).toMatchObject({
      ok: true,
    });
    expect(existsSync(join(served, 'ai'))).toBe(false);
    expect(existsSync(join(store, 'ai/2026-10-19/.served.json'))).toBe(false);
    expect(filesUnder(store).filter((name) => name.startsWith('ai/'))).toEqual([]);
  });

  it('clears served files a revoke left behind after the alias was already gone', async () => {
    const { served, store, access, backend, send } = exportFolder();
    await send('One', { visibility: 'public' });
    let calls = 0;
    // The first clear succeeds; the one after the alias is deleted fails.
    const lateFailure: DestinationBackend = {
      ...backend,
      mirror: async () => {
        calls += 1;
        if (calls === 1) return undefined;
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      },
    };
    const first = await revoke({ ...access, backend: lateFailure }, 'ai/2026-10-19');
    expect(first).toMatchObject({
      ok: false,
      failure: { code: 'MIRROR_FAILED', details: { aliasMoved: true } },
    });
    const failure = first.ok ? undefined : publishFailure(first.failure);
    expect(failure?.remediation).not.toContain('rewrites the folder from the stored state');
    expect(filesUnder(served)).toHaveLength(2);
    expect(existsSync(join(store, 'ai/2026-10-19/_alias.json'))).toBe(false);
    const again = await revoke(access, 'ai/2026-10-19');
    expect(again).toMatchObject({ ok: true, value: { version: '', revoked: { objects: 0 } } });
    expect(filesUnder(served)).toEqual([]);
    expect(existsSync(join(store, 'ai/2026-10-19/.served.json'))).toBe(false);
    // With nothing left at all, the path is simply not found.
    expect(await revoke(access, 'ai/2026-10-19')).toMatchObject({
      ok: false,
      failure: { code: 'NOT_FOUND' },
    });
  });

  it('refuses an unreadable served-files record without retrying, naming it and changing nothing', async () => {
    const { served, store, access, send } = exportFolder();
    await send('One', { visibility: 'public' });
    writeFileSync(join(store, 'ai/2026-10-19/.served.json'), '{bad');
    const before = bytesUnder(served);
    const refused = await send('Two', { visibility: 'public' });
    expect(refused).toMatchObject({
      ok: false,
      failure: { code: 'STORAGE_UNAVAILABLE', retryable: false },
    });
    expect(refused.failure?.message).toContain('ai/2026-10-19/.served.json');
    expect(refused.failure?.message).not.toContain(store);
    expect(refused.failure?.remediation).toContain('.served.json');
    expect(bytesUnder(served)).toEqual(before);
    for (const visibility of ['private', 'public'] as const) {
      expect(await setVisibility(access, 'ai/2026-10-19', visibility)).toMatchObject({
        ok: false,
        failure: { code: 'STORAGE_UNAVAILABLE', retryable: false },
      });
    }
    // Revoke refuses before it deletes anything, so the path stays revocable.
    const revoked = await revoke(access, 'ai/2026-10-19');
    expect(revoked).toMatchObject({
      ok: false,
      failure: { code: 'STORAGE_UNAVAILABLE', retryable: false },
    });
    expect(revoked.ok ? '' : revoked.failure.message).toContain('.served.json');
    expect(await listVersions(access, 'ai/2026-10-19')).toMatchObject({ ok: true });
    expect(bytesUnder(served)).toEqual(before);
  });

  it('goes private on its own alias past a file it did not write, removing only its own files', async () => {
    const { served, access, send } = exportFolder();
    await send('One', { visibility: 'public' });
    const stray = join(served, 'ai/2026-10-19/_v/0123456789abcdef.html');
    writeFileSync(stray, '<h1>x</h1>\n');
    expect(await setVisibility(access, 'ai/2026-10-19', 'private')).toMatchObject({
      ok: true,
      value: { visibility: 'private' },
    });
    expect(bytesUnder(served)).toEqual({
      'ai/2026-10-19/_v/0123456789abcdef.html': Buffer.from('<h1>x</h1>\n'),
    });
    // A private publish onto the same alias goes through too.
    expect(await send('Two')).toMatchObject({ ok: true, status: 'saved-private' });
    expect(await rollback(access, 'ai/2026-10-19')).toMatchObject({ ok: true });
    // Going public still refuses beside it.
    expect(await setVisibility(access, 'ai/2026-10-19', 'public')).toMatchObject({
      ok: false,
      failure: { code: 'STORE_MISMATCH' },
    });
    expect(readFileSync(stray, 'utf8')).toBe('<h1>x</h1>\n');
  });

  it('refuses a store folder inside the served folder, and keys that leave the store', async () => {
    const { parent, served, backend } = exportFolder();
    expect(() =>
      createFileDestinationBackend(served, { storeDir: join(served, '.store') }),
    ).toThrow('outside the served folder');
    expect(() => createFileDestinationBackend(join(parent, 'a/b'), { storeDir: parent })).toThrow(
      'outside the served folder',
    );
    await expect(backend.get('../outside')).rejects.toThrow('outside');
  });
});
