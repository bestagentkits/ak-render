/**
 * What the hosted media adapter accepts (#304): the closed list of file types
 * it can check, the budgets it enforces, and the header probes that read an
 * upload's pixel size and play time before anything is stored.
 *
 * The hosted surface keeps the local surface's type list and first-byte check
 * (`LIVE_ASSET_TYPES` in `src/live/live-media.ts`) and adds a probe: a file
 * whose size or duration the adapter cannot read is refused, never stored on
 * trust. WebM, Ogg and MP3 are read by the container header probes in
 * `live-media-av-probe.ts` (#334).
 *
 * Budgets are lower than the local ones because the Worker holds an upload in
 * memory to check it. Larger files wait for a chunked upload job.
 *
 * Pure functions over bytes; no Node built-in, no binding.
 */

import { LIVE_LIMITS } from '../../../src/live/live-contract.js';
import type { LiveAssetType } from '../../../src/live/live-media.js';
import { type AvProbeResult, probeMp3, probeOgg, probeWebm } from './live-media-av-probe.js';

export const HOSTED_MEDIA_LIMITS = {
  /** Largest image one upload may carry, in bytes. */
  imageBytes: 16 * 1024 * 1024,
  /** Largest video or audio file one upload may carry, in bytes. */
  mediaBytes: 32 * 1024 * 1024,
  /** All files of one session together, in bytes. */
  sessionBytes: 128 * 1024 * 1024,
  /** Distinct files one session may hold. */
  sessionFiles: 32,
  /** Longest image side, in pixels. */
  imageSide: LIVE_LIMITS.mediaDimension,
  /** Most pixels in one image (a decompression bomb guard). */
  imagePixels: 40_000_000,
  /** Longest video side, in pixels. */
  videoSide: 8192,
  /** Longest video or audio, in milliseconds. */
  durationMs: 10 * 60 * 1000,
  /** Bytes the uploads of one owner may be reading at once, across all of its sessions. */
  ownerUploadBytes: 64 * 1024 * 1024,
  /** Longest an upload may take to send its body; a slower sender is refused (400). */
  uploadReadMs: 120_000,
} as const;

/** Extensions the hosted adapter can probe; every one is also on the local type list. */
export const HOSTED_MEDIA_EXTENSIONS: ReadonlySet<string> = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'svg',
  'mp4',
  'm4v',
  'mov',
  'm4a',
  'wav',
  'webm',
  'ogv',
  'ogg',
  'oga',
  'opus',
  'mp3',
]);

export interface HostedMediaProbe {
  width?: number;
  height?: number;
  durationMs?: number;
}

export type HostedMediaCheck =
  | { ok: true; probe: HostedMediaProbe }
  | {
      ok: false;
      status: 413 | 415;
      message: string;
      /** For a 413: which budget the file is over. */
      over?: 'pixels' | 'duration' | 'steps';
    };

export function hostedByteBudget(type: LiveAssetType): number {
  return type.kind === 'image' ? HOSTED_MEDIA_LIMITS.imageBytes : HOSTED_MEDIA_LIMITS.mediaBytes;
}

const u16be = (b: Uint8Array, at: number): number => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u16le = (b: Uint8Array, at: number): number => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, at: number): number =>
  (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) | ((b[at + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, at: number): number =>
  (((b[at] ?? 0) << 24) >>> 0) + (((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0));
const u32le = (b: Uint8Array, at: number): number =>
  (b[at] ?? 0) + ((b[at + 1] ?? 0) << 8) + ((b[at + 2] ?? 0) << 16) + (b[at + 3] ?? 0) * 0x1000000;
const u64be = (b: Uint8Array, at: number): number => u32be(b, at) * 0x100000000 + u32be(b, at + 4);
const tag = (b: Uint8Array, at: number): string =>
  String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);

type Size = { width: number; height: number } | undefined;

function pngSize(b: Uint8Array): Size {
  if (b.length < 24 || tag(b, 12) !== 'IHDR') return undefined;
  return { width: u32be(b, 16), height: u32be(b, 20) };
}

function gifSize(b: Uint8Array): Size {
  if (b.length < 10) return undefined;
  return { width: u16le(b, 6), height: u16le(b, 8) };
}

function webpSize(b: Uint8Array): Size {
  if (b.length < 30) return undefined;
  const chunk = tag(b, 12);
  if (chunk === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return undefined;
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return undefined;
    const bits = u32le(b, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  return undefined;
}

/** The first frame header (SOFn) before the first scan. */
function jpegSize(b: Uint8Array): Size {
  let at = 2;
  while (at + 3 < b.length) {
    if (b[at] !== 0xff) return undefined;
    while (b[at] === 0xff && at < b.length) at += 1;
    const marker = b[at] ?? 0;
    at += 1;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0xd9 || marker === 0xda) return undefined;
    const length = u16be(b, at);
    if (length < 2) return undefined;
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame) return { width: u16be(b, at + 5), height: u16be(b, at + 3) };
    at += length;
  }
  return undefined;
}

/** One ISO BMFF box: its four-character type, where its body starts and where it ends. */
interface IsoBox {
  type: string;
  body: number;
  end: number;
}

/** Every box read while probing one file counts here, so a crafted file cannot make the walk long. */
const MAX_ISO_BOXES = 10_000;

/**
 * The boxes directly inside `[start, end)`, in order. A box that claims more
 * bytes than its parent holds, or a walk past `MAX_ISO_BOXES`, makes the whole
 * file unreadable (undefined): the probe never trusts a broken structure.
 */
function isoChildren(b: Uint8Array, start: number, end: number, count: { boxes: number }): IsoBox[] | undefined {
  const boxes: IsoBox[] = [];
  let at = start;
  while (at + 8 <= end) {
    count.boxes += 1;
    if (count.boxes > MAX_ISO_BOXES) return undefined;
    let size = u32be(b, at);
    const type = tag(b, at + 4);
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) return undefined;
      size = u64be(b, at + 8);
      header = 16;
    } else if (size === 0) size = end - at;
    if (size < header || at + size > end) return undefined;
    boxes.push({ type, body: at + header, end: at + size });
    at += size;
  }
  return boxes;
}

/** The children of a full box (version and flags first), or of a plain box. */
function isoInside(b: Uint8Array, box: IsoBox, count: { boxes: number }, full = false): IsoBox[] | undefined {
  const start = box.body + (full ? 4 : 0);
  return start > box.end ? undefined : isoChildren(b, start, box.end, count);
}

/**
 * The largest image spatial extent (`ispe`) property, read only where the
 * format puts it: the one top-level `meta`, then its one `iprp`, then its one
 * `ipco`; more than one of any of them is unreadable. A grid image
 * names several, so the largest wins. Bytes that merely look like `ispe`
 * elsewhere (inside `mdat`, say) are never read.
 */
function avifSize(b: Uint8Array): Size {
  const count = { boxes: 0 };
  // Exactly one box at each step: a second `meta`, `iprp` or `ipco` could
  // carry a different size than the one read, so it is unreadable.
  const only = (boxes: IsoBox[] | undefined, type: string): IsoBox | undefined => {
    const matches = boxes?.filter((box) => box.type === type) ?? [];
    return matches.length === 1 ? matches[0] : undefined;
  };
  const meta = only(isoChildren(b, 0, b.length, count), 'meta');
  if (meta === undefined) return undefined;
  const iprp = only(isoInside(b, meta, count, true), 'iprp');
  if (iprp === undefined) return undefined;
  const ipco = only(isoInside(b, iprp, count), 'ipco');
  if (ipco === undefined) return undefined;
  const properties = isoInside(b, ipco, count);
  if (properties === undefined) return undefined;
  let found: Size;
  for (const box of properties) {
    if (box.type !== 'ispe' || box.end - box.body < 12) continue;
    const width = u32be(b, box.body + 4);
    const height = u32be(b, box.body + 8);
    if (found === undefined || width * height > found.width * found.height) found = { width, height };
  }
  return found;
}

interface IsoFacts {
  durationMs?: number;
  /** A fragmented file (`moov/mvex` or a top-level `moof`): its play time lives in fragments this probe does not read. */
  fragmented?: boolean;
  width: number;
  height: number;
}

/** `mvhd` and `mdhd` share their layout up to the duration: version, times, timescale, duration. */
function headerDurationMs(b: Uint8Array, box: IsoBox): number | undefined {
  const version = b[box.body] ?? 0;
  const timescale = version === 1 ? u32be(b, box.body + 20) : u32be(b, box.body + 12);
  const units = version === 1 ? u64be(b, box.body + 24) : u32be(b, box.body + 16);
  if (box.end - box.body < (version === 1 ? 32 : 20) || timescale === 0) return undefined;
  return Math.round((units / timescale) * 1000);
}

/**
 * Walk ISO BMFF boxes and keep the largest of every claim a file makes, so
 * no single header field can understate it: the duration is the longest of
 * `moov/mvhd` and each `trak/mdia/mdhd`; the picture size is the largest of
 * each `trak/tkhd` (presentation size) and each coded size in a video track's
 * `stsd` sample entries. A fragmented file is flagged, not measured, and a
 * duration of zero is unreadable.
 */
function isoFacts(b: Uint8Array): IsoFacts | undefined {
  const facts: IsoFacts = { width: 0, height: 0 };
  const count = { boxes: 0 };
  const longest = (ms: number | undefined): void => {
    if (ms !== undefined) facts.durationMs = Math.max(facts.durationMs ?? 0, ms);
  };
  const widest = (width: number, height: number): void => {
    facts.width = Math.max(facts.width, width);
    facts.height = Math.max(facts.height, height);
  };
  const top = isoChildren(b, 0, b.length, count);
  if (top === undefined) return undefined;
  if (top.some((box) => box.type === 'moof')) facts.fragmented = true;
  for (const moov of top.filter((box) => box.type === 'moov')) {
    const inMoov = isoInside(b, moov, count);
    if (inMoov === undefined) return undefined;
    if (inMoov.some((box) => box.type === 'mvex')) facts.fragmented = true;
    for (const box of inMoov) {
      if (box.type === 'mvhd') longest(headerDurationMs(b, box));
      if (box.type !== 'trak') continue;
      const inTrak = isoInside(b, box, count);
      if (inTrak === undefined) return undefined;
      for (const part of inTrak) {
        if (part.type === 'tkhd') {
          const offset = (b[part.body] ?? 0) === 1 ? 88 : 76;
          widest(Math.floor(u32be(b, part.body + offset) / 65536), Math.floor(u32be(b, part.body + offset + 4) / 65536));
        }
        if (part.type !== 'mdia') continue;
        const inMdia = isoInside(b, part, count);
        if (inMdia === undefined) return undefined;
        const video = inMdia.some((box) => box.type === 'hdlr' && tag(b, box.body + 8) === 'vide');
        for (const media of inMdia) {
          if (media.type === 'mdhd') longest(headerDurationMs(b, media));
          if (media.type !== 'minf' || !video) continue;
          const stbl = isoInside(b, media, count)?.find((box) => box.type === 'stbl');
          const stsd = stbl === undefined ? undefined : isoInside(b, stbl, count)?.find((box) => box.type === 'stsd');
          if (stsd === undefined) continue;
          // stsd: version and flags, an entry count, then one box per sample entry.
          const entries = stsd.body + 8 > stsd.end ? undefined : isoChildren(b, stsd.body + 8, stsd.end, count);
          if (entries === undefined) return undefined;
          // A visual sample entry: 6 reserved, data reference index, 16 reserved, then width and height.
          for (const entry of entries) {
            if (entry.end - entry.body >= 28) widest(u16be(b, entry.body + 24), u16be(b, entry.body + 26));
          }
        }
      }
    }
  }
  // A zero duration says nothing about how long the file plays: unreadable.
  if (!facts.fragmented && (facts.durationMs === undefined || facts.durationMs === 0)) return undefined;
  return facts;
}

/**
 * The play time of a PCM WAV file: the audio bytes over `sampleRate ×
 * blockAlign`. A `byteRate` that disagrees with them, or a second `fmt `
 * chunk, is unreadable, and the
 * audio bytes are never more than the file actually holds after the `data`
 * header, whatever its declared size says.
 */
function wavDurationMs(b: Uint8Array): number | undefined {
  let at = 12;
  let byteRate = 0;
  while (at + 8 <= b.length) {
    const id = tag(b, at);
    const size = u32le(b, at + 4);
    if (id === 'fmt ') {
      // Decoders read the first `fmt ` chunk; a second one could claim another rate.
      if (byteRate !== 0) return undefined;
      if (size < 16 || at + 24 > b.length) return undefined;
      const sampleRate = u32le(b, at + 12);
      const blockAlign = u16le(b, at + 20);
      const declared = u32le(b, at + 16);
      if (sampleRate === 0 || blockAlign === 0 || declared !== sampleRate * blockAlign) return undefined;
      byteRate = declared;
    }
    if (id === 'data') {
      if (byteRate === 0) return undefined;
      const audio = Math.min(size, b.length - (at + 8));
      return Math.round((audio / byteRate) * 1000);
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

const unreadable = (what: string): HostedMediaCheck => ({
  ok: false,
  status: 415,
  message: `the hosted preview could not read this file's ${what}, so it is not stored`,
});

const tooLarge = (message: string, over: 'pixels' | 'duration' | 'steps' = 'pixels'): HostedMediaCheck => ({
  ok: false,
  status: 413,
  message,
  over,
});

function imageCheck(size: Size): HostedMediaCheck {
  if (size === undefined || size.width < 1 || size.height < 1) return unreadable('pixel size');
  const { imageSide, imagePixels } = HOSTED_MEDIA_LIMITS;
  if (size.width > imageSide || size.height > imageSide || size.width * size.height > imagePixels) {
    return tooLarge(
      `the image is ${size.width}×${size.height}; the hosted preview takes at most ${imageSide} pixels a side and ${imagePixels} pixels in all`,
    );
  }
  return { ok: true, probe: size };
}

function durationCheck(durationMs: number | undefined): HostedMediaCheck | undefined {
  if (durationMs === undefined) return unreadable('duration');
  if (durationMs > HOSTED_MEDIA_LIMITS.durationMs) {
    return tooLarge(
      `the file plays for ${Math.round(durationMs / 1000)} s; the hosted preview takes at most ${HOSTED_MEDIA_LIMITS.durationMs / 1000} s`,
      'duration',
    );
  }
  return undefined;
}

/** Hold what a container header probe read to the duration and picture budgets. */
function avCheck(result: AvProbeResult): HostedMediaCheck {
  if (!result.ok) {
    return result.failure === 'steps'
      ? tooLarge('the file has more headers than the hosted preview reads; write it with fewer, larger frames or clusters', 'steps')
      : unreadable('duration');
  }
  const { durationMs, width, height } = result.facts;
  const refused = durationCheck(durationMs);
  if (refused !== undefined) return refused;
  const side = HOSTED_MEDIA_LIMITS.videoSide;
  if (width !== undefined && height !== undefined && (width > side || height > side)) {
    return tooLarge(`the video is ${width}×${height}; the hosted preview takes at most ${side} pixels a side`);
  }
  return {
    ok: true,
    probe: { durationMs, ...(width !== undefined && height !== undefined ? { width, height } : {}) },
  };
}

/**
 * Check one upload whose extension is on `HOSTED_MEDIA_EXTENSIONS` and whose
 * first bytes already matched it: read its size or duration and hold them to
 * the budgets. An unreadable header is a refusal.
 */
export function probeHostedMedia(
  extension: string,
  bytes: Uint8Array,
  options: { steps?: number } = {},
): HostedMediaCheck {
  const steps = options.steps;
  switch (extension) {
    case 'png':
      return imageCheck(pngSize(bytes));
    case 'gif':
      return imageCheck(gifSize(bytes));
    case 'webp':
      return imageCheck(webpSize(bytes));
    case 'jpg':
    case 'jpeg':
      return imageCheck(jpegSize(bytes));
    case 'avif':
      return imageCheck(avifSize(bytes));
    case 'svg':
      // Vector: no pixel size to hold to a budget. Served sandboxed, as an image only.
      return { ok: true, probe: {} };
    case 'mp4':
    case 'm4v':
    case 'mov':
    case 'm4a': {
      const facts = isoFacts(bytes);
      if (facts?.fragmented === true) {
        return {
          ok: false,
          status: 415,
          message:
            'the hosted preview does not take fragmented MP4 files yet; write the file unfragmented (one moov with its full duration)',
        };
      }
      const refused = durationCheck(facts?.durationMs);
      if (refused !== undefined || facts === undefined) return refused ?? unreadable('duration');
      const side = HOSTED_MEDIA_LIMITS.videoSide;
      if (facts.width > side || facts.height > side) {
        return tooLarge(
          `the video is ${facts.width}×${facts.height}; the hosted preview takes at most ${side} pixels a side`,
        );
      }
      return {
        ok: true,
        probe: {
          durationMs: facts.durationMs as number,
          ...(facts.width > 0 && facts.height > 0 ? { width: facts.width, height: facts.height } : {}),
        },
      };
    }
    case 'webm':
      return avCheck(probeWebm(bytes, steps));
    case 'ogv':
    case 'ogg':
    case 'oga':
    case 'opus':
      return avCheck(probeOgg(bytes, steps));
    case 'mp3':
      return avCheck(probeMp3(bytes, steps));
    case 'wav': {
      const durationMs = wavDurationMs(bytes);
      const refused = durationCheck(durationMs);
      return refused ?? { ok: true, probe: { durationMs: durationMs as number } };
    }
    default:
      return {
        ok: false,
        status: 415,
        message: `the hosted preview does not take .${extension} files; use ${[...HOSTED_MEDIA_EXTENSIONS].join(', ')}`,
      };
  }
}
