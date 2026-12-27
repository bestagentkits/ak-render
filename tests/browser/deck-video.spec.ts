/**
 * A narrated deck as MP4 and WebM: every frame counted, every beep found where
 * the schedule puts it, clicks visible on their cue. Needs ffmpeg and ffprobe;
 * `DECK_VIDEO=required` makes their absence fail. The five-minute sample runs
 * with `DECK_VIDEO_SAMPLE=<folder>` and writes its videos and figures there.
 */

import { type ChildProcess, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { run } from '../../src/cli.js';
import { fiveMinuteDeck, shortDeck } from '../unit/deck-video-fixtures.js';
import { browserWorkspace } from './browser-workspace.js';
import { drawnPictures, half } from './deck-pictures.js';

const workspace = browserWorkspace('deck-video');
const tools = ['ffmpeg', 'ffprobe'].every((tool) => spawnSync(tool, ['-version']).status === 0);
const RATE = 48_000;
const FPS = 30;

test.describe.configure({ mode: 'serial' });
test.skip(!tools && process.env.DECK_VIDEO !== 'required', 'ffmpeg is not installed');

interface Outcome {
  code: number;
  out: string;
  errors: string;
}

async function cli(args: string[]): Promise<Outcome> {
  let out = '';
  let errors = '';
  const code = await run(args, {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      errors += text;
    },
  });
  return { code, out, errors };
}

function deckFile(name: string, deck: object): string {
  const file = join(workspace.dir(), `${name}.json`);
  writeFileSync(file, JSON.stringify(deck));
  return file;
}

const exportArgs = (deck: string, out: string, ...more: string[]) => [
  'export',
  deck,
  '--format',
  out.endsWith('webm') ? 'webm' : 'mp4',
  '--out',
  out,
  '--chromium',
  chromium.executablePath(),
  '--json',
  ...more,
];

/** Decoded frame count and container facts, as ffprobe reads them. */
function probe(file: string) {
  const text = execFileSync('ffprobe', [
    ...['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file],
  ]).toString();
  const data = JSON.parse(text) as {
    format: { duration: string };
    streams: Record<string, string>[];
  };
  const video = data.streams.find((s) => s.codec_type === 'video') as Record<string, string>;
  const audio = data.streams.find((s) => s.codec_type === 'audio');
  return { duration: Number(data.format.duration), video, audio };
}

/** Every decoded frame, scaled small, in grey. */
function greyFrames(file: string, width = 160, height = 90): Buffer[] {
  const raw = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-vf', `scale=${width}:${height},format=gray`].concat([
      '-f',
      'rawvideo',
      '-',
    ]),
    { maxBuffer: 1024 * 1024 * 1024 },
  );
  const size = width * height;
  return Array.from({ length: raw.length / size }, (_, i) =>
    raw.subarray(i * size, (i + 1) * size),
  );
}

/** Seconds at which the decoded sound starts again after at least 0.2 s of quiet. */
function onsets(file: string): number[] {
  const raw = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      file,
      '-map',
      '0:a:0',
      '-ac',
      '1',
      '-ar',
      String(RATE),
      '-f',
      's16le',
      '-',
    ],
    { maxBuffer: 1024 * 1024 * 1024 },
  );
  const found: number[] = [];
  let loud = Number.NEGATIVE_INFINITY;
  for (let i = 0; i * 2 < raw.length; i += 1) {
    if (Math.abs(raw.readInt16LE(i * 2)) < 4_000) continue;
    if (i - loud > RATE / 5) found.push(i / RATE);
    loud = i;
  }
  return found;
}

/** Pixels that changed clearly between two frames. */
const changed = (a: Buffer, b: Buffer): number =>
  a.reduce((sum, value, i) => sum + (Math.abs(value - (b[i] as number)) > 12 ? 1 : 0), 0);

/** A frame of one flat shade: nothing of the slide is on it. */
const blank = (frame: Buffer): boolean => {
  let low = 255;
  let high = 0;
  for (const value of frame) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return high - low < 6;
};

const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
// This worker's own temporary folder, so that only its exports are counted.
const scratch = join(workspace.dir(), 'tmp');
const leftovers = () => readdirSync(scratch).filter((name) => name.startsWith('.ak-render-video-'));
const machineTmp = process.env.TMPDIR;
test.beforeEach(() => {
  mkdirSync(scratch, { recursive: true });
  process.env.TMPDIR = scratch;
});
test.afterEach(() => {
  if (machineTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = machineTmp;
});

test('writes both containers with the planned frames, sound and clicks', async () => {
  test.setTimeout(300_000);
  const deck = deckFile('short', shortDeck());
  for (const format of ['mp4', 'webm']) {
    const out = join(workspace.dir(), `short.${format}`);
    const result = await cli(exportArgs(deck, out, '--scale', '1'));
    expect(result.code, result.errors + result.out).toBe(0);
    const receipt = JSON.parse(result.out);
    // 3 s of narration, 5 s less a 0.5 s trim, and a stated 2 s.
    expect(receipt.slides.map((s: { frames: number }) => s.frames)).toEqual([90, 135, 60]);
    expect(receipt.slides[1].clicks).toEqual([120, 165]);
    expect(receipt.frames).toBe(285);
    expect(receipt.captured).toBeLessThan(150);

    const found = probe(out);
    expect(Number(found.video.nb_read_frames)).toBe(285);
    expect([found.video.width, found.video.height]).toEqual([1280, 720]);
    expect(found.video.codec_name).toBe(format === 'mp4' ? 'h264' : 'vp9');
    expect(found.audio?.codec_name).toBe(format === 'mp4' ? 'aac' : 'opus');
    expect(Math.abs(found.duration - 9.5)).toBeLessThanOrEqual(1 / FPS);

    // Intro at 0.5 s; then the trimmed narration from 3 s.
    const expected = [0.5, 4, 5.5, 6.5];
    const heard = onsets(out);
    expect(heard).toHaveLength(expected.length);
    for (const [i, at] of heard.entries()) {
      expect(Math.abs(at - (expected[i] as number))).toBeLessThan(1 / FPS);
    }

    const frames = greyFrames(out);
    expect(frames).toHaveLength(285);
    expect(frames.flatMap((frame, i) => (blank(frame) ? [i] : []))).toEqual([]);
    // Nothing moves just before a click, and something does right after it.
    for (const click of [120, 165]) {
      expect(changed(frames[click - 3] as Buffer, frames[click - 1] as Buffer)).toBeLessThan(5);
      expect(changed(frames[click - 1] as Buffer, frames[click + 20] as Buffer)).toBeGreaterThan(
        20,
      );
    }
    // What the first click brought stays as it is when the second one lands.
    const first = (frame: Buffer) => frame.subarray(160 * 20, 160 * 50);
    expect(changed(first(frames[163] as Buffer), first(frames[170] as Buffer))).toBeLessThan(5);
    // No dark flash between slides: the frame stays light through both fades.
    const darkest = Math.min(
      ...frames.map((frame) => frame.reduce((sum, value) => sum + value, 0) / frame.length),
    );
    expect(darkest).toBeGreaterThan(200);
    // The chart wipes in over 600 ms after its slide fades in.
    expect(changed(frames[240] as Buffer, frames[282] as Buffer)).toBeGreaterThan(200);
  }
  const vtt = readFileSync(join(workspace.dir(), 'short.vtt'), 'utf8');
  expect(vtt).toContain('00:00:00.500 --> 00:00:02.500\nWelcome.');
  expect(vtt).toContain(
    '00:00:05.500 --> 00:00:07.400\nThen clicks land &lt;on their cue&gt; &amp;',
  );
  expect(leftovers()).toEqual([]);
});

test('plays a morph from where the object was, and an exit', async () => {
  test.setTimeout(120_000);
  const shape = (x: number) => ({
    type: 'shape',
    shape: 'rect',
    fill: 'accent',
    frame: { x, y: 280, w: 160, h: 160 },
  });
  const deck = deckFile('morph', {
    kind: 'deck',
    version: 1,
    meta: { title: 'Morph', lang: 'en' },
    slides: [
      { id: 'a', layout: 'blank', duration: 1, objects: [{ id: 'from', ...shape(80) }] },
      {
        id: 'b',
        layout: 'blank',
        duration: 3,
        transition: {
          kind: 'morph',
          durationMs: 1000,
          easing: 'standard',
          map: [{ from: 'from', to: ['to'] }],
        },
        objects: [
          {
            id: 'to',
            ...shape(1040),
            animation: [
              {
                id: 'out',
                kind: 'exit',
                preset: 'fade',
                trigger: 'click',
                delayMs: 0,
                durationMs: 500,
                easing: 'standard',
              },
            ],
          },
        ],
      },
    ],
  });
  const out = join(workspace.dir(), 'morph.mp4');
  const result = await cli(exportArgs(deck, out, '--scale', '1'));
  expect(result.code, result.errors + result.out).toBe(0);
  expect(JSON.parse(result.out).audio).toBe(false);
  expect(probe(out).audio).toBeUndefined();
  const frames = greyFrames(out, 160, 90);
  /** Horizontal middle of what is drawn across the shape's row, or -1. */
  const middle = (frame: Buffer) => {
    const row = frame.subarray(160 * 45, 160 * 46);
    const ground = row[0] as number;
    const inked = [...row].flatMap((value, x) => (Math.abs(value - ground) > 40 ? [x] : []));
    return inked.length === 0 ? -1 : ((inked[0] as number) + (inked.at(-1) as number)) / 2;
  };
  expect(middle(frames[20] as Buffer)).toBeCloseTo(20, -1);
  const moving = middle(frames[30 + 12] as Buffer);
  expect(moving).toBeGreaterThan(30);
  expect(moving).toBeLessThan(130);
  expect(middle(frames[30 + 40] as Buffer)).toBeCloseTo(140, -1);
  // The click is halfway through the slide's three seconds; the shape then fades away.
  expect(middle(frames[30 + 44] as Buffer)).toBeCloseTo(140, -1);
  expect(middle(frames[30 + 70] as Buffer)).toBe(-1);
});

test('gives the same bytes again and burns captions into the picture', async () => {
  test.setTimeout(300_000);
  const deck = deckFile('again', shortDeck());
  const [plain, repeat, burned] = ['one.mp4', 'two.mp4', 'burned.mp4'].map((name) =>
    join(workspace.dir(), name),
  ) as [string, string, string];
  for (const out of [plain, repeat]) {
    expect((await cli(exportArgs(deck, out, '--scale', '1', '--captions', 'off'))).code).toBe(0);
  }
  expect(digest(repeat)).toBe(digest(plain));
  expect(existsSync(join(workspace.dir(), 'one.vtt'))).toBe(false);
  const result = await cli(exportArgs(deck, burned, '--scale', '1', '--captions', 'burned-in'));
  expect(result.code, result.errors + result.out).toBe(0);
  const a = greyFrames(plain);
  const b = greyFrames(burned);
  // The first caption is up from frame 15 to frame 74.
  expect(changed(a[10] as Buffer, b[10] as Buffer)).toBeLessThan(5);
  expect(changed(a[40] as Buffer, b[40] as Buffer)).toBeGreaterThan(200);
  expect(changed(a[80] as Buffer, b[80] as Buffer)).toBeLessThan(5);
});

test('refuses what it cannot time, hear or encode, and writes nothing', async () => {
  test.setTimeout(120_000);
  const untimed = shortDeck() as { slides: Record<string, unknown>[] };
  delete untimed.slides[2]?.duration;
  delete (untimed.slides[1] as { narration: { cues?: unknown } }).narration.cues;
  const out = join(workspace.dir(), 'refused.mp4');
  const timing = await cli(exportArgs(deckFile('untimed', untimed), out));
  expect(timing.code).toBe(1);
  expect(
    JSON.parse(timing.out).diagnostics.map((d: { details: { rule: string } }) => d.details.rule),
  ).toEqual(['deck/video-missing-cue', 'deck/video-untimed']);

  const silent = shortDeck() as { assets: Record<string, { data: string }> };
  // A header with no sound behind it must not pass for a quiet slide.
  (silent.assets.intro as { data: string }).data =
    Buffer.from('RIFF\0\0\0\0WAVEjunk').toString('base64');
  const lost = await cli(exportArgs(deckFile('silent', silent), out));
  expect(lost.code).toBe(1);
  expect(JSON.parse(lost.out).message).toContain('asset "intro" could not be decoded');

  const deck = deckFile('no-encoder', shortDeck());
  const missing = await cli(exportArgs(deck, out, '--ffmpeg', join(workspace.dir(), 'no-ffmpeg')));
  expect(missing.code).toBe(1);
  expect(JSON.parse(missing.out).code).toBe('encoder-unavailable');
  expect(existsSync(out)).toBe(false);
  expect(leftovers()).toEqual([]);
});

test('rejects an image with a valid header but truncated pixels before replacing a video', async () => {
  const picture = (await drawnPictures())['image/png'];
  const data = half(Buffer.from(picture, 'base64')).toString('base64');
  const deck = deckFile('broken-image', {
    kind: 'deck',
    version: 1,
    meta: { title: 'Damaged picture' },
    assets: { shot: { type: 'image/png', data } },
    slides: [
      {
        layout: 'title-content',
        duration: 1,
        objects: [
          { type: 'text', slot: 'title', text: 'This would mask the missing picture' },
          { type: 'image', src: 'asset:shot', alt: 'Bars' },
        ],
      },
    ],
  });
  const out = join(workspace.dir(), 'broken-image.mp4');
  writeFileSync(out, 'previous video');
  const result = await cli(exportArgs(deck, out, '--scale', '1'));
  expect(result.code, result.errors + result.out).toBe(1);
  expect(JSON.parse(result.out).code).toBe('load-failed');
  expect(readFileSync(out, 'utf8')).toBe('previous video');
  expect(leftovers()).toEqual([]);
});

for (const phase of ['browser startup', 'encoding'] as const) {
  test(`a cancel during ${phase} stops the export and leaves no file`, async () => {
    test.setTimeout(120_000);
    const deck = deckFile('cancel', fiveMinuteDeck());
    const out = join(workspace.dir(), 'cancel.webm');
    const others = process.listeners('SIGINT');
    process.removeAllListeners('SIGINT');
    const kill = process.kill;
    const sent: unknown[] = [];
    process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
      if (pid !== process.pid) return kill.call(process, pid, signal);
      sent.push(signal);
      return true;
    }) as typeof process.kill;
    // The partial file exists before Chromium starts. Wait for a real browser
    // spawn or for ffmpeg's first frame report, independent of machine speed.
    const events = channel('child_process');
    let ready = false;
    const watch = (message: unknown) => {
      const child = (message as { process: ChildProcess }).process;
      child.once('spawn', () => {
        if (phase === 'browser startup') {
          if (child.spawnfile === chromium.executablePath()) ready = true;
        } else if (child.spawnargs.at(-1)?.endsWith('.partial')) {
          child.stdout?.on('data', (chunk) => {
            if (/^frame=\s*[1-9]/mu.test(String(chunk))) ready = true;
          });
        }
      });
    };
    events.subscribe(watch);
    try {
      const running = cli(exportArgs(deck, out));
      const partial = () =>
        readdirSync(workspace.dir()).filter((name) => name.includes('.partial'));
      await expect.poll(() => ready, { timeout: 60_000, intervals: [20] }).toBe(true);
      expect(partial().length).toBeGreaterThan(0);
      process.emit('SIGINT', 'SIGINT');
      const result = await running;
      expect(result.code).toBe(1);
      expect(JSON.parse(result.out).message).toBe('the export was interrupted by SIGINT');
      expect(sent).toEqual(['SIGINT']);
      expect(existsSync(out)).toBe(false);
      expect(partial()).toEqual([]);
      expect(leftovers()).toEqual([]);
      const running2 = spawnSync('pgrep', ['-f', workspace.dir()]);
      if (running2.error === undefined) expect(running2.stdout.toString()).toBe('');
    } finally {
      events.unsubscribe(watch);
      process.kill = kill;
      for (const listener of others) process.on('SIGINT', listener);
    }
  });
}

test('renders the five-minute sample to both containers', async () => {
  const folder = process.env.DECK_VIDEO_SAMPLE;
  test.skip(folder === undefined, 'set DECK_VIDEO_SAMPLE to a folder to render the sample');
  test.setTimeout(3_600_000);
  const format = process.env.DECK_VIDEO_FORMAT ?? 'mp4';
  const deck = join(folder as string, 'sample.json');
  writeFileSync(deck, JSON.stringify(fiveMinuteDeck()));
  const out = join(folder as string, `sample.${format}`);
  rmSync(out, { force: true });
  const result = await cli(exportArgs(deck, out));
  expect(result.code, result.errors + result.out).toBe(0);
  const receipt = JSON.parse(result.out);
  const found = probe(out);
  const heard = onsets(out);
  // Each thirty-second slide beeps 1, 11, 21 and 29 s in.
  const expected = Array.from({ length: 10 }, (_, i) =>
    [1, 11, 21, 29].map((s) => i * 30 + s),
  ).flat();
  expect(heard).toHaveLength(expected.length);
  const drift = Math.max(...heard.map((at, i) => Math.abs(at - (expected[i] as number))));
  const frames = greyFrames(out);
  const figures = {
    format,
    receiptFrames: receipt.frames,
    decodedFrames: Number(found.video.nb_read_frames),
    captured: receipt.captured,
    duration: found.duration,
    size: `${found.video.width}x${found.video.height}`,
    codecs: [found.video.codec_name, found.audio?.codec_name],
    worstDriftMs: Math.round(drift * 100_000) / 100,
    blankFrames: frames.filter(blank).length,
    bytes: receipt.bytes,
    milliseconds: receipt.ms,
    ffmpeg: receipt.encoder.version,
  };
  writeFileSync(join(folder as string, `sample-${format}.json`), JSON.stringify(figures, null, 2));
  console.log(JSON.stringify(figures));
  expect(figures.decodedFrames).toBe(9000);
  expect(Math.abs(found.duration - 300)).toBeLessThanOrEqual(1 / FPS);
  expect(drift).toBeLessThan(1 / FPS);
  expect(figures.blankFrames).toBe(0);
});
