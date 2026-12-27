/**
 * The local ffmpeg a deck video is made with: finding it, decoding the deck's
 * own audio files, mixing them on exact sample positions and encoding frames.
 * ffmpeg is the user's install; nothing is bundled or downloaded. Every input
 * is a file written here or a pipe, read with a named demuxer and no other
 * protocol, so a file in a deck cannot make ffmpeg reach the network or read
 * another file.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, openSync, readSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { AUDIO_RATE } from '../deck/video/schedule.js';
import { ExportError } from './export-errors.js';

export const VIDEO_FORMATS = ['mp4', 'webm'] as const;
export type VideoFormat = (typeof VIDEO_FORMATS)[number];

export const CODECS: Readonly<Record<VideoFormat, { video: string; audio: string }>> = {
  mp4: { video: 'libx264', audio: 'aac' },
  webm: { video: 'libvpx-vp9', audio: 'libopus' },
};

/** Stereo 16-bit samples. */
const BYTES_PER_SAMPLE = 4;
const BLOCK_SAMPLES = 64 * 1024;
const LOCAL_ONLY = ['-protocol_whitelist', 'file,pipe,fd'];

const DEMUXERS: Readonly<Record<string, string>> = {
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/webm': 'matroska',
  'audio/mp4': 'mov',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
};

/** Running ffmpeg processes of one export, so that a cancel ends them. */
export class Children {
  private readonly running = new Set<ChildProcess>();
  private stopped = false;

  start(binary: string, args: readonly string[], input: 'pipe' | 'ignore') {
    if (this.stopped) throw new ExportError('capture-failed', 'the export was interrupted');
    const child = spawn(binary, args, { stdio: [input, 'pipe', 'pipe'], windowsHide: true });
    this.running.add(child);
    let out = '';
    let errors = '';
    child.stdout?.on('data', (chunk) => {
      out = (out + String(chunk)).slice(-65_536);
    });
    child.stderr?.on('data', (chunk) => {
      errors = (errors + String(chunk)).slice(-4_096);
    });
    const done = new Promise<{ code: number; out: string; errors: string }>((resolve) => {
      const end = (code: number) => {
        this.running.delete(child);
        resolve({ code, out, errors });
      };
      child.once('error', (error) => {
        errors += error.message;
        end(-1);
      });
      child.once('close', (code) => end(code ?? -1));
    });
    return { child, done };
  }

  /** Kills what still runs; nothing more is started afterwards. */
  stop(): void {
    this.stopped = true;
    for (const child of this.running) child.kill('SIGKILL');
  }
}

const lastLine = (text: string): string => text.trim().split('\n').at(-1) || 'no message';

export interface Ffmpeg {
  path: string;
  version: string;
  encoders: ReadonlySet<string>;
}

export const FFMPEG_HELP =
  'install ffmpeg (for example `apt-get install ffmpeg`, `brew install ffmpeg` or `winget install ffmpeg`), or name one with --ffmpeg <path>';

export async function findFfmpeg(children: Children, explicit?: string): Promise<Ffmpeg> {
  const path = explicit ?? 'ffmpeg';
  const listed = await children.start(path, ['-hide_banner', '-encoders'], 'ignore').done;
  const version = await children.start(path, ['-version'], 'ignore').done;
  if (listed.code !== 0 || version.code !== 0) {
    throw new ExportError(
      'encoder-unavailable',
      `${explicit === undefined ? 'no ffmpeg was found' : `${path} is not a working ffmpeg`}; video export encodes with a local ffmpeg: ${FFMPEG_HELP}`,
    );
  }
  return {
    path,
    version: /^ffmpeg version (\S+)/u.exec(version.out)?.[1] ?? 'unknown',
    encoders: new Set([...listed.out.matchAll(/^ [VAS][.\w]{5} (\S+)/gmu)].map((m) => m[1] ?? '')),
  };
}

export function requireEncoders(ffmpeg: Ffmpeg, format: VideoFormat, audio: boolean): void {
  const wanted = [CODECS[format].video, ...(audio ? [CODECS[format].audio] : [])];
  const missing = wanted.filter((name) => !ffmpeg.encoders.has(name));
  if (missing.length === 0) return;
  const other = format === 'mp4' ? 'webm' : 'mp4';
  throw new ExportError(
    'encoder-unavailable',
    `${ffmpeg.path} has no ${missing.join(' or ')} encoder, which --format ${format} needs; install an ffmpeg build that has it, name one with --ffmpeg <path>, or try --format ${other}`,
  );
}

/** Decodes one embedded audio file to raw stereo PCM and returns its samples. */
export async function decodeAudio(
  children: Children,
  ffmpeg: Ffmpeg,
  file: { bytes: Uint8Array; type: string; source: string; pcm: string; name: string },
  maxSamples: number,
): Promise<number> {
  writeFileSync(file.source, file.bytes);
  const demuxer = DEMUXERS[file.type];
  if (demuxer === undefined) {
    throw new ExportError(
      'load-failed',
      `asset "${file.name}" is ${file.type}, which is not audio`,
    );
  }
  const run = await children.start(
    ffmpeg.path,
    [
      ...['-nostdin', '-v', 'error', '-xerror', ...LOCAL_ONLY, '-f', demuxer, '-i', file.source],
      ...['-map', '0:a:0', '-ac', '2', '-ar', String(AUDIO_RATE)],
      // One second past the limit, so that a longer file is seen and refused.
      ...['-t', String(Math.ceil(maxSamples / AUDIO_RATE) + 1)],
      ...['-f', 's16le', '-y', file.pcm],
    ],
    'ignore',
  ).done;
  const samples =
    run.code === 0
      ? Math.floor((statSync(file.pcm, { throwIfNoEntry: false })?.size ?? 0) / BYTES_PER_SAMPLE)
      : 0;
  if (samples === 0) {
    throw new ExportError(
      'load-failed',
      `the audio of asset "${file.name}" could not be decoded (${run.errors.trim() === '' ? 'it holds no sound' : lastLine(run.errors)}); a video without it is not exported as success`,
    );
  }
  if (samples > maxSamples) {
    throw new ExportError('load-failed', `asset "${file.name}" is longer than a video may be`);
  }
  return samples;
}

export interface MixPart {
  pcm: string;
  /** First sample read from the file, how many, and where they go in the mix. */
  from: number;
  samples: number;
  at: number;
  gain: number;
}

/** Writes the whole soundtrack as a WAV file, a block at a time. */
export function mixWav(out: string, samples: number, parts: readonly MixPart[]): void {
  const header = Buffer.alloc(44);
  const size = samples * BYTES_PER_SAMPLE;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + size, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(AUDIO_RATE, 24);
  header.writeUInt32LE(AUDIO_RATE * BYTES_PER_SAMPLE, 28);
  header.writeUInt16LE(BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(size, 40);
  const target = openSync(out, 'w');
  const open: (MixPart & { fd: number })[] = [];
  try {
    for (const part of parts) open.push({ ...part, fd: openSync(part.pcm, 'r') });
    writeSync(target, header);
    const block = Buffer.alloc(BLOCK_SAMPLES * BYTES_PER_SAMPLE);
    const read = Buffer.alloc(BLOCK_SAMPLES * BYTES_PER_SAMPLE);
    const sum = new Float64Array(BLOCK_SAMPLES * 2);
    for (let first = 0; first < samples; first += BLOCK_SAMPLES) {
      const count = Math.min(BLOCK_SAMPLES, samples - first);
      sum.fill(0);
      for (const part of open) {
        const begin = Math.max(first, part.at);
        const end = Math.min(first + count, part.at + part.samples);
        if (end <= begin) continue;
        const got = readSync(
          part.fd,
          read,
          0,
          (end - begin) * BYTES_PER_SAMPLE,
          (part.from + begin - part.at) * BYTES_PER_SAMPLE,
        );
        const offset = (begin - first) * 2;
        for (let i = 0; i < got / 2; i += 1) {
          sum[offset + i] = (sum[offset + i] as number) + read.readInt16LE(i * 2) * part.gain;
        }
      }
      for (let i = 0; i < count * 2; i += 1) {
        const value = Math.round(sum[i] as number);
        block.writeInt16LE(Math.max(-32_768, Math.min(32_767, value)), i * 2);
      }
      writeSync(target, block, 0, count * BYTES_PER_SAMPLE);
    }
  } finally {
    for (const part of open) closeSync(part.fd);
    closeSync(target);
  }
}

/**
 * Settings that give the same bytes from the same frames on one ffmpeg build:
 * no dates or random ids, and a fixed number of threads.
 */
export function encodeArgs(
  format: VideoFormat,
  fps: number,
  audio: string | undefined,
  out: string,
): string[] {
  const video =
    format === 'mp4'
      ? ['-c:v', CODECS.mp4.video, '-preset', 'medium', '-crf', '18', '-threads', '4']
      : [
          ...['-c:v', CODECS.webm.video, '-b:v', '0', '-crf', '28', '-deadline', 'good'],
          ...['-cpu-used', '4', '-row-mt', '0', '-tile-columns', '2', '-threads', '4'],
        ];
  return [
    ...['-v', 'error', '-nostats', '-progress', 'pipe:1'],
    ...LOCAL_ONLY,
    ...['-f', 'image2pipe', '-c:v', 'png', '-framerate', String(fps), '-i', 'pipe:0'],
    ...(audio === undefined ? [] : [...LOCAL_ONLY, '-f', 'wav', '-i', audio]),
    ...['-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p'],
    ...['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'],
    ...video,
    ...['-g', String(fps * 10), '-r', String(fps)],
    ...(audio === undefined
      ? ['-an']
      : ['-c:a', CODECS[format].audio, '-b:a', format === 'mp4' ? '192k' : '128k']),
    ...['-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact'],
    ...(audio === undefined ? [] : ['-flags:a', '+bitexact']),
    ...(format === 'mp4' ? ['-movflags', '+faststart'] : []),
    ...['-f', format, '-y', out],
  ];
}

export interface Encoder {
  /** Writes one PNG frame `times` over, waiting while the encoder is behind. */
  frame: (png: Buffer, times: number) => Promise<void>;
  /** Ends the input and returns the number of frames the file holds. */
  finish: () => Promise<number>;
}

export function startEncoder(children: Children, ffmpeg: Ffmpeg, args: string[]): Encoder {
  const { child, done } = children.start(ffmpeg.path, args, 'pipe');
  let ended = false;
  void done.then(() => {
    ended = true;
  });
  // A dead encoder is reported by its exit, not by the broken pipe.
  child.stdin?.on('error', () => {});
  const failed = async (): Promise<never> => {
    const run = await done;
    throw new ExportError('capture-failed', `ffmpeg stopped: ${lastLine(run.errors)}`);
  };
  return {
    async frame(png, times) {
      const stdin = child.stdin;
      for (let i = 0; i < times; i += 1) {
        if (ended || stdin === null) return failed();
        if (stdin.write(png)) continue;
        let drained: () => void = () => {};
        await Promise.race([
          new Promise<void>((resolve) => {
            drained = resolve;
            stdin.once('drain', drained);
          }),
          done,
        ]);
        stdin.off('drain', drained);
      }
    },
    async finish() {
      child.stdin?.end();
      const run = await done;
      if (run.code !== 0) await failed();
      return Number([...run.out.matchAll(/^frame=\s*(\d+)$/gmu)].at(-1)?.[1] ?? 0);
    },
  };
}
