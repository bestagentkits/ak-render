/**
 * The hosted live media adapter (#304), through the Worker's real routing,
 * auth and rate limits and the real `LiveSessionObject`, over an in-memory
 * media bucket: uploads, reads under the asset base, budgets, type checks,
 * owner and tenant isolation, and revocation with the viewer epoch.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../apps/cloud/src/bindings.js';
import { routeOperation } from '../../apps/cloud/src/failure-classify.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { HOSTED_MEDIA_LIMITS, probeHostedMedia } from '../../apps/cloud/src/live-media-probe.js';
import { overSessionBudget } from '../../apps/cloud/src/live-media-store.js';
import { compile } from '../../src/index.js';
import { liveAssetKey } from '../../src/live/live-media.js';
import {
  call,
  clock,
  defined,
  json,
  LIVE_KEY,
  ORIGIN,
  OTHER_TOKEN,
  resetClock,
  setup,
  TOKEN,
  view,
} from './support/cloud-live-harness.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetClock();
});

const be32 = (value: number): number[] => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
];
const le32 = (value: number): number[] => [
  value & 0xff,
  (value >>> 8) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 24) & 0xff,
];
const text = (value: string): number[] => [...new TextEncoder().encode(value)];

function png(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0x89,
    ...text('PNG\r\n\u001a\n'),
    ...be32(13),
    ...text('IHDR'),
    ...be32(width),
    ...be32(height),
    8,
    6,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...new Array(64).fill(7),
  ]);
}

function jpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x10,
    ...text('JFIF\u0000'),
    1,
    1,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
    0xff,
    0xc0,
    0x00,
    0x11,
    8,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    3,
    ...new Array(9).fill(0),
    0xff,
    0xd9,
  ]);
}

const box = (type: string, payload: number[]): number[] => [
  ...be32(8 + payload.length),
  ...text(type),
  ...payload,
];

function mp4(seconds: number, width: number, height: number): Uint8Array {
  const mvhd = box('mvhd', [
    ...be32(0),
    ...be32(0),
    ...be32(0),
    ...be32(1000),
    ...be32(seconds * 1000),
    ...new Array(80).fill(0),
  ]);
  const tkhd = box('tkhd', [
    ...new Array(76).fill(0),
    ...be32(width * 65536),
    ...be32(height * 65536),
  ]);
  return new Uint8Array([
    ...box('ftyp', [...text('isom'), ...be32(0), ...text('isom')]),
    ...box('moov', [...mvhd, ...box('trak', tkhd)]),
    ...box('mdat', new Array(32).fill(1)),
  ]);
}

function wav(seconds: number): Uint8Array {
  const rate = 8000;
  const data = rate * seconds;
  return new Uint8Array([
    ...text('RIFF'),
    ...le32(36 + data),
    ...text('WAVE'),
    ...text('fmt '),
    ...le32(16),
    1,
    0,
    1,
    0,
    ...le32(rate),
    ...le32(rate),
    1,
    0,
    8,
    0,
    ...text('data'),
    ...le32(data),
    ...new Array(Math.min(data, 64)).fill(128),
  ]);
}

const IMAGE = { type: 'image', id: 'shot', src: 'assets/shot.png', alt: 'The dashboard' };

async function upload(
  env: Env,
  sessionId: string,
  path: string,
  bytes: Uint8Array,
  options: { token?: string | null; length?: string | null; method?: string } = {},
): Promise<Response> {
  const token = options.token === undefined ? TOKEN : options.token;
  const length = options.length === undefined ? String(bytes.byteLength) : options.length;
  return handleRequest(
    new Request(`${ORIGIN}/v1/live/${sessionId}/media/${path}`, {
      method: options.method ?? 'PUT',
      headers: {
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...(length === null ? {} : { 'content-length': length }),
      },
      body: bytes,
      duplex: 'half',
    } as RequestInit),
    env,
    clock.now,
  );
}

async function commit(env: Env, sessionId: string, blocks: unknown[], token = TOKEN) {
  const snapshot = await json(
    await call(env, 'GET', `/v1/live/${sessionId}/snapshot`, undefined, token),
  );
  const response = await call(
    env,
    'POST',
    `/v1/live/${sessionId}/update`,
    {
      baseRevision: snapshot.revision,
      ops: [{ op: 'replace', path: '/blocks', value: blocks }],
      idempotencyKey: `commit-${String(snapshot.revision)}`,
    },
    token,
  );
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
}

/** A started session with one image block, and the viewer's asset key. */
async function withImage(env: Env, token = TOKEN) {
  const started = await (async () => {
    const response = await call(env, 'POST', '/v1/live', { title: 'Media' }, token);
    const body = await json(response);
    return {
      sessionId: body.sessionId as string,
      viewer: String(body.previewUrl).split('#t=')[1] ?? '',
    };
  })();
  await commit(env, started.sessionId, [IMAGE], token);
  const snapshot = await json(
    await view(env, `/v1/live/${started.sessionId}/snapshot`, started.viewer),
  );
  return { ...started, assets: snapshot.assets as string | undefined };
}

describe('hosted live media', () => {
  it('stays off without the bucket: uploads are refused and the snapshot names no asset base', async () => {
    const { env } = setup();
    const { sessionId, assets } = await withImage(env);
    expect(assets).toBeUndefined();
    const response = await upload(env, sessionId, 'assets/shot.png', png(4, 3));
    expect(response.status).toBe(503);
    expect(await json(response)).toMatchObject({ code: 'LIVE_UNAVAILABLE' });
  });

  it('stores a referenced file privately and serves it to the frame under the asset base', async () => {
    const { env, media } = setup({ media: true });
    const { sessionId, viewer, assets } = await withImage(env);
    expect(assets).toMatch(/^[A-Za-z0-9_-]{24}$/u);
    const bytes = png(1200, 800);
    const stored = await upload(env, sessionId, 'assets/shot.png', bytes);
    expect(stored.status).toBe(200);
    expect(await json(stored)).toMatchObject({
      ok: true,
      path: 'assets/shot.png',
      bytes: bytes.byteLength,
      contentType: 'image/png',
      width: 1200,
      height: 800,
    });
    // One object, under this session's prefix, with no author path in its key.
    const keys = [...media.objects.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(new RegExp(`^live-media/${sessionId}/[0-9a-f]{64}$`, 'u'));
    expect(keys[0]).not.toContain('shot');

    const read = await call(
      env,
      'GET',
      `/v1/live/${sessionId}/m/${defined(assets)}/assets/shot.png`,
      undefined,
      null,
    );
    expect(read.status).toBe(200);
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(bytes);
    expect(read.headers.get('content-type')).toBe('image/png');
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect(read.headers.get('x-content-type-options')).toBe('nosniff');
    expect(read.headers.get('content-security-policy')).toContain('sandbox');

    const ranged = await call(
      env,
      'GET',
      `/v1/live/${sessionId}/m/${defined(assets)}/assets/shot.png`,
      undefined,
      null,
    );
    expect(ranged.status).toBe(200);
    const partial = await handleRequest(
      new Request(`${ORIGIN}/v1/live/${sessionId}/m/${defined(assets)}/assets/shot.png`, {
        headers: { range: 'bytes=8-15' },
      }),
      env,
      clock.now,
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(`bytes 8-15/${bytes.byteLength}`);
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(bytes.slice(8, 16));

    // The frame under the asset base still needs the viewer token.
    expect(
      (await call(env, 'GET', `/v1/live/${sessionId}/m/${defined(assets)}/frame`, undefined, null))
        .status,
    ).toBe(404);
    expect(
      (await view(env, `/v1/live/${sessionId}/m/${defined(assets)}/frame`, viewer)).status,
    ).toBe(200);

    // The final page is still exactly compile(spec): relative paths, nothing inlined.
    const writer = await json(await call(env, 'GET', `/v1/live/${sessionId}/snapshot`));
    const receipt = await json(await call(env, 'POST', `/v1/live/${sessionId}/finish`, {}));
    expect(receipt.hash).toBe(compile(writer.spec).hash);
  });

  it('accepts a JPEG, an MP4 and a WAV with their probed size and duration', async () => {
    const { env } = setup({ media: true });
    const { sessionId } = await withImage(env);
    await commit(env, sessionId, [
      { type: 'image', id: 'photo', src: 'assets/photo.jpg', alt: 'Photo' },
      {
        type: 'video',
        id: 'clip',
        src: 'assets/clip.mp4',
        title: 'A demo',
        fallback: { description: 'A demo' },
      },
      { type: 'audio', id: 'note', src: 'assets/note.wav', title: 'Note' },
    ]);
    expect(
      await json(await upload(env, sessionId, 'assets/photo.jpg', jpeg(640, 480))),
    ).toMatchObject({
      width: 640,
      height: 480,
    });
    expect(
      await json(await upload(env, sessionId, 'assets/clip.mp4', mp4(12, 1920, 1080))),
    ).toMatchObject({
      contentType: 'video/mp4',
      durationMs: 12_000,
      width: 1920,
      height: 1080,
    });
    expect(await json(await upload(env, sessionId, 'assets/note.wav', wav(3)))).toMatchObject({
      contentType: 'audio/wav',
      durationMs: 3000,
    });
  });

  it('refuses paths the revision does not reference, traversal, wrong types, spoofed bytes and oversized files', async () => {
    const { env, media } = setup({ media: true });
    const { sessionId } = await withImage(env);
    const refused = async (
      path: string,
      bytes: Uint8Array,
      status: number,
      length?: string | null,
    ) => {
      const response = await upload(
        env,
        sessionId,
        path,
        bytes,
        length === undefined ? {} : { length },
      );
      expect(response.status, path).toBe(status);
      return json(response);
    };
    // Not referenced by the current revision: no arbitrary storage.
    await refused('assets/other.png', png(4, 4), 400);
    await refused('..%2Fsecret.png', png(4, 4), 400);
    await refused('%2Fetc%2Fshot.png', png(4, 4), 400);
    // An SVG (script-capable) named .png: the first bytes do not match.
    await refused(
      'assets/shot.png',
      new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      415,
    );
    // A PNG whose header cannot be read.
    await refused('assets/shot.png', new Uint8Array([0x89, ...text('PNG\r\n\u001a\n'), 0, 0]), 415);
    // A decompression bomb and an over-long side.
    await refused('assets/shot.png', png(10_000, 10_000), 413);
    await refused('assets/shot.png', png(20_000, 10), 413);
    // Over the byte budget: refused by the Worker before the body is read, and by the object.
    expect(
      await refused('assets/shot.png', png(4, 4), 413, String(HOSTED_MEDIA_LIMITS.mediaBytes + 1)),
    ).toMatchObject({
      code: 'LIVE_LIMIT',
    });
    await refused('assets/shot.png', png(4, 4), 413, String(HOSTED_MEDIA_LIMITS.imageBytes + 1));
    // No declared length.
    await refused('assets/shot.png', png(4, 4), 411, null);
    // An empty file.
    await refused('assets/shot.png', new Uint8Array(), 400);

    // A referenced type the hosted adapter cannot probe yet, and a too-long video.
    await commit(env, sessionId, [
      IMAGE,
      {
        type: 'video',
        id: 'web',
        src: 'assets/web.webm',
        title: 'Web',
        fallback: { description: 'Web' },
      },
      {
        type: 'video',
        id: 'long',
        src: 'assets/long.mp4',
        title: 'Long',
        fallback: { description: 'Long' },
      },
      {
        type: 'video',
        id: 'wide',
        src: 'assets/wide.mp4',
        title: 'Wide',
        fallback: { description: 'Wide' },
      },
    ]);
    await refused('assets/web.webm', new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]), 415);
    await refused('assets/long.mp4', mp4(11 * 60, 640, 360), 413);
    await refused('assets/wide.mp4', mp4(5, 10_000, 360), 413);
    // An MP4 without a movie header.
    await refused(
      'assets/long.mp4',
      new Uint8Array(box('ftyp', [...text('isom'), ...be32(0)])),
      415,
    );
    expect(media.objects.size).toBe(0);
  });

  it('keeps tenants and sessions apart', async () => {
    const { env, media } = setup({ media: true });
    const mine = await withImage(env);
    const theirs = await withImage(env, OTHER_TOKEN);
    // Another subject cannot upload into my session, and gets the same answer as a missing one.
    const foreign = await upload(env, mine.sessionId, 'assets/shot.png', png(4, 4), {
      token: OTHER_TOKEN,
    });
    expect(foreign.status).toBe(404);
    expect(
      (await upload(env, mine.sessionId, 'assets/shot.png', png(4, 4), { token: null })).status,
    ).toBe(401);
    expect((await upload(env, 'A'.repeat(22), 'assets/shot.png', png(4, 4))).status).toBe(404);
    expect(media.objects.size).toBe(0);

    const minePng = png(10, 10);
    const theirPng = png(20, 20);
    expect((await upload(env, mine.sessionId, 'assets/shot.png', minePng)).status).toBe(200);
    expect(
      (await upload(env, theirs.sessionId, 'assets/shot.png', theirPng, { token: OTHER_TOKEN }))
        .status,
    ).toBe(200);
    expect(media.objects.size).toBe(2);

    const read = (sessionId: string, key: string) =>
      call(env, 'GET', `/v1/live/${sessionId}/m/${key}/assets/shot.png`, undefined, null);
    // Each key opens only its own session's file.
    expect(
      new Uint8Array(await (await read(mine.sessionId, defined(mine.assets))).arrayBuffer()),
    ).toEqual(minePng);
    expect(
      new Uint8Array(await (await read(theirs.sessionId, defined(theirs.assets))).arrayBuffer()),
    ).toEqual(theirPng);
    expect((await read(mine.sessionId, defined(theirs.assets))).status).toBe(404);
    expect((await read(theirs.sessionId, defined(mine.assets))).status).toBe(404);
    // A forged key, and a key signed with another secret.
    expect((await read(mine.sessionId, 'A'.repeat(24))).status).toBe(404);
    const otherSecret = await liveAssetKey(`${LIVE_KEY}-other`, mine.sessionId, 0);
    expect((await read(mine.sessionId, otherSecret)).status).toBe(404);
    // Methods other than GET and HEAD.
    expect(
      (
        await call(
          env,
          'POST',
          `/v1/live/${mine.sessionId}/m/${defined(mine.assets)}/assets/shot.png`,
          {},
          null,
        )
      ).status,
    ).toBe(400);
  });

  it('serves only files the current revision references and the session uploaded', async () => {
    const { env, media } = setup({ media: true });
    const { sessionId, assets } = await withImage(env);
    const path = `/v1/live/${sessionId}/m/${defined(assets)}/assets/shot.png`;
    // An object put in the bucket by anything but an upload is not served.
    const key = `live-media/${sessionId}/${'0'.repeat(64)}`;
    await media.put(key, png(4, 4).slice().buffer, {});
    expect((await call(env, 'GET', path, undefined, null)).status).toBe(404);
    expect((await upload(env, sessionId, 'assets/shot.png', png(4, 4))).status).toBe(200);
    expect((await call(env, 'GET', path, undefined, null)).status).toBe(200);
    // Once the block leaves the page, the file is no longer served.
    await commit(env, sessionId, [{ type: 'text', id: 't', text: 'No image' }]);
    expect((await call(env, 'GET', path, undefined, null)).status).toBe(404);
  });

  it('revokes reads and deletes the files on disable, cancel and expiry', async () => {
    for (const end of ['disable', 'cancel', 'expiry'] as const) {
      const { env, media, namespace } = setup({ media: true });
      const { sessionId, assets } = await withImage(env);
      expect((await upload(env, sessionId, 'assets/shot.png', png(4, 4))).status).toBe(200);
      const path = `/v1/live/${sessionId}/m/${defined(assets)}/assets/shot.png`;
      expect((await call(env, 'GET', path, undefined, null)).status).toBe(200);
      if (end === 'expiry') {
        const entry = defined(namespace.objects.get(sessionId));
        clock.now = new Date(defined(entry.storage.alarm) + 1);
        await entry.object.alarm();
      } else {
        expect((await call(env, 'POST', `/v1/live/${sessionId}/${end}`, {})).status).toBe(200);
      }
      expect((await call(env, 'GET', path, undefined, null)).status, end).toBe(404);
      expect(media.objects.size, end).toBe(0);
      expect(defined(namespace.objects.get(sessionId)).storage.data.has('media-files'), end).toBe(
        false,
      );
      // No upload after access ended.
      const late = await upload(env, sessionId, 'assets/shot.png', png(4, 4));
      expect(late.status, end).toBe(409);
      expect(media.objects.size, end).toBe(0);
      resetClock();
    }
  });

  it('keeps a finished session’s files until its grace period ends', async () => {
    const { env, media, namespace } = setup({ media: true });
    const { sessionId } = await withImage(env);
    expect((await upload(env, sessionId, 'assets/shot.png', png(4, 4))).status).toBe(200);
    expect((await call(env, 'POST', `/v1/live/${sessionId}/finish`, {})).status).toBe(200);
    expect(media.objects.size).toBe(1);
    const entry = defined(namespace.objects.get(sessionId));
    clock.now = new Date(defined(entry.storage.alarm) + 1);
    await entry.object.alarm();
    clock.now = new Date(defined(entry.storage.alarm) + 1);
    await entry.object.alarm();
    expect(media.objects.size).toBe(0);
    expect(entry.storage.data.size).toBe(0);
  });

  it('replaces a file of the same path and counts it once against the session budget', async () => {
    const { env, media } = setup({ media: true });
    const { sessionId } = await withImage(env);
    expect((await upload(env, sessionId, 'assets/shot.png', png(4, 4))).status).toBe(200);
    expect((await upload(env, sessionId, 'assets/shot.png', png(8, 8))).status).toBe(200);
    expect(media.objects.size).toBe(1);
  });
});

describe('hosted media budgets and probes', () => {
  it('names media routes by pattern, so no path or key reaches a failure log', () => {
    expect(routeOperation('PUT', '/v1/live/abcdefghijklmnop/media/assets/secret-name.png')).toBe(
      'PUT /v1/live/:id/media/:path',
    );
    expect(
      routeOperation('GET', `/v1/live/abcdefghijklmnop/m/${'k'.repeat(24)}/assets/x.png`),
    ).toBe('GET /v1/live/:id/m/:asset');
  });

  it('holds a session to its file count and total bytes', () => {
    const full = {
      files: Object.fromEntries(
        Array.from({ length: HOSTED_MEDIA_LIMITS.sessionFiles }, (_, index) => [`d${index}`, 1]),
      ),
    };
    expect(overSessionBudget(full, 'new', 1)).toMatchObject({ status: 413, code: 'LIVE_LIMIT' });
    // Replacing a stored file adds no file.
    expect(overSessionBudget(full, 'd0', 1)).toBeUndefined();
    const heavy = { files: { a: HOSTED_MEDIA_LIMITS.sessionBytes - 10 } };
    expect(overSessionBudget(heavy, 'b', 11)).toMatchObject({ status: 413 });
    expect(overSessionBudget(heavy, 'b', 10)).toBeUndefined();
    expect(overSessionBudget(heavy, 'a', HOSTED_MEDIA_LIMITS.sessionBytes)).toBeUndefined();
  });

  it('reads GIF, WebP and AVIF sizes and refuses what it cannot read', () => {
    const gif = new Uint8Array([...text('GIF89a'), 0x40, 0x01, 0xf0, 0x00, 0, 0, 0, 0]);
    expect(probeHostedMedia('gif', gif)).toEqual({ ok: true, probe: { width: 320, height: 240 } });
    const vp8x = new Uint8Array([
      ...text('RIFF'),
      ...le32(30),
      ...text('WEBPVP8X'),
      ...le32(10),
      0,
      0,
      0,
      0,
      0x7f,
      0x02,
      0x00,
      0xdf,
      0x01,
      0x00,
      0,
      0,
    ]);
    expect(probeHostedMedia('webp', vp8x)).toEqual({
      ok: true,
      probe: { width: 640, height: 480 },
    });
    const avif = new Uint8Array([
      ...box('ftyp', [...text('avif'), ...be32(0)]),
      ...box('ispe', [...be32(0), ...be32(800), ...be32(600)]),
    ]);
    expect(probeHostedMedia('avif', avif)).toEqual({
      ok: true,
      probe: { width: 800, height: 600 },
    });
    expect(probeHostedMedia('avif', new Uint8Array(box('ftyp', [...text('avif')])))).toMatchObject({
      ok: false,
      status: 415,
    });
    expect(
      probeHostedMedia('wav', new Uint8Array([...text('RIFF'), 0, 0, 0, 0, ...text('WAVE')])),
    ).toMatchObject({
      ok: false,
      status: 415,
    });
    expect(probeHostedMedia('mp3', new Uint8Array([...text('ID3'), 0]))).toMatchObject({
      ok: false,
      status: 415,
    });
    // A box that claims more bytes than the file holds is unreadable, not trusted.
    expect(
      probeHostedMedia(
        'mp4',
        new Uint8Array([...box('ftyp', [...text('isom')]), ...be32(9999), ...text('moov')]),
      ),
    ).toMatchObject({ ok: false, status: 415 });
  });
});
