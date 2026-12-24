/**
 * The container header probes for WebM, Ogg and MP3 (#334), over tiny
 * synthetic files built at test time: what each reads, the claims each
 * refuses to trust, and the step budget that bounds the walk.
 */

import { describe, expect, it } from 'vitest';
import { probeMp3, probeOgg, probeWebm } from '../../apps/cloud/src/live-media-av-probe.js';
import {
  HOSTED_MEDIA_EXTENSIONS,
  HOSTED_MEDIA_LIMITS,
  probeHostedMedia,
} from '../../apps/cloud/src/live-media-probe.js';
import { LIVE_ASSET_TYPES } from '../../src/live/live-media.js';
import {
  id3,
  mp3,
  mp3Frame,
  mp3Ms,
  NO_GRANULE,
  ogg,
  oggPage,
  opusHead,
  theoraId,
  vorbisId,
  webm,
} from './support/av-fixtures.js';

describe('WebM header probe', () => {
  it('reads Info/Duration and the video track size', () => {
    const file = webm({
      durationUnits: 1500,
      video: [320, 240],
      clusters: [{ at: 0, blocks: [0, 40] }],
    });
    expect(probeWebm(file)).toEqual({
      ok: true,
      facts: { durationMs: 1500, width: 320, height: 240 },
    });
    expect(LIVE_ASSET_TYPES.webm?.sniff(file)).toBe(true);
  });

  it('measures a MediaRecorder file without Duration from its clusters and blocks', () => {
    const file = webm({
      live: true,
      clusters: [
        { at: 0, blocks: [0, 500] },
        { at: 2000, blocks: [0, 250, 500] },
      ],
    });
    expect(probeWebm(file)).toEqual({ ok: true, facts: { durationMs: 2500 } });
  });

  it('never lets Duration understate the clusters, and honours the timestamp scale', () => {
    const lying = webm({ durationUnits: 100, clusters: [{ at: 9000, blocks: [0] }] });
    expect(probeWebm(lying)).toMatchObject({ ok: true, facts: { durationMs: 9000 } });
    // 10 ms units: 300 units play 3 s.
    expect(probeWebm(webm({ durationUnits: 300, scale: 10_000_000 }))).toMatchObject({
      ok: true,
      facts: { durationMs: 3000 },
    });
  });

  it('refuses a file it cannot measure or trust', () => {
    // No Duration and no blocks.
    expect(probeWebm(webm({}))).toEqual({ ok: false, failure: 'unreadable' });
    // Another EBML document type.
    expect(probeWebm(webm({ docType: 'mkvfake', durationUnits: 10 }))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
    // Cut in the middle of an element.
    const whole = webm({ durationUnits: 1500, clusters: [{ at: 0, blocks: [0] }] });
    expect(probeWebm(whole.subarray(0, whole.length - 3))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
    // Just the magic.
    expect(probeWebm(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
  });

  it('stops at its step budget', () => {
    const many = webm({
      clusters: Array.from({ length: 50 }, (_, index) => ({ at: index * 100, blocks: [0, 10] })),
    });
    expect(probeWebm(many, 20)).toEqual({ ok: false, failure: 'steps' });
    expect(probeWebm(many)).toMatchObject({ ok: true, facts: { durationMs: 4910 } });
  });
});

describe('Ogg header probe', () => {
  it('reads Vorbis from the last granule over the sample rate', () => {
    expect(probeOgg(ogg(vorbisId(48_000), 96_000n))).toEqual({
      ok: true,
      facts: { durationMs: 2000 },
    });
  });

  it('reads Opus at 48 kHz less its pre-skip', () => {
    expect(probeOgg(ogg(opusHead(312), BigInt(48_000 * 3 + 312)))).toEqual({
      ok: true,
      facts: { durationMs: 3000 },
    });
  });

  it('reads Theora frames and picture size, and the longest of several streams', () => {
    // 90 frames at 30 fps, keyframe shift 6.
    const video = ogg(theoraId(160, 120, 30, 6), 90n << 6n);
    expect(probeOgg(video)).toEqual({
      ok: true,
      facts: { durationMs: 3000, width: 160, height: 120 },
    });
    const muxed = new Uint8Array([
      ...oggPage(1, 0n, theoraId(160, 120, 30, 6), 0x02),
      ...oggPage(2, 0n, vorbisId(44_100), 0x02),
      ...oggPage(1, 30n << 6n, [1, 2, 3]),
      ...oggPage(2, 44_100n * 5n, [4, 5, 6], 0x04),
      ...oggPage(1, NO_GRANULE, [7]),
    ]);
    expect(probeOgg(muxed)).toEqual({
      ok: true,
      facts: { durationMs: 5000, width: 160, height: 120 },
    });
  });

  it('refuses unknown codecs, broken pages and pages of unknown streams', () => {
    expect(probeOgg(ogg([0x7f, ...new TextEncoder().encode('FLAC'), 1, 0], 1000n))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
    const whole = ogg(vorbisId(48_000), 96_000n);
    expect(probeOgg(whole.subarray(0, whole.length - 5))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
    const stray = new Uint8Array([...whole, ...oggPage(99, 10n, [1])]);
    expect(probeOgg(stray)).toEqual({ ok: false, failure: 'unreadable' });
    expect(probeOgg(new Uint8Array([...whole, 0, 0, 0]))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
    expect(probeOgg(new Uint8Array([...new TextEncoder().encode('OggS'), 0]))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
  });

  it('stops at its step budget', () => {
    expect(probeOgg(ogg(vorbisId(48_000), 96_000n), 2)).toEqual({ ok: false, failure: 'steps' });
  });
});

describe('MP3 header probe', () => {
  it('counts every frame after an ID3v2 tag, and stops at a trailing ID3v1 tag', () => {
    expect(probeMp3(mp3(100))).toEqual({ ok: true, facts: { durationMs: mp3Ms(100) } });
    expect(probeMp3(mp3(100, { tag: true }))).toEqual({
      ok: true,
      facts: { durationMs: mp3Ms(100) },
    });
  });

  it('keeps the larger of the frames it walked and a Xing frame count, and skips the Xing frame itself', () => {
    expect(probeMp3(mp3(50, { xing: 1000 }))).toEqual({
      ok: true,
      facts: { durationMs: mp3Ms(1000) },
    });
    // A Xing header that understates is overruled by the frames.
    expect(probeMp3(mp3(50, { xing: 3 }))).toEqual({ ok: true, facts: { durationMs: mp3Ms(50) } });
  });

  it('resyncs over a little junk once several frames are established, but refuses a file that is not MPEG audio', () => {
    const frames = (count: number) => Array.from({ length: count }, () => mp3Frame()).flat();
    const junk = new Uint8Array([...id3(), ...frames(3), 1, 2, 3, ...frames(2)]);
    expect(probeMp3(junk)).toEqual({ ok: true, facts: { durationMs: mp3Ms(5) } });
    // One or two plausible headers followed by other bytes are not audio (a polyglot).
    const polyglot = new Uint8Array([0xff, 0xfb, 0x90, 0x00, ...new Array(996).fill(0x3c)]);
    expect(probeMp3(polyglot)).toEqual({ ok: false, failure: 'unreadable' });
    expect(probeHostedMedia('mp3', polyglot)).toMatchObject({ ok: false });
    expect(probeMp3(new Uint8Array([...id3(), ...frames(2), 1, 2, 3, ...frames(3)]))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
    // A short file with no stray bytes is still audio.
    expect(probeMp3(new Uint8Array([...id3(), ...frames(2)]))).toEqual({
      ok: true,
      facts: { durationMs: mp3Ms(2) },
    });
    expect(probeMp3(new Uint8Array([...id3(), ...new Array(500).fill(0x20)]))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
    expect(probeMp3(new Uint8Array([...new TextEncoder().encode('ID3'), 0]))).toEqual({
      ok: false,
      failure: 'unreadable',
    });
  });

  it('refuses an ID3v2 tag whose synchsafe size has a high bit set', () => {
    for (let index = 6; index < 10; index += 1) {
      const tag = id3();
      tag[index] = (tag[index] ?? 0) | 0x80;
      expect(
        probeMp3(new Uint8Array([...tag, ...mp3Frame(), ...mp3Frame(), ...mp3Frame()])),
      ).toEqual({
        ok: false,
        failure: 'unreadable',
      });
    }
  });

  it('stops at its step budget', () => {
    expect(probeMp3(mp3(100), 10)).toEqual({ ok: false, failure: 'steps' });
  });
});

describe('hosted upload probe for the new containers', () => {
  it('takes WebM, Ogg and MP3 on the hosted list, each on the local type list too', () => {
    for (const extension of ['webm', 'ogv', 'ogg', 'oga', 'opus', 'mp3']) {
      expect(HOSTED_MEDIA_EXTENSIONS.has(extension)).toBe(true);
      expect(LIVE_ASSET_TYPES[extension]).toBeDefined();
    }
    expect(probeHostedMedia('webm', webm({ durationUnits: 1500, video: [320, 240] }))).toEqual({
      ok: true,
      probe: { durationMs: 1500, width: 320, height: 240 },
    });
    expect(probeHostedMedia('opus', ogg(opusHead(0), 48_000n))).toEqual({
      ok: true,
      probe: { durationMs: 1000 },
    });
    expect(probeHostedMedia('mp3', mp3(10))).toEqual({
      ok: true,
      probe: { durationMs: mp3Ms(10) },
    });
  });

  it('holds them to the duration and picture budgets, and names the budget', () => {
    const long = HOSTED_MEDIA_LIMITS.durationMs + 1000;
    expect(probeHostedMedia('webm', webm({ durationUnits: long }))).toMatchObject({
      ok: false,
      status: 413,
      over: 'duration',
    });
    expect(
      probeHostedMedia('webm', webm({ durationUnits: 1000, video: [9000, 100] })),
    ).toMatchObject({
      ok: false,
      status: 413,
      over: 'pixels',
    });
    expect(probeHostedMedia('ogg', ogg(vorbisId(1000), BigInt(long)))).toMatchObject({
      ok: false,
      status: 413,
    });
    expect(probeHostedMedia('mp3', mp3(100), { steps: 10 })).toMatchObject({
      ok: false,
      status: 413,
      over: 'steps',
    });
    expect(probeHostedMedia('webm', webm({}))).toMatchObject({ ok: false, status: 415 });
  });
});
