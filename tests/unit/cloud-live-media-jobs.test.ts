/**
 * Hosted media jobs (#334) through the Worker's real routing, auth and rate
 * limits, the real `LiveSessionObject` and `LiveOwnerObject`, over an
 * in-memory media bucket: probe, thumbnail and transcode, their budgets,
 * cancellation, failure typing, tenant isolation, concurrency caps and the
 * `media.status` stages they report.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../apps/cloud/src/bindings.js';
import { routeOperation } from '../../apps/cloud/src/failure-classify.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import {
  MEDIA_JOB_BUDGETS,
  MEDIA_JOB_LIMITS,
  type MediaAdapterRequest,
  type MediaJobAdapter,
  type MediaJobBudget,
  type MediaJobKind,
  refusingMediaAdapter,
} from '../../apps/cloud/src/live-media-jobs.js';
import { LiveSessionObject } from '../../apps/cloud/src/live-session-object.js';
import { mp3, mp3Ms, webm } from './support/av-fixtures.js';
import {
  call,
  clock,
  FakeNamespace,
  json,
  ORIGIN,
  OTHER_TOKEN,
  resetClock,
  setup,
  TOKEN,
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
const text = (value: string): number[] => [...new TextEncoder().encode(value)];
const box = (type: string, payload: number[]): number[] => [
  ...be32(8 + payload.length),
  ...text(type),
  ...payload,
];

/** A minimal MP4 a transcode adapter can "produce": movie header and one track size. */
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
    ...new Array(32).fill(7),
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

/** A scriptable adapter: each call is recorded, and answers what `respond` returns. */
function testAdapter(
  respond: (
    request: MediaAdapterRequest,
    signal: AbortSignal,
  ) => ReturnType<MediaJobAdapter['run']>,
) {
  const calls: { request: MediaAdapterRequest; signal: AbortSignal }[] = [];
  const adapter: MediaJobAdapter = {
    run(request, signal) {
      calls.push({ request, signal });
      return respond(request, signal);
    },
  };
  return { adapter, calls };
}

/** An adapter that holds every job until `release` opens, or until its signal aborts. */
function heldAdapter(output: () => Uint8Array = () => mp4(2, 320, 240)) {
  const release = gate();
  const started = gate();
  const held = testAdapter(async (_request, signal) => {
    started.open();
    await Promise.race([
      release.wait,
      new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      ),
    ]);
    return { ok: true, bytes: output() };
  });
  return { ...held, release: release.open, started: started.wait };
}

function withJobs(
  options: {
    adapter?: MediaJobAdapter;
    budgets?: Partial<Record<MediaJobKind, Partial<MediaJobBudget>>>;
    media?: boolean;
  } = {},
) {
  const h = setup({ media: options.media !== false });
  const budgets = Object.fromEntries(
    (Object.keys(MEDIA_JOB_BUDGETS) as MediaJobKind[]).map((kind) => [
      kind,
      { ...MEDIA_JOB_BUDGETS[kind], ...options.budgets?.[kind] },
    ]),
  ) as Record<MediaJobKind, MediaJobBudget>;
  const namespace = new FakeNamespace(
    () => h.env,
    (state, env) =>
      new LiveSessionObject(state, env, () => clock.now, {
        ...(options.adapter === undefined ? {} : { mediaAdapter: options.adapter }),
        mediaJobBudgets: budgets,
      }),
  );
  h.env.LIVE_SESSIONS = namespace;
  return { ...h, namespace };
}

const BLOCKS = [
  {
    type: 'video',
    id: 'clip',
    src: 'assets/clip.mp4',
    poster: 'assets/poster.png',
    title: 'Clip',
    fallback: { description: 'The product clip' },
  },
  {
    type: 'video',
    id: 'raw',
    src: 'assets/raw.webm',
    title: 'Raw',
    fallback: { description: 'The raw take' },
  },
  {
    type: 'audio',
    id: 'voice',
    src: 'assets/voice.mp3',
    title: 'Voice',
    fallback: { description: 'A voice note' },
  },
];

async function upload(
  env: Env,
  sessionId: string,
  path: string,
  bytes: Uint8Array,
  token = TOKEN,
): Promise<Response> {
  return handleRequest(
    new Request(`${ORIGIN}/v1/live/${sessionId}/media/${path}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-length': String(bytes.byteLength) },
      body: bytes,
      duplex: 'half',
    } as RequestInit),
    env,
    clock.now,
  );
}

/** A session with the media blocks committed and the raw WebM and the MP3 uploaded. */
async function session(env: Env, token = TOKEN, title = 'Jobs') {
  const started = await json(
    await call(env, 'POST', '/v1/live', { title, idempotencyKey: title }, token),
  );
  const sessionId = started.sessionId as string;
  const committed = await call(
    env,
    'POST',
    `/v1/live/${sessionId}/update`,
    {
      baseRevision: 0,
      ops: [{ op: 'replace', path: '/blocks', value: BLOCKS }],
      idempotencyKey: 'blocks',
    },
    token,
  );
  expect(committed.status, JSON.stringify(await committed.clone().json())).toBe(200);
  const raw = await upload(
    env,
    sessionId,
    'assets/raw.webm',
    webm({ durationUnits: 4000, video: [640, 360], clusters: [{ at: 0, blocks: [0] }] }),
    token,
  );
  expect(raw.status, JSON.stringify(await raw.clone().json())).toBe(200);
  const voice = await upload(env, sessionId, 'assets/voice.mp3', mp3(20), token);
  expect(voice.status, JSON.stringify(await voice.clone().json())).toBe(200);
  return sessionId;
}

const startJob = (env: Env, sessionId: string, body: Record<string, unknown>, token = TOKEN) =>
  call(env, 'POST', `/v1/live/${sessionId}/jobs`, body, token);

async function job(env: Env, sessionId: string, jobId: string, token = TOKEN) {
  const response = await call(env, 'GET', `/v1/live/${sessionId}/jobs/${jobId}`, undefined, token);
  return { status: response.status, body: await json(response) };
}

async function mediaState(env: Env, sessionId: string, key: string) {
  const snapshot = await json(await call(env, 'GET', `/v1/live/${sessionId}/snapshot`));
  return (snapshot.media as Record<string, unknown>)[key];
}

/** Let queued promise work (a job's next step) run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Poll until `done` holds; a job ends on its own schedule, so a fixed sleep races a slow runner. */
async function until(done: () => Promise<boolean>, what: string, within = 5000) {
  const deadline = Date.now() + within;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** Wait until the job has left `running`. */
async function untilEnded(env: Env, sessionId: string, jobId: string, token = TOKEN) {
  await until(
    async () =>
      ((await job(env, sessionId, jobId, token)).body.job as { status?: string } | undefined)
        ?.status !== 'running',
    `job ${jobId}`,
  );
}

/** Wait until no job of the session is running. */
async function untilIdle(env: Env, sessionId: string, token = TOKEN) {
  await until(async () => {
    const listed = await json(
      await call(env, 'GET', `/v1/live/${sessionId}/jobs`, undefined, token),
    );
    return (listed.jobs as { status: string }[]).every((entry) => entry.status !== 'running');
  }, `session ${sessionId} to go idle`);
}

describe('hosted media jobs', () => {
  it('probes an uploaded file for real and reports probing, then ready with the measured size', async () => {
    const { env } = withJobs();
    const sessionId = await session(env);
    const started = await startJob(env, sessionId, {
      kind: 'probe',
      input: 'assets/raw.webm',
      key: 'raw',
    });
    expect(started.status).toBe(202);
    const body = await json(started);
    const record = body.job as Record<string, unknown>;
    expect(record).toMatchObject({
      kind: 'probe',
      status: 'running',
      stage: 'probing',
      input: 'assets/raw.webm',
    });
    await untilEnded(env, sessionId, record.jobId as string);
    const done = await job(env, sessionId, record.jobId as string);
    expect(done.body.job).toMatchObject({
      status: 'succeeded',
      result: { durationMs: 4000, width: 640, height: 360 },
    });
    expect(await mediaState(env, sessionId, 'raw')).toEqual({
      state: 'ready',
      width: 640,
      height: 360,
    });

    // `wait: true` answers when the job ends; an audio probe has no picture size.
    const waited = await json(
      await startJob(env, sessionId, { kind: 'probe', input: 'assets/voice.mp3', wait: true }),
    );
    expect(waited.job).toMatchObject({ status: 'succeeded', result: { durationMs: mp3Ms(20) } });
    expect((waited.job as { result: Record<string, unknown> }).result.width).toBeUndefined();

    const listed = await json(await call(env, 'GET', `/v1/live/${sessionId}/jobs`));
    expect((listed.jobs as unknown[]).length).toBe(2);
  });

  it('refuses thumbnail and transcode honestly by default: unsupported, nothing stored, the block failed', async () => {
    const { env, media } = withJobs();
    const sessionId = await session(env);
    const before = media.objects.size;
    for (const [kind, output] of [
      ['transcode', 'assets/clip.mp4'],
      ['thumbnail', 'assets/poster.png'],
    ] as const) {
      const done = await json(
        await startJob(env, sessionId, {
          kind,
          input: 'assets/raw.webm',
          output,
          key: 'clip',
          wait: true,
        }),
      );
      expect(done.job).toMatchObject({
        kind,
        status: 'failed',
        failure: { reason: 'unsupported', code: 'unsupported' },
      });
      expect(String((done.job as { failure: { message: string } }).failure.message)).toContain(
        'cannot run ffmpeg',
      );
      expect(await mediaState(env, sessionId, 'clip')).toEqual({
        state: 'failed',
        reason: 'unsupported',
      });
    }
    expect(media.objects.size).toBe(before);
    const outcome = await refusingMediaAdapter.run(
      { kind: 'transcode' } as MediaAdapterRequest,
      new AbortController().signal,
    );
    expect(outcome.ok).toBe(false);
  });

  it('runs a transcode through an adapter, reports the real stages and stores the output through the upload checks', async () => {
    const held = heldAdapter();
    const { env, media } = withJobs({ adapter: held.adapter });
    const sessionId = await session(env);
    const response = await startJob(env, sessionId, {
      kind: 'transcode',
      input: 'assets/raw.webm',
      output: 'assets/clip.mp4',
      key: 'clip',
    });
    const jobId = ((await json(response)).job as { jobId: string }).jobId;
    await held.started;
    // While the adapter runs, the block says so.
    expect(await mediaState(env, sessionId, 'clip')).toEqual({
      state: 'processing',
      stage: 'transcoding',
    });
    expect((await job(env, sessionId, jobId)).body.job).toMatchObject({
      status: 'running',
      stage: 'transcoding',
    });
    const request = held.calls[0]?.request;
    expect(request).toMatchObject({
      kind: 'transcode',
      input: { contentType: 'video/webm', probe: { durationMs: 4000, width: 640, height: 360 } },
      output: { extension: 'mp4', contentType: 'video/mp4' },
      budget: MEDIA_JOB_BUDGETS.transcode,
    });
    held.release();
    await untilEnded(env, sessionId, jobId);
    expect((await job(env, sessionId, jobId)).body.job).toMatchObject({
      status: 'succeeded',
      result: { durationMs: 2000, width: 320, height: 240, contentType: 'video/mp4' },
    });
    expect(await mediaState(env, sessionId, 'clip')).toEqual({
      state: 'ready',
      width: 320,
      height: 240,
    });
    const keys = [...media.objects.keys()];
    expect(keys.every((key) => key.startsWith(`live-media/${sessionId}/`))).toBe(true);
    expect(keys.length).toBe(3);
  });

  it('keeps a size the writer declared instead of the measured one', async () => {
    const { env } = withJobs({
      adapter: testAdapter(async () => ({ ok: true, bytes: png(64, 48) })).adapter,
    });
    const sessionId = await session(env);
    const reported = await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 1,
      ops: [],
      media: [{ key: 'clip', state: 'pending', width: 1280, height: 720 }],
      idempotencyKey: 'declare',
    });
    expect(reported.status).toBe(200);
    const done = await json(
      await startJob(env, sessionId, {
        kind: 'thumbnail',
        input: 'assets/raw.webm',
        output: 'assets/poster.png',
        key: 'clip',
        atMs: 1000,
        wait: true,
      }),
    );
    expect(done.job).toMatchObject({
      status: 'succeeded',
      result: { width: 64, height: 48, contentType: 'image/png' },
    });
    expect(await mediaState(env, sessionId, 'clip')).toEqual({
      state: 'ready',
      width: 1280,
      height: 720,
    });
  });

  it('types every failure: wall time, CPU time, output size, a rejected output, an adapter error and a thrown adapter', async () => {
    const cases: {
      name: string;
      respond: Parameters<typeof testAdapter>[0];
      code: string;
      reason: string;
    }[] = [
      {
        name: 'wall',
        respond: (_request, signal) =>
          new Promise((resolve) =>
            signal.addEventListener('abort', () =>
              resolve({ ok: false, reason: 'error', message: 'stopped' }),
            ),
          ),
        code: 'budget-wall',
        reason: 'timeout',
      },
      {
        name: 'cpu',
        respond: async () => ({ ok: true, bytes: mp4(1, 8, 8), usage: { cpuMs: 99_999 } }),
        code: 'budget-cpu',
        reason: 'timeout',
      },
      {
        name: 'big',
        respond: async () => ({ ok: true, bytes: new Uint8Array(2048).fill(1) }),
        code: 'budget-bytes',
        reason: 'too-large',
      },
      {
        name: 'empty',
        respond: async () => ({ ok: true, bytes: new Uint8Array(0) }),
        code: 'budget-bytes',
        reason: 'too-large',
      },
      {
        name: 'not mp4',
        respond: async () => ({ ok: true, bytes: png(8, 8) }),
        code: 'output-rejected',
        reason: 'error',
      },
      {
        name: 'error',
        respond: async () => ({ ok: false, reason: 'error', message: 'codec failed' }),
        code: 'adapter-error',
        reason: 'error',
      },
      {
        name: 'throws',
        respond: async () => {
          throw new TypeError('boom');
        },
        code: 'adapter-error',
        reason: 'error',
      },
    ];
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (const entry of cases) {
      const { env, media } = withJobs({
        adapter: testAdapter(entry.respond).adapter,
        budgets: { transcode: { wallMs: 30, outputBytes: 1024 } },
      });
      const sessionId = await session(env, TOKEN, entry.name);
      const before = media.objects.size;
      const done = await json(
        await startJob(env, sessionId, {
          kind: 'transcode',
          input: 'assets/raw.webm',
          output: 'assets/clip.mp4',
          key: 'clip',
          wait: true,
        }),
      );
      expect(done.job, entry.name).toMatchObject({
        status: 'failed',
        failure: { code: entry.code, reason: entry.reason },
      });
      expect(await mediaState(env, sessionId, 'clip'), entry.name).toEqual({
        state: 'failed',
        reason: entry.reason,
      });
      expect(media.objects.size, entry.name).toBe(before);
    }
    // A thrown adapter error is logged by name only: no path, key or message.
    const logged = log.mock.calls.map((args) => String(args[0])).join('\n');
    expect(logged).toContain('ak-render.live-media-job-failed');
    expect(logged).toContain('"code":"TypeError"');
    expect(logged).not.toContain('boom');
    expect(logged).not.toContain('raw.webm');
  });

  it('holds the input to its budgets before any adapter runs', async () => {
    const { adapter, calls } = testAdapter(async () => ({ ok: true, bytes: mp4(1, 8, 8) }));
    const short = withJobs({
      adapter,
      budgets: { transcode: { durationMs: 1000 }, probe: { probeSteps: 3 } },
    });
    const sessionId = await session(short.env);
    const long = await json(
      await startJob(short.env, sessionId, {
        kind: 'transcode',
        input: 'assets/raw.webm',
        output: 'assets/clip.mp4',
        wait: true,
      }),
    );
    expect(long.job).toMatchObject({
      status: 'failed',
      failure: { code: 'budget-duration', reason: 'too-large' },
    });
    const steps = await json(
      await startJob(short.env, sessionId, {
        kind: 'probe',
        input: 'assets/voice.mp3',
        key: 'voice',
        wait: true,
      }),
    );
    expect(steps.job).toMatchObject({
      status: 'failed',
      failure: { code: 'budget-steps', reason: 'too-large' },
    });
    expect(await mediaState(short.env, sessionId, 'voice')).toEqual({
      state: 'failed',
      reason: 'too-large',
    });
    expect(calls).toHaveLength(0);

    const small = withJobs({ adapter, budgets: { probe: { inputBytes: 16 } } });
    const other = await session(small.env);
    const refused = await startJob(small.env, other, { kind: 'probe', input: 'assets/raw.webm' });
    expect(refused.status, JSON.stringify(await refused.clone().json())).toBe(413);
    expect((await json(refused)).code).toBe('LIVE_LIMIT');
  });

  it('cancels a running job: the adapter is aborted, the record and the block say cancelled, and a repeat changes nothing', async () => {
    const held = heldAdapter();
    const { env, media } = withJobs({ adapter: held.adapter });
    const sessionId = await session(env);
    const before = media.objects.size;
    const jobId = (
      (
        await json(
          await startJob(env, sessionId, {
            kind: 'transcode',
            input: 'assets/raw.webm',
            output: 'assets/clip.mp4',
            key: 'clip',
          }),
        )
      ).job as { jobId: string }
    ).jobId;
    await held.started;
    const cancelled = await json(
      await call(env, 'POST', `/v1/live/${sessionId}/jobs/${jobId}/cancel`),
    );
    expect(cancelled.job).toMatchObject({
      status: 'cancelled',
      failure: { code: 'cancelled', reason: 'cancelled' },
    });
    expect(held.calls[0]?.signal.aborted).toBe(true);
    expect(await mediaState(env, sessionId, 'clip')).toEqual({
      state: 'failed',
      reason: 'cancelled',
    });
    // The adapter finishing late stores nothing.
    held.release();
    await settle();
    expect(media.objects.size).toBe(before);
    const again = await json(await call(env, 'POST', `/v1/live/${sessionId}/jobs/${jobId}/cancel`));
    expect(again.job).toMatchObject({ status: 'cancelled' });
  });

  it('stores nothing when the job is cancelled while its output is being written', async () => {
    const held = heldAdapter();
    const { env, media } = withJobs({ adapter: held.adapter });
    const sessionId = await session(env);
    const before = media.objects.size;
    const write = gate();
    const writing = gate();
    const put = media.put.bind(media);
    media.put = async (...args: Parameters<typeof put>) => {
      writing.open();
      await write.wait;
      return put(...args);
    };
    const jobId = (
      (
        await json(
          await startJob(env, sessionId, {
            kind: 'transcode',
            input: 'assets/raw.webm',
            output: 'assets/clip.mp4',
            key: 'clip',
          }),
        )
      ).job as { jobId: string }
    ).jobId;
    await held.started;
    held.release();
    await writing.wait;
    const cancelled = await json(
      await call(env, 'POST', `/v1/live/${sessionId}/jobs/${jobId}/cancel`),
    );
    expect(cancelled.job).toMatchObject({ status: 'cancelled', failure: { code: 'cancelled' } });
    write.open();
    await settle();
    expect(media.objects.size).toBe(before);
    expect((await job(env, sessionId, jobId)).body.job).toMatchObject({ status: 'cancelled' });
    expect(await mediaState(env, sessionId, 'clip')).toEqual({
      state: 'failed',
      reason: 'cancelled',
    });
  });

  it('stores nothing when the revision stops referencing the output path while the job runs', async () => {
    const held = heldAdapter();
    const { env, media } = withJobs({ adapter: held.adapter });
    const sessionId = await session(env);
    const before = media.objects.size;
    const jobId = (
      (
        await json(
          await startJob(env, sessionId, {
            kind: 'transcode',
            input: 'assets/raw.webm',
            output: 'assets/clip.mp4',
          }),
        )
      ).job as { jobId: string }
    ).jobId;
    await held.started;
    const dropped = await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 1,
      ops: [
        { op: 'replace', path: '/blocks', value: BLOCKS.filter((block) => block.id !== 'clip') },
      ],
      idempotencyKey: 'drop-clip',
    });
    expect(dropped.status, JSON.stringify(await dropped.clone().json())).toBe(200);
    held.release();
    await untilEnded(env, sessionId, jobId);
    expect((await job(env, sessionId, jobId)).body.job).toMatchObject({
      status: 'failed',
      failure: { code: 'output-rejected', reason: 'error' },
    });
    expect(media.objects.size).toBe(before);
  });

  it('types a thumbnail moment past the end of the input as out of range, before any adapter runs', async () => {
    const adapter = testAdapter(async () => ({ ok: true, bytes: png(64, 48) }));
    const { env } = withJobs({ adapter: adapter.adapter });
    const sessionId = await session(env);
    const done = await json(
      await startJob(env, sessionId, {
        kind: 'thumbnail',
        input: 'assets/raw.webm',
        output: 'assets/poster.png',
        atMs: 4001,
        wait: true,
      }),
    );
    expect(done.job).toMatchObject({
      status: 'failed',
      failure: { code: 'out-of-range', reason: 'error' },
    });
    expect(String((done.job as { failure: { message: string } }).failure.message)).toContain(
      '4000 ms',
    );
    expect(adapter.calls.length).toBe(0);
  });

  it('stops running jobs when the session is cancelled, and refuses new ones', async () => {
    const held = heldAdapter();
    const { env } = withJobs({ adapter: held.adapter });
    const sessionId = await session(env);
    const jobId = (
      (
        await json(
          await startJob(env, sessionId, {
            kind: 'transcode',
            input: 'assets/raw.webm',
            output: 'assets/clip.mp4',
          }),
        )
      ).job as {
        jobId: string;
      }
    ).jobId;
    await held.started;
    expect((await call(env, 'POST', `/v1/live/${sessionId}/cancel`)).status).toBe(200);
    expect(held.calls[0]?.signal.aborted).toBe(true);
    expect((await job(env, sessionId, jobId)).body.job).toMatchObject({
      status: 'cancelled',
      failure: { code: 'session-ended' },
    });
    const refused = await startJob(env, sessionId, { kind: 'probe', input: 'assets/raw.webm' });
    expect(refused.status).toBe(409);
    expect((await json(refused)).code).toBe('LIVE_CLOSED');
  });

  it('caps running jobs per session and per owner, and frees the slots when jobs end', async () => {
    const held = heldAdapter();
    const { env, owners } = withJobs({ adapter: held.adapter });
    const transcode = { kind: 'transcode', input: 'assets/raw.webm', output: 'assets/clip.mp4' };
    const first = await session(env, TOKEN, 'one');
    for (let index = 0; index < MEDIA_JOB_LIMITS.sessionRunning; index += 1) {
      expect((await startJob(env, first, transcode)).status).toBe(202);
    }
    const third = await startJob(env, first, transcode);
    expect(third.status).toBe(429);
    expect(third.headers.get('retry-after')).toBe('1');
    expect((await json(third)).code).toBe('LIVE_LIMIT');

    const second = await session(env, TOKEN, 'two');
    const thirdSession = await session(env, TOKEN, 'three');
    for (
      let index = 0;
      index < MEDIA_JOB_LIMITS.ownerRunning - MEDIA_JOB_LIMITS.sessionRunning;
      index += 1
    ) {
      expect((await startJob(env, second, transcode)).status).toBe(202);
    }
    const overOwner = await startJob(env, thirdSession, transcode);
    expect(overOwner.status).toBe(429);
    expect(String((await json(overOwner)).message)).toContain(
      `${MEDIA_JOB_LIMITS.ownerRunning} media jobs`,
    );

    // Another owner is not held back by this one.
    const theirs = await session(env, OTHER_TOKEN, 'theirs');
    expect((await startJob(env, theirs, transcode, OTHER_TOKEN)).status).toBe(202);

    held.release();
    for (const id of [first, second]) await untilIdle(env, id);
    await untilIdle(env, theirs, OTHER_TOKEN);
    expect((await startJob(env, thirdSession, transcode)).status).toBe(202);
    await untilIdle(env, thirdSession);
    // Every lease went back to the owner counter.
    for (const entry of owners.objects.values())
      expect(entry.storage.data.has('uploads')).toBe(false);
  });

  it('keeps tenants and sessions apart', async () => {
    const { env } = withJobs();
    const mine = await session(env, TOKEN, 'mine');
    const theirs = await session(env, OTHER_TOKEN, 'theirs');
    const done = await json(
      await startJob(env, mine, { kind: 'probe', input: 'assets/raw.webm', wait: true }),
    );
    const jobId = (done.job as { jobId: string }).jobId;
    // Another tenant cannot start, list, read or cancel in my session.
    for (const response of [
      await startJob(env, mine, { kind: 'probe', input: 'assets/raw.webm' }, OTHER_TOKEN),
      await call(env, 'GET', `/v1/live/${mine}/jobs`, undefined, OTHER_TOKEN),
      await call(env, 'GET', `/v1/live/${mine}/jobs/${jobId}`, undefined, OTHER_TOKEN),
      await call(env, 'POST', `/v1/live/${mine}/jobs/${jobId}/cancel`, undefined, OTHER_TOKEN),
    ]) {
      expect(response.status).toBe(404);
      expect((await json(response)).code).toBe('LIVE_NOT_FOUND');
    }
    // My job id means nothing in their session, even to them.
    expect((await job(env, theirs, jobId, OTHER_TOKEN)).status).toBe(404);
    // Without a bearer.
    expect((await call(env, 'GET', `/v1/live/${mine}/jobs`, undefined, null)).status).toBe(401);
  });

  it('only reads files this session uploaded and only writes paths the page references', async () => {
    const { env } = withJobs();
    const sessionId = await session(env);
    const refusals: [Record<string, unknown>, string][] = [
      [{ kind: 'probe', input: 'assets/clip.mp4' }, 'upload it first'],
      [{ kind: 'probe', input: 'assets/elsewhere.webm' }, 'not referenced'],
      [{ kind: 'probe', input: '../raw.webm' }, 'relative media path'],
      [{ kind: 'probe', input: 'assets/raw.webm', output: 'assets/clip.mp4' }, 'no output'],
      [
        { kind: 'transcode', input: 'assets/raw.webm', output: 'assets/other.mp4' },
        'not referenced',
      ],
      [{ kind: 'transcode', input: 'assets/raw.webm', output: 'assets/raw.webm' }, 'differ'],
      [
        { kind: 'transcode', input: 'assets/raw.webm', output: 'assets/poster.png' },
        'video or audio',
      ],
      [
        { kind: 'thumbnail', input: 'assets/raw.webm', output: 'assets/clip.mp4' },
        'thumbnail is written',
      ],
      [
        { kind: 'thumbnail', input: 'assets/raw.webm', output: 'assets/poster.png', atMs: -1 },
        'atMs',
      ],
      [{ kind: 'probe', input: 'assets/raw.webm', key: 'nope' }, 'key names no block'],
      [{ kind: 'resize', input: 'assets/raw.webm' }, 'kind is one of'],
      [{ kind: 'probe', input: 'assets/raw.webm', shell: 'rm -rf' }, 'takes no "shell"'],
    ];
    for (const [body, message] of refusals) {
      const response = await startJob(env, sessionId, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(String((await json(response)).message), JSON.stringify(body)).toContain(message);
    }
    const wrongMethod = await call(env, 'PUT', `/v1/live/${sessionId}/jobs`, {});
    expect(wrongMethod.status).toBe(400);
    expect(String((await json(wrongMethod)).message)).toContain('POST or GET');
    expect((await call(env, 'GET', `/v1/live/${sessionId}/jobs/not-a-job`)).status).toBe(404);
  });

  it('replays a job by its idempotency key and refuses the key for a different job', async () => {
    const { env } = withJobs();
    const sessionId = await session(env);
    const first = await json(
      await startJob(env, sessionId, {
        kind: 'probe',
        input: 'assets/raw.webm',
        idempotencyKey: 'p1',
        wait: true,
      }),
    );
    const again = await startJob(env, sessionId, {
      kind: 'probe',
      input: 'assets/raw.webm',
      idempotencyKey: 'p1',
    });
    expect(again.status).toBe(200);
    const replay = await json(again);
    expect(replay.replayed).toBe(true);
    expect((replay.job as { jobId: string }).jobId).toBe((first.job as { jobId: string }).jobId);
    const conflict = await startJob(env, sessionId, {
      kind: 'probe',
      input: 'assets/voice.mp3',
      idempotencyKey: 'p1',
    });
    expect(conflict.status).toBe(409);
  });

  it('marks a job an eviction interrupted as failed, and says so on the block', async () => {
    const held = heldAdapter();
    const { env, namespace } = withJobs({ adapter: held.adapter });
    const sessionId = await session(env);
    const jobId = (
      (
        await json(
          await startJob(env, sessionId, {
            kind: 'transcode',
            input: 'assets/raw.webm',
            output: 'assets/clip.mp4',
            key: 'clip',
          }),
        )
      ).job as { jobId: string }
    ).jobId;
    await held.started;
    namespace.evict(sessionId);
    expect((await job(env, sessionId, jobId)).body.job).toMatchObject({
      status: 'failed',
      failure: { code: 'interrupted', reason: 'error' },
    });
    expect(await mediaState(env, sessionId, 'clip')).toEqual({ state: 'failed', reason: 'error' });
    held.release();
  });

  it('stays off without the media bucket', async () => {
    const { env } = withJobs({ media: false });
    const started = await json(await call(env, 'POST', '/v1/live', { title: 'Off' }));
    const response = await startJob(env, started.sessionId as string, {
      kind: 'probe',
      input: 'assets/raw.webm',
    });
    expect(response.status).toBe(503);
    expect((await json(response)).code).toBe('LIVE_UNAVAILABLE');
  });

  it('names job routes by pattern in failure events, never by id', () => {
    expect(routeOperation('POST', '/v1/live/abcdefghijklmnop/jobs')).toBe('POST /v1/live/:id/jobs');
    expect(
      routeOperation('GET', '/v1/live/abcdefghijklmnop/jobs/0b9a3c3e-1111-4222-8333-944455556666'),
    ).toBe('GET /v1/live/:id/jobs');
    expect(
      routeOperation(
        'POST',
        '/v1/live/abcdefghijklmnop/jobs/0b9a3c3e-1111-4222-8333-944455556666/cancel',
      ),
    ).toBe('POST /v1/live/:id/jobs');
  });
});
