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
import { overSessionBudget, readBoundedBody } from '../../apps/cloud/src/live-media-store.js';
import { beginOwnerUpload, endOwnerUpload } from '../../apps/cloud/src/live-owner-object.js';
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
    ...new Array(data).fill(128),
  ]);
}

const ispe = (width: number, height: number): number[] =>
  box('ispe', [...be32(0), ...be32(width), ...be32(height)]);

/** An AVIF with its `ispe` properties where the format puts them, and optional boxes before `meta`. */
function avif(size: [number, number], before: number[] = []): Uint8Array {
  const ipco = box('ipco', ispe(size[0], size[1]));
  const meta = box('meta', [
    ...be32(0),
    ...box('hdlr', [...be32(0), ...be32(0), ...text('pict')]),
    ...box('iprp', ipco),
  ]);
  return new Uint8Array([
    ...box('ftyp', [...text('avif'), ...be32(0), ...text('avif')]),
    ...before,
    ...meta,
  ]);
}

/** An MP4 whose header fields can disagree: movie and media durations, presentation and coded sizes. */
function mp4Claims(claims: {
  movieSeconds: number;
  mediaSeconds: number;
  shown: [number, number];
  coded: [number, number];
}): Uint8Array {
  const mvhd = box('mvhd', [
    ...be32(0),
    ...be32(0),
    ...be32(0),
    ...be32(1000),
    ...be32(claims.movieSeconds * 1000),
    ...new Array(80).fill(0),
  ]);
  const tkhd = box('tkhd', [
    ...new Array(76).fill(0),
    ...be32(claims.shown[0] * 65536),
    ...be32(claims.shown[1] * 65536),
  ]);
  const mdhd = box('mdhd', [
    ...be32(0),
    ...be32(0),
    ...be32(0),
    ...be32(90_000),
    ...be32(claims.mediaSeconds * 90_000),
    0,
    0,
    0,
    0,
  ]);
  const hdlr = box('hdlr', [...be32(0), ...be32(0), ...text('vide'), ...new Array(12).fill(0), 0]);
  const avc1 = box('avc1', [
    ...new Array(6).fill(0),
    0,
    1,
    ...new Array(16).fill(0),
    (claims.coded[0] >> 8) & 0xff,
    claims.coded[0] & 0xff,
    (claims.coded[1] >> 8) & 0xff,
    claims.coded[1] & 0xff,
    ...new Array(50).fill(0),
  ]);
  const stbl = box('stbl', box('stsd', [...be32(0), ...be32(1), ...avc1]));
  const mdia = box('mdia', [...mdhd, ...hdlr, ...box('minf', stbl)]);
  return new Uint8Array([
    ...box('ftyp', [...text('isom'), ...be32(0), ...text('isom')]),
    ...box('moov', [...mvhd, ...box('trak', [...tkhd, ...mdia])]),
    ...box('mdat', new Array(32).fill(1)),
  ]);
}

/** A promise and the function that settles it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/** An upload whose body sends its first byte, then holds the rest until `release` opens. */
function slowUpload(env: Env, sessionId: string, path: string, bytes: Uint8Array) {
  const started = gate();
  const release = gate();
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(bytes.slice(0, 1));
        started.open();
        return;
      }
      await release.wait;
      controller.enqueue(bytes.slice(1));
      controller.close();
    },
  });
  const response = handleRequest(
    new Request(`${ORIGIN}/v1/live/${sessionId}/media/${path}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-length': String(bytes.byteLength) },
      body,
      duplex: 'half',
    } as RequestInit),
    env,
    clock.now,
  );
  return { response, started: started.wait, release: release.open };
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
    expect(keys[0]).toMatch(
      new RegExp(`^live-media/${sessionId}/[0-9a-f]{64}\\.[0-9a-f]{24}$`, 'u'),
    );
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

  it('runs one upload per session at a time and refuses a second before reading its body', async () => {
    const { env, media } = setup({ media: true });
    const { sessionId } = await withImage(env);
    const bytes = png(40, 30);
    const first = slowUpload(env, sessionId, 'assets/shot.png', bytes);
    await first.started;
    const second = await upload(env, sessionId, 'assets/shot.png', png(8, 8));
    expect(second.status).toBe(429);
    expect(await json(second)).toMatchObject({ code: 'LIVE_LIMIT' });
    expect(second.headers.get('retry-after')).toBe('1');
    expect(media.objects.size).toBe(0);
    first.release();
    const done = await first.response;
    expect(done.status).toBe(200);
    expect(await json(done)).toMatchObject({ width: 40, height: 30 });
    // The slot is free again once the first upload ended.
    expect((await upload(env, sessionId, 'assets/shot.png', png(8, 8))).status).toBe(200);
    expect(media.objects.size).toBe(1);
  });

  it('refuses a body longer or shorter than its content-length', async () => {
    const { env, media } = setup({ media: true });
    const { sessionId } = await withImage(env);
    const bytes = png(4, 4);
    const longer = await upload(env, sessionId, 'assets/shot.png', bytes, {
      length: String(bytes.byteLength - 8),
    });
    expect(longer.status).toBe(400);
    expect(media.objects.size).toBe(0);
  });

  it('keeps the file a finished page shows when a replacement races finish', async () => {
    const { env, media } = setup({ media: true });
    const { sessionId, assets } = await withImage(env);
    const original = png(4, 4);
    expect((await upload(env, sessionId, 'assets/shot.png', original)).status).toBe(200);
    const [kept] = [...media.objects.keys()];

    const putting = gate();
    const landed = gate();
    const put = media.put.bind(media);
    vi.spyOn(media, 'put').mockImplementationOnce(async (key, value, options) => {
      putting.open();
      await landed.wait;
      return put(key, value, options);
    });
    const replacing = upload(env, sessionId, 'assets/shot.png', png(8, 8));
    await putting.wait;
    expect((await call(env, 'POST', `/v1/live/${sessionId}/finish`, {})).status).toBe(200);
    landed.open();
    const late = await replacing;
    expect(late.status).toBe(409);
    expect(await json(late)).toMatchObject({ code: 'LIVE_CLOSED' });
    // Only the late object went; the index still names the original, which still reads.
    expect([...media.objects.keys()]).toEqual([kept]);
    const read = await call(
      env,
      'GET',
      `/v1/live/${sessionId}/m/${defined(assets)}/assets/shot.png`,
      undefined,
      null,
    );
    expect(read.status).toBe(200);
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(original);
  });

  it('writes a replacement under a new key and deletes the old one only after the put', async () => {
    const { env, media } = setup({ media: true });
    const { sessionId } = await withImage(env);
    expect((await upload(env, sessionId, 'assets/shot.png', png(4, 4))).status).toBe(200);
    const [first] = [...media.objects.keys()];
    media.calls.length = 0;
    expect((await upload(env, sessionId, 'assets/shot.png', png(8, 8))).status).toBe(200);
    const [second] = [...media.objects.keys()];
    expect(second).not.toBe(first);
    expect(media.calls.map((entry) => entry.method)).toEqual(['put', 'delete']);
    expect(media.calls[1]?.key).toBe(first);
  });

  it('answers cancel even when deleting the files fails, and the alarm retries the purge', async () => {
    const { env, media, namespace } = setup({ media: true });
    const { sessionId } = await withImage(env);
    expect((await upload(env, sessionId, 'assets/shot.png', png(4, 4))).status).toBe(200);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(media, 'list').mockRejectedValueOnce(new TypeError('r2 unavailable'));
    const cancelled = await call(env, 'POST', `/v1/live/${sessionId}/cancel`, {});
    expect(cancelled.status).toBe(200);
    expect(media.objects.size).toBe(1);
    const entry = defined(namespace.objects.get(sessionId));
    expect(entry.storage.alarm).toBe(clock.now.getTime() + 30_000);
    // Only the error's name is logged: no path, key or message.
    const logged = log.mock.calls.map((args) => String(args[0])).join('\n');
    expect(logged).toContain('"code":"TypeError"');
    expect(logged).not.toContain('r2 unavailable');
    expect(logged).not.toContain(sessionId);
    expect(logged).not.toContain('shot');
    // The retry, well before the grace period ends.
    clock.now = new Date(defined(entry.storage.alarm));
    await entry.object.alarm();
    expect(media.objects.size).toBe(0);
    expect(entry.storage.data.has('media-files')).toBe(false);
  });

  it('counts media reads under their own per-IP key, apart from the event stream', async () => {
    const { env, limits } = setup({ media: true, limits: { 'anon-ip': 3 } });
    const { sessionId, viewer, assets } = await withImage(env);
    expect((await upload(env, sessionId, 'assets/shot.png', png(4, 4))).status).toBe(200);
    const path = `/v1/live/${sessionId}/m/${defined(assets)}/assets/shot.png`;
    for (let index = 0; index < 3; index += 1) {
      expect((await call(env, 'GET', path, undefined, null)).status).toBe(200);
    }
    expect((await call(env, 'GET', path, undefined, null)).status).toBe(429);
    // The viewer's own snapshot (and so its stream's reconnect) still has its quota.
    expect((await view(env, `/v1/live/${sessionId}/snapshot`, viewer)).status).toBe(200);
    const keys = [...limits['anon-ip'].counts.keys()];
    expect(keys.some((key) => key.startsWith('live-media:'))).toBe(true);
    expect(keys.some((key) => key.startsWith('live:'))).toBe(true);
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
    const file = (bytes: number) => ({ bytes, key: 'live-media/s/k' });
    const full = {
      files: Object.fromEntries(
        Array.from({ length: HOSTED_MEDIA_LIMITS.sessionFiles }, (_, index) => [
          `d${index}`,
          file(1),
        ]),
      ),
    };
    expect(overSessionBudget(full, 'new', 1)).toMatchObject({ status: 413, code: 'LIVE_LIMIT' });
    // Replacing a stored file adds no file.
    expect(overSessionBudget(full, 'd0', 1)).toBeUndefined();
    const heavy = { files: { a: file(HOSTED_MEDIA_LIMITS.sessionBytes - 10) } };
    expect(overSessionBudget(heavy, 'b', 11)).toMatchObject({ status: 413 });
    expect(overSessionBudget(heavy, 'b', 10)).toBeUndefined();
    expect(overSessionBudget(heavy, 'a', HOSTED_MEDIA_LIMITS.sessionBytes)).toBeUndefined();
  });

  it('reads AVIF sizes only from meta/iprp/ipco, wherever meta sits', () => {
    // A large mdat before meta, carrying bytes that look like a small ispe.
    const decoy = box('mdat', [...ispe(10, 10), ...new Array(1024 * 1024 + 64).fill(0)]);
    expect(probeHostedMedia('avif', avif([16_000, 16_000], decoy))).toMatchObject({
      ok: false,
      status: 413,
    });
    expect(probeHostedMedia('avif', avif([800, 600], decoy))).toEqual({
      ok: true,
      probe: { width: 800, height: 600 },
    });
    // A fake ispe inside mdat, and no meta: unreadable, never the decoy's size.
    const noMeta = new Uint8Array([
      ...box('ftyp', [...text('avif'), ...be32(0)]),
      ...box('mdat', ispe(10, 10)),
    ]);
    expect(probeHostedMedia('avif', noMeta)).toMatchObject({ ok: false, status: 415 });
    // An ispe at the top level, outside meta, is not read either.
    const loose = new Uint8Array([...box('ftyp', [...text('avif'), ...be32(0)]), ...ispe(10, 10)]);
    expect(probeHostedMedia('avif', loose)).toMatchObject({ ok: false, status: 415 });
    // A box count past the cap is unreadable.
    const many = new Uint8Array([
      ...box('ftyp', [...text('avif'), ...be32(0)]),
      ...Array.from({ length: 10_001 }, () => box('free', [])).flat(),
    ]);
    expect(probeHostedMedia('avif', many)).toMatchObject({ ok: false, status: 415 });
  });

  it('holds an MP4 to the largest of its declared and coded sizes and durations', () => {
    const honest = mp4Claims({
      movieSeconds: 5,
      mediaSeconds: 5,
      shown: [1280, 720],
      coded: [1280, 720],
    });
    expect(probeHostedMedia('mp4', honest)).toEqual({
      ok: true,
      probe: { durationMs: 5000, width: 1280, height: 720 },
    });
    // A small presentation size over a huge coded picture.
    expect(
      probeHostedMedia(
        'mp4',
        mp4Claims({ movieSeconds: 5, mediaSeconds: 5, shown: [100, 100], coded: [10_000, 360] }),
      ),
    ).toMatchObject({ ok: false, status: 413 });
    // A one-second movie header over an eleven-minute track.
    expect(
      probeHostedMedia(
        'mp4',
        mp4Claims({ movieSeconds: 1, mediaSeconds: 11 * 60, shown: [100, 100], coded: [100, 100] }),
      ),
    ).toMatchObject({ ok: false, status: 413 });
  });

  it('reads a WAV duration from the audio bytes it holds and refuses an inconsistent byte rate', () => {
    // The data chunk claims an hour; the file holds three seconds.
    const short = wav(3);
    const claimed = short.slice();
    claimed.set(le32(8000 * 3600), 40);
    expect(probeHostedMedia('wav', claimed)).toEqual({ ok: true, probe: { durationMs: 3000 } });
    // A byte rate that disagrees with sampleRate × blockAlign.
    const lying = short.slice();
    lying.set(le32(8_000_000), 28);
    expect(probeHostedMedia('wav', lying)).toMatchObject({ ok: false, status: 415 });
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
    expect(probeHostedMedia('avif', avif([800, 600]))).toEqual({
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

/** The subject that owns a started session, as its object stored it. */
function ownerOf(namespace: ReturnType<typeof setup>['namespace'], sessionId: string): string {
  const stored = defined(namespace.objects.get(sessionId)).storage.data.get('session') as {
    owner: string;
  };
  return stored.owner;
}

describe('hosted media upload limits across sessions and broken bodies', () => {
  it('caps the bytes one owner reads at once across sessions, and frees them when the upload ends', async () => {
    const { env, media, namespace, owners } = setup({ media: true });
    const { sessionId } = await withImage(env);
    const owner = ownerOf(namespace, sessionId);
    const later = clock.now.getTime() + 60_000;
    // Another of the owner's sessions is reading nearly the whole budget.
    expect(
      await beginOwnerUpload(
        owners,
        owner,
        'elsewhere',
        HOSTED_MEDIA_LIMITS.ownerUploadBytes - 8,
        later,
      ),
    ).toBeUndefined();
    const refused = await upload(env, sessionId, 'assets/shot.png', png(4, 4));
    expect(refused.status).toBe(429);
    expect(await json(refused)).toMatchObject({ code: 'LIVE_LIMIT' });
    expect(refused.headers.get('retry-after')).toBe('1');
    expect(media.objects.size).toBe(0);
    await endOwnerUpload(owners, owner, 'elsewhere');
    expect((await upload(env, sessionId, 'assets/shot.png', png(4, 4))).status).toBe(200);
    // Each upload gave its lease back.
    const counter = [...owners.objects.values()][0];
    expect(defined(counter).storage.data.has('uploads')).toBe(false);
  });

  it('lets a lease end on its own when its upload never ended it', async () => {
    const { owners } = setup({ media: true });
    const until = clock.now.getTime() + 1000;
    const all = HOSTED_MEDIA_LIMITS.ownerUploadBytes;
    expect(await beginOwnerUpload(owners, 'subject', 'stuck', all, until)).toBeUndefined();
    expect(await beginOwnerUpload(owners, 'subject', 'next', 1, until)).toMatchObject({
      code: 'LIVE_LIMIT',
    });
    // Another owner has its own budget.
    expect(await beginOwnerUpload(owners, 'other', 'theirs', all, until)).toBeUndefined();
    clock.now = new Date(until);
    expect(await beginOwnerUpload(owners, 'subject', 'next', 1, until + 1000)).toBeUndefined();
  });

  it('answers 400 when the client goes away mid-body, and frees the session and owner slots', async () => {
    const { env, media, owners } = setup({ media: true });
    const { sessionId } = await withImage(env);
    const bytes = png(40, 30);
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          controller.error(new TypeError('client disconnected'));
          return;
        }
        sent = true;
        controller.enqueue(bytes.slice(0, 8));
      },
    });
    const broken = await handleRequest(
      new Request(`${ORIGIN}/v1/live/${sessionId}/media/assets/shot.png`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-length': String(bytes.byteLength) },
        body,
        duplex: 'half',
      } as RequestInit),
      env,
      clock.now,
    );
    expect(broken.status).toBe(400);
    expect(await json(broken)).toMatchObject({ code: 'LIVE_BAD_REQUEST' });
    expect(media.objects.size).toBe(0);
    expect((await upload(env, sessionId, 'assets/shot.png', bytes)).status).toBe(200);
    const counter = [...owners.objects.values()][0];
    expect(defined(counter).storage.data.has('uploads')).toBe(false);
  });

  it('refuses a body that does not arrive within the deadline, and one whose stream fails', async () => {
    const silent = new ReadableStream<Uint8Array>({
      pull: () => new Promise<void>(() => undefined),
    });
    expect(await readBoundedBody(silent, 16, 10)).toEqual({ ok: false, reason: 'timeout' });
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new TypeError('reset'));
      },
    });
    expect(await readBoundedBody(failing, 16, 1000)).toEqual({ ok: false, reason: 'aborted' });
    const whole = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.close();
      },
    });
    expect(await readBoundedBody(whole, 2, 1000)).toEqual({
      ok: true,
      bytes: new Uint8Array([1, 2]),
    });
  });

  it('deletes an object left pending by an evicted upload before the next upload', async () => {
    const { env, media, namespace } = setup({ media: true });
    const { sessionId } = await withImage(env);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const put = media.put.bind(media);
    const putting = gate();
    // The put lands, then the object is evicted before the upload settles.
    vi.spyOn(media, 'put').mockImplementationOnce(async (key, value, options) => {
      await put(key, value, options);
      putting.open();
      return new Promise(() => undefined);
    });
    void upload(env, sessionId, 'assets/shot.png', png(4, 4));
    await putting.wait;
    const [orphan] = [...media.objects.keys()];
    namespace.evict(sessionId);
    expect((await upload(env, sessionId, 'assets/shot.png', png(8, 8))).status).toBe(200);
    const keys = [...media.objects.keys()];
    expect(keys).toHaveLength(1);
    expect(keys).not.toContain(orphan);
    const index = defined(namespace.objects.get(sessionId)).storage.data.get('media-files') as {
      pending?: string;
    };
    expect(index.pending).toBeUndefined();
    const logged = log.mock.calls.map((args) => String(args[0])).join('\n');
    expect(logged).toContain('ak-render.live-media-leftover-deleted');
    expect(logged).not.toContain(defined(orphan));
  });
});

describe('hosted media probes refuse a second claim', () => {
  it('refuses a WAV with a second fmt chunk', () => {
    const one = wav(1);
    // A second fmt chunk after the first: 192 kHz, block align 8.
    const second = [
      ...text('fmt '),
      ...le32(16),
      1,
      0,
      2,
      0,
      ...le32(192_000),
      ...le32(192_000 * 8),
      8,
      0,
      32,
      0,
    ];
    const twice = new Uint8Array([...one.slice(0, 36), ...second, ...one.slice(36)]);
    expect(probeHostedMedia('wav', one)).toEqual({ ok: true, probe: { durationMs: 1000 } });
    expect(probeHostedMedia('wav', twice)).toMatchObject({ ok: false, status: 415 });
  });

  it('refuses a fragmented MP4 and one whose duration is zero', () => {
    const honest = mp4(5, 640, 360);
    expect(probeHostedMedia('mp4', honest)).toMatchObject({ ok: true });
    const zero = mp4(0, 640, 360);
    expect(probeHostedMedia('mp4', zero)).toMatchObject({ ok: false, status: 415 });
    const mvhd = box('mvhd', [
      ...be32(0),
      ...be32(0),
      ...be32(0),
      ...be32(1000),
      ...be32(0),
      ...new Array(80).fill(0),
    ]);
    const withMvex = new Uint8Array([
      ...box('ftyp', [...text('isom'), ...be32(0), ...text('isom')]),
      ...box('moov', [...mvhd, ...box('mvex', box('mehd', [...be32(0), ...be32(0)]))]),
    ]);
    expect(probeHostedMedia('m4a', withMvex)).toMatchObject({ ok: false, status: 415 });
    // A top-level moof, even after a moov that claims a duration.
    const withMoof = new Uint8Array([
      ...honest,
      ...box('moof', box('mfhd', [...be32(0), ...be32(1)])),
    ]);
    expect(probeHostedMedia('mp4', withMoof)).toMatchObject({ ok: false, status: 415 });
  });

  it('refuses an AVIF with more than one meta, iprp or ipco', () => {
    const small = avif([10, 10]);
    const large = avif([16_000, 16_000]);
    // Two top-level meta boxes: the small one first.
    const twoMeta = new Uint8Array([
      ...small,
      ...large.slice(box('ftyp', [...text('avif'), ...be32(0), ...text('avif')]).length),
    ]);
    expect(probeHostedMedia('avif', small)).toEqual({ ok: true, probe: { width: 10, height: 10 } });
    expect(probeHostedMedia('avif', twoMeta)).toMatchObject({ ok: false, status: 415 });
    const ipco = (size: number) => box('ipco', ispe(size, size));
    const meta = (inside: number[]) =>
      box('meta', [
        ...be32(0),
        ...box('hdlr', [...be32(0), ...be32(0), ...text('pict')]),
        ...inside,
      ]);
    const ftyp = box('ftyp', [...text('avif'), ...be32(0), ...text('avif')]);
    const twoIprp = new Uint8Array([
      ...ftyp,
      ...meta([...box('iprp', ipco(10)), ...box('iprp', ipco(16_000))]),
    ]);
    expect(probeHostedMedia('avif', twoIprp)).toMatchObject({ ok: false, status: 415 });
    const twoIpco = new Uint8Array([...ftyp, ...meta(box('iprp', [...ipco(10), ...ipco(16_000)]))]);
    expect(probeHostedMedia('avif', twoIpco)).toMatchObject({ ok: false, status: 415 });
  });
});
