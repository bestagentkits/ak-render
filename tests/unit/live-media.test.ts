import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import { LIVE_LIMITS } from '../../src/live/live-contract.js';
import { createLiveAssetReader } from '../../src/live/live-local-assets.js';
import { routeLocalLive } from '../../src/live/live-local-server.js';
import {
  checkMediaReports,
  type LiveAssetReader,
  liveAssetType,
  normalizeAssetPath,
  parseRange,
} from '../../src/live/live-media.js';
import { LiveRegistry } from '../../src/live/live-registry.js';
import { LiveSession } from '../../src/live/live-session.js';

const T0 = new Date('2026-12-15T10:00:00.000Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

const IMAGE = { type: 'image', id: 'shot', src: 'assets/shot.png', alt: 'The dashboard' };
const VIDEO = {
  type: 'video',
  id: 'demo',
  title: 'Demo',
  src: 'assets/demo.webm',
  poster: 'assets/poster.png',
  fallback: { description: 'A short product demo.' },
};
const TEXT = { type: 'text', id: 'body', text: 'Words only.' };

function start() {
  return LiveSession.start({ id: 'session-media-aaaaaa', owner: 'alice', now: T0 });
}

function commit(session: LiveSession, ops: unknown[], key: string, media?: unknown) {
  return session.update(
    {
      sessionId: session.id,
      baseRevision: session.revision,
      ops,
      idempotencyKey: key,
      ...(media === undefined ? {} : { media: media as never }),
    },
    at(1),
  );
}

const add = (value: unknown) => ({ op: 'add', path: '/blocks/-', value });

describe('media reports', () => {
  it('accept the typed lifecycle and refuse fields that do not fit the state', () => {
    expect(
      checkMediaReports([
        { key: 'a', state: 'pending', width: 1600, height: 900 },
        { key: 'b', state: 'processing', stage: 'transcoding' },
        { key: 'c', state: 'failed', reason: 'timeout' },
        { key: 'd', state: 'blocked', reason: 'policy' },
        { key: 'e', state: 'ready' },
      ]),
    ).toHaveLength(5);
    for (const bad of [
      [{ key: 'a', state: 'loaded' }],
      [{ key: 'a', state: 'pending', stage: 'transcoding' }],
      [{ key: 'a', state: 'processing', stage: 'percent-40' }],
      [{ key: 'a', state: 'ready', reason: 'timeout' }],
      [{ key: 'a', state: 'failed', reason: 'https://signed.example/token' }],
      [{ key: 'a', state: 'pending', width: 100 }],
      [{ key: 'a', state: 'pending', width: 0, height: 10 }],
      [{ key: 'a', state: 'pending', progress: 40 }],
      [{ key: 'a', state: 'ready', src: 'https://x.example/a.png' }],
      [
        { key: 'a', state: 'ready' },
        { key: 'a', state: 'failed' },
      ],
    ]) {
      expect(checkMediaReports(bad), JSON.stringify(bad)).toMatchObject({
        ok: false,
        code: 'LIVE_BAD_REQUEST',
      });
    }
  });

  it('name only blocks that show an image, video or audio reference', () => {
    const session = start();
    expect(commit(session, [add(TEXT), add(IMAGE)], 'a')).toMatchObject({ ok: true });
    expect(commit(session, [], 'b', [{ key: 'body', state: 'pending' }])).toMatchObject({
      ok: false,
      code: 'LIVE_BAD_REQUEST',
    });
    expect(commit(session, [], 'c', [{ key: 'missing', state: 'pending' }])).toMatchObject({
      ok: false,
    });
    // A top-level block without an id answers to its position.
    expect(
      commit(session, [add({ type: 'image', src: 'assets/x.png', alt: 'X' })], 'd', [
        { key: '#2', state: 'pending' },
      ]),
    ).toMatchObject({ ok: true });
    expect(commit(session, [], 'e', [{ key: 'shot', state: 'ready' }])).toMatchObject({
      ok: true,
      changed: false,
    });
  });

  it('keep the last state per key, emit only changes, prune removed blocks and survive a restore', () => {
    const session = start();
    commit(session, [add(IMAGE), add(VIDEO)], 'a', [
      { key: 'shot', state: 'pending', width: 1600, height: 900 },
      { key: 'demo', state: 'processing', stage: 'transcoding' },
    ]);
    const seq = session.events.latestSeq;
    commit(session, [], 'b', [{ key: 'shot', state: 'pending', width: 1600, height: 900 }]);
    expect(session.events.latestSeq).toBe(seq);
    commit(session, [], 'c', [{ key: 'demo', state: 'failed', reason: 'timeout' }]);
    const replay = session.events.since(seq);
    expect(replay.kind === 'events' && replay.events).toEqual([
      expect.objectContaining({
        type: 'media.status',
        key: 'demo',
        media: 'failed',
        reason: 'timeout',
      }),
    ]);
    const snapshot = session.snapshot();
    expect('media' in snapshot && snapshot.media).toEqual({
      shot: { state: 'pending', width: 1600, height: 900 },
      demo: { state: 'failed', reason: 'timeout' },
    });
    // Nothing in a report or the snapshot is a URL.
    expect(JSON.stringify(snapshot)).not.toContain('assets/');
    const restored = LiveSession.restore(session.state());
    expect(restored.snapshot()).toMatchObject({ media: { demo: { state: 'failed' } } });
    commit(session, [{ op: 'remove', path: '/blocks/@demo' }], 'd');
    expect(session.snapshot()).toMatchObject({ media: { shot: { state: 'pending' } } });
    expect(Object.keys((session.snapshot() as { media: object }).media)).toEqual(['shot']);
  });

  it('never reach the final page, which stays exactly compile(spec)', () => {
    const session = start();
    commit(session, [add(IMAGE), add(VIDEO)], 'a', [{ key: 'shot', state: 'pending' }]);
    const spec = (session.snapshot({ includeSpec: true }) as { spec: unknown }).spec;
    const final = session.finalize(at(2));
    expect('html' in final && final.html).toBe(compile(spec as never).html);
    const html = compile(spec as never).html;
    expect(html).toContain('preload="metadata"');
    expect(html).not.toContain('data-ak-live-preload');
    expect(html).not.toContain('wireLiveMedia');
    expect(html).not.toContain('ak-live-media');
    expect(html).not.toContain('autoplay');
  });

  it('make live frames wait before loading video, with the media runtime', () => {
    const session = start();
    commit(session, [add(VIDEO)], 'a');
    const frame = session.livePage({ enter: [], change: [] });
    expect(frame?.html).toContain('preload="none" data-ak-live-preload="metadata"');
    expect(frame?.html).toContain('function wireLiveMedia()');
    expect(frame?.html).toContain('.ak-live-media{');
    expect(frame?.html).not.toContain('autoplay');
    expect(frame?.html).not.toMatch(/\.play\(\)/u);
  });

  it('list only the local files the current revision references', () => {
    const session = start();
    commit(session, [add(IMAGE), add(VIDEO)], 'a');
    expect([...session.localMediaPaths()].sort()).toEqual([
      'assets/demo.webm',
      'assets/poster.png',
      'assets/shot.png',
    ]);
  });
});

describe('asset path, type and range rules', () => {
  it('normalize relative paths and refuse anything that leaves the directory', () => {
    expect(normalizeAssetPath('./assets/a%20b.png?v=1#x')).toBe('assets/a b.png');
    for (const bad of [
      '/etc/passwd',
      '../x.png',
      'a/%2e%2e/%2e%2e/x.png',
      'C:/x.png',
      'a\\b.png',
      '%zz',
      '',
    ]) {
      expect(normalizeAssetPath(bad), bad).toBeUndefined();
    }
  });

  it('serve a closed list of types and check their first bytes', () => {
    expect(liveAssetType('a/b.PNG')?.contentType).toBe('image/png');
    expect(liveAssetType('a/b.html')).toBeUndefined();
    expect(liveAssetType('a/png')).toBeUndefined();
    const png = liveAssetType('x.png');
    expect(png?.sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    expect(png?.sniff(new TextEncoder().encode('<script>'))).toBe(false);
    const svg = liveAssetType('x.svg');
    expect(svg?.sniff(new TextEncoder().encode('<?xml version="1.0"?>\n<svg xmlns="x">'))).toBe(
      true,
    );
    expect(svg?.sniff(new TextEncoder().encode('<html><svg>'))).toBe(false);
  });

  it('parse a single byte range', () => {
    expect(parseRange(null, 100)).toBeUndefined();
    expect(parseRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=100-', 100)).toBe('unsatisfiable');
    expect(parseRange('bytes=0-1,4-5', 100)).toBeUndefined();
  });
});

describe('local asset route', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ak-live-media-'));
  const outside = mkdtempSync(join(tmpdir(), 'ak-live-outside-'));
  const PNG = new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...new Array(64).fill(7),
  ]);
  writeFileSync(join(outside, 'secret.png'), PNG);
  const assets = join(dir, 'assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, 'shot.png'), PNG);
  writeFileSync(join(assets, 'other.png'), PNG);
  writeFileSync(join(assets, 'fake.png'), '<svg onload="alert(1)"></svg>');
  symlinkSync(join(outside, 'secret.png'), join(assets, 'link.png'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  const ORIGIN = 'http://127.0.0.1:4556';
  const HOSTS = new Set(['127.0.0.1:4556']);
  const reader = createLiveAssetReader(dir);

  async function setup(withReader = true, custom?: LiveAssetReader) {
    const reg = new LiveRegistry({
      signingKey: 'test-signing-key-test-signing-key',
      origin: () => ORIGIN,
      clock: () => T0,
      newId: () => 'sessionmedia0000001',
    });
    const outcome = await reg.start('alice', { title: 'Media' });
    if (!('sessionId' in outcome)) throw new Error('no session');
    const token = decodeURIComponent(outcome.previewUrl.split('#t=')[1] ?? '');
    const id = outcome.sessionId;
    await reg.update('alice', {
      sessionId: id,
      baseRevision: 0,
      idempotencyKey: 'a',
      ops: [
        add(IMAGE),
        add({ ...IMAGE, id: 'fake', src: 'assets/fake.png' }),
        add({ ...IMAGE, id: 'link', src: 'assets/link.png' }),
      ],
    });
    const route = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
      routeLocalLive(
        reg,
        new Request(`${ORIGIN}${path}`, {
          method,
          headers: { host: '127.0.0.1:4556', ...headers },
        }),
        HOSTS,
        withReader ? (custom ?? reader) : undefined,
      );
    const snap = (await (
      await route(`/v1/live/${id}/snapshot`, { 'x-live-viewer': token })
    ).json()) as {
      assets?: string;
    };
    return { reg, id, token, route, key: snap.assets };
  }

  it('serves a referenced file under the asset key, with safe headers and ranges', async () => {
    const { id, key, route } = await setup();
    expect(key).toMatch(/^[A-Za-z0-9_-]{24}$/u);
    const ok = await route(`/v1/live/${id}/m/${key}/assets/shot.png`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ok.headers.get('content-security-policy')).toContain('sandbox');
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(PNG);
    const part = await route(`/v1/live/${id}/m/${key}/assets/shot.png`, { range: 'bytes=0-3' });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 0-3/${PNG.length}`);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(PNG.slice(0, 4));
    const head = await route(`/v1/live/${id}/m/${key}/assets/shot.png`, {}, 'HEAD');
    expect(head.headers.get('content-length')).toBe(String(PNG.length));
    expect(
      (await route(`/v1/live/${id}/m/${key}/assets/shot.png`, { range: 'bytes=999-' })).status,
    ).toBe(416);
  });

  it('refuses unreferenced, escaping, mistyped and wrongly keyed requests', async () => {
    const { id, key, route } = await setup();
    expect((await route(`/v1/live/${id}/m/${key}/assets/other.png`)).status).toBe(404);
    expect((await route(`/v1/live/${id}/m/${key}/assets/link.png`)).status).toBe(404);
    expect((await route(`/v1/live/${id}/m/${key}/assets/%2e%2e/%2e%2e/etc/passwd`)).status).toBe(
      404,
    );
    expect((await route(`/v1/live/${id}/m/${key}/assets/fake.png`)).status).toBe(415);
    expect((await route(`/v1/live/${id}/m/${'A'.repeat(24)}/assets/shot.png`)).status).toBe(404);
    // One character off, same length: refused by the constant-time comparison.
    const near = `${key?.slice(0, 23)}${key?.endsWith('A') ? 'B' : 'A'}`;
    expect((await route(`/v1/live/${id}/m/${near}/assets/shot.png`)).status).toBe(404);
  });

  it('needs the viewer cookie for the frame under the asset base', async () => {
    const { id, key, route, token } = await setup();
    expect((await route(`/v1/live/${id}/m/${key}/frame?live=1`)).status).toBe(404);
    const frame = await route(`/v1/live/${id}/m/${key}/frame?live=1`, { 'x-live-viewer': token });
    expect(frame.status).toBe(200);
    expect(frame.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('revokes the asset key with viewer access', async () => {
    const { reg, id, key, route } = await setup();
    expect(reg.disable('alice', id)).toMatchObject({ ok: true });
    expect((await route(`/v1/live/${id}/m/${key}/assets/shot.png`)).status).toBe(404);
  });

  it('serves nothing and names no asset base on a surface without files', async () => {
    const { id, key, route } = await setup(false);
    expect(key).toBeUndefined();
    expect((await route(`/v1/live/${id}/m/${'A'.repeat(24)}/assets/shot.png`)).status).toBe(404);
  });

  it('refuses a file over the byte budget', async () => {
    const huge: LiveAssetReader = async () => ({
      size: LIVE_LIMITS.assetImageBytes + 1,
      head: PNG,
      stream: () => new ReadableStream(),
    });
    const { id, key, route } = await setup(true, huge);
    expect((await route(`/v1/live/${id}/m/${key}/assets/shot.png`)).status).toBe(413);
  });

  it('keeps budgets the hosted side may only lower', () => {
    expect(LIVE_LIMITS.assetImageBytes).toBeGreaterThan(0);
    expect(LIVE_LIMITS.assetMediaBytes).toBeGreaterThan(LIVE_LIMITS.assetImageBytes);
  });
});
