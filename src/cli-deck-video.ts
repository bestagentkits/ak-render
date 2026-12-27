/** `ak-render export <deck> --format mp4|webm`: what is read, refused and reported. */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CliIo } from './cli.js';
import { inputOverwrite } from './cli-output-guard.js';
import { validateDeck } from './deck/validate.js';
import { parseRehearsal, type Rehearsal } from './deck/video/schedule.js';
import type { Diagnostic } from './diagnostics.js';
import { ExportError } from './export/export-errors.js';
import {
  CAPTION_CHOICES,
  type CaptionChoice,
  exportVideo,
  MAX_VIDEO_TIMEOUT_MS,
  ScheduleError,
} from './export/video-export.js';
import { captionPath, videoSidecar } from './export/video-files.js';
import {
  Children,
  CODECS,
  FFMPEG_HELP,
  findFfmpeg,
  VIDEO_FORMATS,
  type VideoFormat,
} from './export/video-media.js';

export const VIDEO_USAGE = `ak-render export <deck|-> --format <mp4|webm> --out <file> [--rehearsal <file.json>] [--captions <off|sidecar|burned-in>] [--scale <1|1.5|2>] [--scheme <light|dark>] [--theme <preset>] [--ffmpeg <path>] [--chromium <path>] [--timeout <ms>] [--json]
      A narrated video of a deck, encoded by a local ffmpeg (never downloaded).`;

/** Options only a video reads, by the flag field each one fills. */
export const VIDEO_ONLY_FLAGS = {
  '--rehearsal': 'rehearsal',
  '--captions': 'captions',
  '--ffmpeg': 'ffmpeg',
} as const;

/** Every option a video export reads; any other is refused. */
export const VIDEO_EXPORT_FLAGS = [
  'format',
  'out',
  'scheme',
  'scale',
  'chromium',
  'timeout',
  'theme',
  'json',
  'allowOverflow',
  ...Object.values(VIDEO_ONLY_FLAGS),
] as const;

export const isVideoFormat = (format: string | undefined): format is VideoFormat =>
  (VIDEO_FORMATS as readonly string[]).includes(format ?? '');

export interface VideoCommand {
  inputFile: string;
  html: string;
  warnings?: readonly Diagnostic[];
  /** The deck text the html was compiled from. */
  text: string;
  format: VideoFormat;
  out: string;
  baseDir: string;
  rehearsalFile?: string;
  captions?: string;
  ffmpeg?: string;
  chromium?: string;
  timeout?: string;
  scale?: string;
  scheme?: 'light' | 'dark';
  json: boolean;
  io: CliIo;
}

/** Exit 0 written, 1 the deck or the machine must be fixed, 2 the command. */
export async function runVideoExport(command: VideoCommand): Promise<number> {
  const { io, json } = command;
  const say = (value: object) => io.stdout(`${JSON.stringify(value, null, 2)}\n`);
  const fail = (code: string, message: string, extra: object = {}): void => {
    if (json) say({ ok: false, code, message, ...extra });
    else io.stderr(`ak-render: export failed (${code}): ${message}\n`);
  };
  const bad = (message: string): number => {
    if (json) say({ ok: false, code: 'usage', message });
    else io.stderr(`ak-render: ${message}\n`);
    return 2;
  };
  const captions = command.captions as CaptionChoice | undefined;
  if (captions !== undefined && !CAPTION_CHOICES.includes(captions)) {
    return bad(`--captions must be one of ${CAPTION_CHOICES.join(', ')}`);
  }
  const timeoutMs = command.timeout === undefined ? undefined : Number(command.timeout);
  if (
    timeoutMs !== undefined &&
    (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_VIDEO_TIMEOUT_MS)
  ) {
    return bad(
      `--timeout must be a whole number of milliseconds from 1 to ${MAX_VIDEO_TIMEOUT_MS}`,
    );
  }
  const deck = validateDeck(command.text).deck;
  if (deck === undefined) return bad('the deck is not valid');
  const out = resolve(command.out);
  const outputs = { '--out': out, 'caption file': videoSidecar(out, deck, captions) };
  for (const input of [command.inputFile, command.rehearsalFile]) {
    if (input === undefined) continue;
    const clash = inputOverwrite(input, outputs);
    if (clash !== undefined) return bad(clash);
  }
  let rehearsal: Rehearsal | undefined;
  if (command.rehearsalFile !== undefined) {
    let parsed: ReturnType<typeof parseRehearsal>;
    try {
      parsed = parseRehearsal(readFileSync(command.rehearsalFile, 'utf8'));
    } catch {
      return bad(`cannot read the rehearsal file ${command.rehearsalFile}`);
    }
    if ('refused' in parsed) return bad(`${command.rehearsalFile} ${parsed.refused}`);
    rehearsal = parsed;
  }
  const scale = command.scale === undefined ? undefined : Number(command.scale);
  if (scale !== undefined && !(scale >= 1 && scale <= 3)) {
    return bad('--scale must be a number from 1 to 3');
  }
  try {
    const receipt = await exportVideo({
      html: command.html,
      deck,
      format: command.format,
      out,
      baseDir: command.baseDir,
      ...(rehearsal === undefined ? {} : { rehearsal }),
      ...(captions === undefined ? {} : { captions }),
      ...(scale === undefined ? {} : { scale }),
      ...(command.scheme === undefined ? {} : { colorScheme: command.scheme }),
      ...(command.ffmpeg === undefined ? {} : { ffmpeg: command.ffmpeg }),
      ...(command.chromium === undefined ? {} : { executablePath: command.chromium }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    const vtt = captionPath(out);
    const notes = [
      ...receipt.notes,
      ...(receipt.captionFile === undefined && existsSync(vtt)
        ? [`${vtt} from an earlier export was not removed`]
        : []),
    ];
    if (json)
      say({
        ok: true,
        ...receipt,
        notes,
        ...(command.warnings?.length ? { warnings: command.warnings } : {}),
      });
    else {
      for (const note of notes) io.stderr(`note: ${note}\n`);
      const beside = receipt.captionFile === undefined ? '' : `, captions ${receipt.captionFile}`;
      io.stdout(
        `${receipt.out}: ${receipt.format} ${receipt.width}x${receipt.height}, ${receipt.slides.length} slide(s), ${receipt.seconds.toFixed(2)} s (${receipt.frames} frames at ${receipt.fps} fps), ${receipt.audio ? 'with sound' : 'no sound'}, ${receipt.bytes} bytes in ${receipt.ms}ms (ffmpeg ${receipt.encoder.version}, ${receipt.encoder.video})${beside}\n`,
      );
    }
    return 0;
  } catch (error) {
    if (error instanceof ScheduleError) {
      const message = `${error.diagnostics.length} timing problem(s); ${error.message}`;
      fail('invalid-spec', message, { diagnostics: error.diagnostics });
      if (!json) {
        for (const d of error.diagnostics.slice(1)) {
          io.stderr(`${d.severity}: ${d.path}: ${d.message}\n`);
        }
      }
      return 1;
    }
    if (!(error instanceof ExportError)) throw error;
    fail(error.code, error.message);
    return error.code === 'usage' ? 2 : 1;
  }
}

export interface VideoDoctor {
  ffmpeg?: { path: string; version: string };
  /** Whether each container has both of its encoders. */
  formats: Partial<Record<VideoFormat, boolean>>;
  problem?: string;
}

/** What `export doctor` says about video. */
export async function videoDoctor(path?: string): Promise<VideoDoctor> {
  try {
    const found = await findFfmpeg(new Children(), path);
    const formats = Object.fromEntries(
      VIDEO_FORMATS.map((format) => [
        format,
        Object.values(CODECS[format]).every((name) => found.encoders.has(name)),
      ]),
    );
    return { ffmpeg: { path: found.path, version: found.version }, formats };
  } catch {
    return { formats: {}, problem: `no working ffmpeg: ${FFMPEG_HELP}` };
  }
}

export function videoDoctorLine(report: VideoDoctor): string {
  if (report.ffmpeg === undefined) return `video: unavailable (${report.problem})\n`;
  const each = VIDEO_FORMATS.map(
    (format) =>
      `${format} ${report.formats[format] ? 'ready' : `missing ${Object.values(CODECS[format]).join(' or ')}`}`,
  );
  return `video: ffmpeg ${report.ffmpeg.version}; ${each.join(', ')}\n`;
}
