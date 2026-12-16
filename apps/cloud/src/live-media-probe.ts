/**
 * What the hosted media adapter accepts (#304): the closed list of file types
 * it can check, the budgets it enforces, and the header probes that read an
 * upload's pixel size and play time before anything is stored.
 *
 * The hosted surface keeps the local surface's type list and first-byte check
 * (`LIVE_ASSET_TYPES` in `src/live/live-media.ts`) and adds a probe: a file
 * whose size or duration the adapter cannot read is refused, never stored on
 * trust. That is why WebM, Ogg and MP3 are not accepted here yet: reading
 * their duration needs the probe job #304 leaves open, and the local surface
 * still serves them.
 *
 * Budgets are lower than the local ones because the Worker holds an upload in
 * memory to check it. Larger files wait for a chunked upload job.
 *
 * Pure functions over bytes; no Node built-in, no binding.
 */

import { LIVE_LIMITS } from '../../../src/live/live-contract.js';
import type { LiveAssetType } from '../../../src/live/live-media.js';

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
]);

export interface HostedMediaProbe {
  width?: number;
  height?: number;
  durationMs?: number;
}

export type HostedMediaCheck =
  | { ok: true; probe: HostedMediaProbe }
  | { ok: false; status: 413 | 415; message: string };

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

/** The largest image spatial extent (`ispe`) property; a grid image names several. */
function avifSize(b: Uint8Array): Size {
  let found: Size;
  const limit = Math.min(b.length, 1024 * 1024) - 16;
  for (let at = 4; at <= limit; at += 1) {
    if (b[at] !== 0x69 || tag(b, at) !== 'ispe') continue;
    const width = u32be(b, at + 8);
    const height = u32be(b, at + 12);
    if (found === undefined || width * height > found.width * found.height) found = { width, height };
  }
  return found;
}

interface IsoFacts {
  durationMs?: number;
  width: number;
  height: number;
}

/** Walk ISO BMFF boxes: `moov/mvhd` for the duration, `moov/trak/tkhd` for the picture size. */
function isoFacts(b: Uint8Array): IsoFacts | undefined {
  const facts: IsoFacts = { width: 0, height: 0 };
  let boxes = 0;
  const walk = (start: number, end: number, depth: number): boolean => {
    let at = start;
    while (at + 8 <= end) {
      boxes += 1;
      if (boxes > 10_000) return false;
      let size = u32be(b, at);
      const type = tag(b, at + 4);
      let header = 8;
      if (size === 1) {
        if (at + 16 > end) return false;
        size = u64be(b, at + 8);
        header = 16;
      } else if (size === 0) size = end - at;
      if (size < header || at + size > end) return false;
      const body = at + header;
      if ((type === 'moov' && depth === 0) || (type === 'trak' && depth === 1)) {
        if (!walk(body, at + size, depth + 1)) return false;
      } else if (type === 'mvhd' && depth === 1) {
        const version = b[body] ?? 0;
        const timescale = version === 1 ? u32be(b, body + 20) : u32be(b, body + 12);
        const units = version === 1 ? u64be(b, body + 24) : u32be(b, body + 16);
        if (timescale > 0) facts.durationMs = Math.round((units / timescale) * 1000);
      } else if (type === 'tkhd' && depth === 2) {
        const offset = (b[body] ?? 0) === 1 ? 88 : 76;
        facts.width = Math.max(facts.width, Math.floor(u32be(b, body + offset) / 65536));
        facts.height = Math.max(facts.height, Math.floor(u32be(b, body + offset + 4) / 65536));
      }
      at += size;
    }
    return true;
  };
  if (!walk(0, b.length, 0) || facts.durationMs === undefined) return undefined;
  return facts;
}

/** `data` length over the `fmt ` byte rate. */
function wavDurationMs(b: Uint8Array): number | undefined {
  let at = 12;
  let byteRate = 0;
  while (at + 8 <= b.length) {
    const id = tag(b, at);
    const size = u32le(b, at + 4);
    if (id === 'fmt ') byteRate = u32le(b, at + 16);
    if (id === 'data') return byteRate > 0 ? Math.round((size / byteRate) * 1000) : undefined;
    at += 8 + size + (size % 2);
  }
  return undefined;
}

const unreadable = (what: string): HostedMediaCheck => ({
  ok: false,
  status: 415,
  message: `the hosted preview could not read this file's ${what}, so it is not stored`,
});

const tooLarge = (message: string): HostedMediaCheck => ({ ok: false, status: 413, message });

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
    );
  }
  return undefined;
}

/**
 * Check one upload whose extension is on `HOSTED_MEDIA_EXTENSIONS` and whose
 * first bytes already matched it: read its size or duration and hold them to
 * the budgets. An unreadable header is a refusal.
 */
export function probeHostedMedia(extension: string, bytes: Uint8Array): HostedMediaCheck {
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
