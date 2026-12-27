import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import type { DeckDocument } from '../../src/deck/types.js';
import {
  AUDIO_RATE,
  parseRehearsal,
  type Schedule,
  type ScheduleResult,
  videoSchedule,
  webVtt,
} from '../../src/deck/video/schedule.js';
import {
  Children,
  decodeAudio,
  encodeArgs,
  findFfmpeg,
  mixWav,
  requireEncoders,
} from '../../src/export/video-media.js';
import { shortDeck } from './deck-video-fixtures.js';

const dir = mkdtempSync(join(tmpdir(), 'ak-render-video-unit-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const lengths = new Map([
  ['intro', 3 * AUDIO_RATE],
  ['points', 5 * AUDIO_RATE],
]);
// biome-ignore lint/suspicious/noExplicitAny: each case breaks one nested field of a slide.
type Editable = any;
type Loose = DeckDocument & { slides: Editable[] };
const deck = () => shortDeck() as unknown as Loose;
const planned = (result: ScheduleResult): Schedule => {
  if (!('schedule' in result)) throw new Error(result.diagnostics[0]?.message);
  return result.schedule;
};
const rules = (result: ScheduleResult) =>
  'diagnostics' in result ? result.diagnostics.map((d) => d.details?.rule) : [];
const edit = (change: (slides: Editable[]) => void): Loose => {
  const next = deck();
  change(next.slides);
  return next;
};
const record = (slides: object[]) =>
  JSON.stringify({ kind: 'ak-deck-rehearsal', version: 1, slides });

describe('the playback schedule', () => {
  it('takes each slide from its narration or stated time, on frame boundaries', () => {
    const schedule = planned(videoSchedule(deck(), lengths));
    expect(schedule.slides.map((s) => [s.start, s.frames, s.timedBy])).toEqual([
      [0, 90, 'narration'],
      [90, 135, 'narration'],
      [225, 60, 'duration'],
    ]);
    expect(schedule.slides[1]?.clicks).toEqual([120, 165]);
    expect(schedule.slides[1]?.narration).toEqual({
      asset: 'points',
      from: AUDIO_RATE / 2,
      samples: 4.5 * AUDIO_RATE,
    });
    expect(schedule.frames).toBe(285);
  });

  it('does not let rounding add up over many slides', () => {
    const many = deck();
    many.slides = Array.from({ length: 100 }, (_, i) => ({
      id: `s${i}`,
      layout: 'blank',
      duration: 1.01,
    }));
    const schedule = planned(videoSchedule(many, new Map()));
    // Each slide is rounded up to whole frames, and starts where the last ended.
    expect(schedule.frames).toBe(100 * 31);
    expect(schedule.slides.at(-1)?.start).toBe(99 * 31);
  });

  it('keeps all of a narration that runs past the planned time, and says so', () => {
    const schedule = planned(
      videoSchedule(
        edit((slides) => {
          slides[0].duration = 1;
        }),
        lengths,
      ),
    );
    expect(schedule.slides[0]?.frames).toBe(90);
    expect(schedule.notes.join()).toContain('narration runs past');
  });

  it('prefers the rehearsed time to the stated one and spreads uncued clicks', () => {
    const silent = edit((slides) => {
      delete slides[1].narration;
    });
    const rehearsal = parseRehearsal(
      record([
        { id: 'points', seconds: 6 },
        { id: 'numbers', seconds: 4 },
        { id: 'gone', seconds: 3 },
      ]),
    );
    if ('refused' in rehearsal) throw new Error(rehearsal.refused);
    const schedule = planned(videoSchedule(silent, lengths, rehearsal));
    expect(schedule.slides.map((s) => s.frames)).toEqual([90, 180, 120]);
    expect(schedule.slides[1]?.clicks).toEqual([150, 210]);
    expect(schedule.slides[2]?.timedBy).toBe('rehearsal');
    expect(schedule.notes.join()).toContain('1 rehearsed slide(s) are not in this video');
    expect(schedule.notes.join()).toContain('spread evenly');
  });

  it.each([
    ['an untimed slide', (s: Editable[]) => delete s[2].duration, 'deck/video-untimed'],
    [
      'a narrated click without a cue',
      (s: Editable[]) => s[1].narration.cues.pop(),
      'deck/video-missing-cue',
    ],
    [
      'a cue for no click',
      (s: Editable[]) => (s[1].narration.cues[0].cueId = 'step:9'),
      'deck/video-unknown-cue',
    ],
    [
      'clicks out of order',
      (s: Editable[]) => (s[1].narration.cues[0].atMs = 3000),
      'deck/video-cue-order',
    ],
    [
      'a click after the slide',
      (s: Editable[]) => (s[1].narration.cues[1].atMs = 4500),
      'deck/video-cue-order',
    ],
    [
      'motion cut off',
      (s: Editable[]) => (s[1].narration.cues[1].atMs = 4200),
      'deck/video-motion-cut',
    ],
    [
      'a late caption',
      (s: Editable[]) => (s[0].narration.captions[0].endMs = 3500),
      'deck/video-caption-late',
    ],
    [
      'a trim past the recording',
      (s: Editable[]) => (s[0].narration.trimEndMs = 9000),
      'deck/video-trim',
    ],
  ])('refuses %s', (_name, change, rule) => {
    const result = videoSchedule(edit(change), lengths);
    expect(rules(result)).toContain(rule);
    if ('diagnostics' in result) expect(result.diagnostics[0]?.path).toMatch(/^slides\[\d\]/u);
  });

  it.each([
    [1, 2500],
    [1000, 1001],
    [1000, 4499],
  ])('requires a frame for each build with cues at %i and %i ms', (first, last) => {
    const input = edit((slides) => {
      slides[1].narration.cues[0].atMs = first;
      slides[1].narration.cues[1].atMs = last;
    });
    expect(rules(videoSchedule(input, lengths))).toContain('deck/video-cue-frame');
  });

  it('refuses a plain reveal rounded past the last frame', () => {
    const input = edit((slides) => {
      slides[0].objects[0].step = 1;
      slides[0].narration.trimEndMs = 1000;
      slides[0].narration.cues = [{ cueId: 'step:1', atMs: 999 }];
      delete slides[0].narration.captions;
    });
    expect(rules(videoSchedule(input, lengths))).toContain('deck/video-cue-frame');
  });

  it('lets the transition and entry animation finish before the first click', () => {
    const input = edit((slides) => {
      slides[1].objects[0].animation = [
        { ...slides[1].objects[2].animation[0], id: 'on-entry', trigger: 'after' },
      ];
    });
    expect(rules(videoSchedule(input, lengths))).toContain('deck/video-motion-cut');
  });

  it('gives an intermediate animation enough whole frames before the next click', () => {
    const input = edit((slides) => {
      slides[1].objects[1].animation = [
        { ...slides[1].objects[2].animation[0], id: 'first', durationMs: 601 },
      ];
      slides[1].narration.cues[1].atMs = 1601;
    });
    // 601 ms fits the authored gap but not the 18 captured frames.
    expect(rules(videoSchedule(input, lengths))).toContain('deck/video-motion-cut');
  });

  it('requires a visible frame for burned captions but preserves sub-frame VTT timing', () => {
    const input = edit((slides) => {
      slides[0].narration.captions[0].endMs = 501;
    });
    expect(rules(videoSchedule(input, lengths, undefined, 'burned-in'))).toContain(
      'deck/video-caption-frame',
    );
    expect(webVtt(planned(videoSchedule(input, lengths)))).toContain(
      '00:00:00.500 --> 00:00:00.501',
    );
  });

  it('refuses a rehearsal of another deck and a file that is not one', () => {
    const other = parseRehearsal(record([{ id: 'elsewhere', seconds: 2 }]));
    if ('refused' in other) throw new Error(other.refused);
    expect(rules(videoSchedule(deck(), lengths, other))).toContain('deck/video-rehearsal');
    for (const text of ['{', '{}', record([{ id: 'a' }]), record([{ id: 'a', seconds: 1e9 }])]) {
      expect(parseRehearsal(text)).toHaveProperty('refused');
    }
  });

  it('writes captions that cannot open a tag or end a cue early', () => {
    const tricky = edit((slides) => {
      slides[0].narration.captions[0].text = 'a --> b\n\n<i>c</i> & d';
    });
    const vtt = webVtt(planned(videoSchedule(tricky, lengths)));
    expect(vtt.startsWith('WEBVTT\n\n00:00:00.500 --> 00:00:02.500\n')).toBe(true);
    expect(vtt).toContain('a --&gt; b\n&lt;i&gt;c&lt;/i&gt; &amp; d\n\n00:00:04.000');
  });
});

describe('the soundtrack mix', () => {
  it('places each part on its sample and clips instead of wrapping', () => {
    const pcm = join(dir, 'part.pcm');
    const source = Buffer.alloc(8 * 4);
    for (let i = 0; i < 16; i += 1) source.writeInt16LE(20_000, i * 2);
    writeFileSync(pcm, source);
    const out = join(dir, 'mix.wav');
    mixWav(out, 10, [
      { pcm, from: 0, samples: 3, at: 2, gain: 1 },
      { pcm, from: 0, samples: 8, at: 4, gain: 1 },
      { pcm, from: 0, samples: 8, at: 4, gain: 1 },
    ]);
    const data = readFileSync(out).subarray(44);
    expect(Array.from({ length: 10 }, (_, i) => data.readInt16LE(i * 4))).toEqual([
      0, 0, 20_000, 20_000, 32_767, 32_767, 32_767, 32_767, 32_767, 32_767,
    ]);
  });
});

describe('the local ffmpeg', () => {
  it('is named as missing, with what to install', async () => {
    await expect(findFfmpeg(new Children(), join(dir, 'absent'))).rejects.toMatchObject({
      code: 'encoder-unavailable',
      message: expect.stringContaining('--ffmpeg <path>'),
    });
  });

  it.skipIf(process.platform === 'win32')('is refused without the encoder needed', async () => {
    const fake = join(dir, 'fake-ffmpeg');
    writeFileSync(fake, '#!/bin/sh\necho "ffmpeg version 0"\necho " V..... libvpx-vp9  VP9"\n');
    chmodSync(fake, 0o755);
    const found = await findFfmpeg(new Children(), fake);
    expect(() => requireEncoders(found, 'mp4', false)).toThrow(/libx264.*try --format webm/u);
    expect(() => requireEncoders(found, 'webm', false)).not.toThrow();
    expect(() => requireEncoders(found, 'webm', true)).toThrow(/libopus/u);
  });

  const installed = spawnSync('ffmpeg', ['-version']).status === 0;
  it.skipIf(!installed).each([
    ['audio/mpeg', 'mp3', 'libmp3lame'],
    ['audio/mp4', 'm4a', 'aac'],
    ['audio/ogg', 'ogg', 'libopus'],
    ['audio/webm', 'webm', 'libopus'],
    ['audio/aac', 'aac', 'aac'],
    ['audio/flac', 'flac', 'flac'],
  ])('decodes an embedded %s file', async (type, extension, encoder) => {
    const source = join(dir, `tone.${extension}`);
    const made = spawnSync('ffmpeg', [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=1'],
      ...['-c:a', encoder, source],
    ]);
    // A build without the encoder cannot make the sample; decoding needs none.
    if (made.status !== 0) return;
    const children = new Children();
    const samples = await decodeAudio(
      children,
      await findFfmpeg(children),
      {
        bytes: readFileSync(source),
        type,
        source: join(dir, `in-${extension}`),
        pcm: join(dir, `${extension}.pcm`),
        name: extension,
      },
      10 * AUDIO_RATE,
    );
    // Lossy codecs pad by a few thousand samples at most.
    expect(Math.abs(samples - AUDIO_RATE)).toBeLessThan(3_000);
  });

  it('starts nothing after a cancel and reads only local files', () => {
    const children = new Children();
    children.stop();
    expect(() => children.start('ffmpeg', [], 'ignore')).toThrow('interrupted');
    const args = encodeArgs('mp4', 30, 'mix.wav', 'out.mp4');
    expect(args.filter((a) => a === '-protocol_whitelist')).toHaveLength(2);
    expect(args.join(' ')).not.toMatch(/https?:|tcp/u);
  });
});

describe('export --format mp4 and webm', () => {
  const cli = async (args: string[]) => {
    let out = '';
    const code = await run(args, {
      stdout: (t) => {
        out += t;
      },
      stderr: (t) => {
        out += t;
      },
    });
    return { code, out };
  };

  it('refuses a page, and video options on another format', async () => {
    const page = join(dir, 'page.yaml');
    writeFileSync(page, 'version: 1\nmeta: {title: T}\nblocks: [{type: text, text: hi}]\n');
    const video = await cli(['export', page, '--format', 'mp4', '--out', join(dir, 'p.mp4')]);
    expect(video).toMatchObject({ code: 2 });
    expect(video.out).toContain('exports a deck');
    const file = join(dir, 'deck.json');
    writeFileSync(file, JSON.stringify(shortDeck()));
    for (const format of ['pdf', 'pptx']) {
      const other = await cli([
        ...['export', file, '--format', format, '--out', join(dir, 'x')],
        ...['--captions', 'off'],
      ]);
      expect(other.code).toBe(2);
      expect(other.out).toContain('--captions');
    }
  });

  it('keeps the rehearsal file intact when the sidecar would replace it', async () => {
    const file = join(dir, 'captions.json');
    writeFileSync(file, JSON.stringify(shortDeck()));
    const recordText = record([{ id: 'open', seconds: 3 }]);
    const timing = join(dir, 'timing.vtt');
    writeFileSync(timing, recordText);
    linkSync(timing, join(dir, 'alias.vtt'));
    const stems = ['timing', 'alias'];
    if (process.platform !== 'win32') {
      symlinkSync(timing, join(dir, 'link.vtt'));
      stems.push('link');
    }
    for (const stem of stems) {
      const out = join(dir, `${stem}.mp4`);
      const result = await cli([
        'export',
        file,
        '--format',
        'mp4',
        '--out',
        out,
        '--rehearsal',
        timing,
        '--json',
      ]);
      expect(result.code).toBe(2);
      expect(JSON.parse(result.out).message).toContain('input file');
      expect(readFileSync(timing, 'utf8')).toBe(recordText);
      expect(existsSync(out)).toBe(false);
    }
  });

  it('refuses a bad option before anything is launched', async () => {
    const file = join(dir, 'deck.json');
    writeFileSync(file, JSON.stringify(shortDeck()));
    const out = join(dir, 'x.webm');
    for (const [flag, value] of [
      ['--captions', 'loud'],
      ['--timeout', '0'],
      ['--scale', '9'],
      ['--rehearsal', join(dir, 'absent.json')],
      ['--width', '800'],
    ]) {
      const result = await cli([
        ...['export', file, '--format', 'webm', '--out', out],
        ...[flag as string, value as string],
      ]);
      expect(result.code, `${flag} ${result.out}`).toBe(2);
    }
  });
});
