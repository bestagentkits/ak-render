/**
 * The size of a PNG, JPEG or WebP from its headers, without decoding pixels.
 * Imported bytes are untrusted: the byte cap is checked first, every read is
 * bounds-checked, and a picture past the pixel caps is refused.
 */
export const IMAGE_LIMITS = {
  /** Encoded bytes, the same as one design asset. */
  bytes: 16 * 1024 * 1024,
  side: 16_384,
  pixels: 64_000_000,
} as const;

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ProbedImage {
  mime: ImageMime;
  /**
   * As Chromium shows it: a JPEG or PNG turned by its Exif orientation has them
   * swapped. Exif in a WebP is ignored, as Chromium ignores it.
   */
  width: number;
  height: number;
}

export type ProbeCode =
  | 'IMAGE_TOO_LARGE'
  | 'IMAGE_DIMENSIONS'
  | 'IMAGE_TYPE'
  | 'IMAGE_ANIMATED'
  | 'IMAGE_CORRUPT';

export type ProbeResult =
  | ({ ok: true } & ProbedImage)
  | { ok: false; code: ProbeCode; message: string };

type Found = { width: number; height: number; animated?: boolean } | undefined;

function ascii(b: Uint8Array, at: number, text: string): boolean {
  if (at + text.length > b.length) return false;
  for (let i = 0; i < text.length; i += 1) if (b[at + i] !== text.charCodeAt(i)) return false;
  return true;
}
const be16 = (b: Uint8Array, at: number) => ((b[at] as number) << 8) | (b[at + 1] as number);
const be32 = (b: Uint8Array, at: number) => be16(b, at) * 0x10000 + be16(b, at + 2);
const le16 = (b: Uint8Array, at: number) => (b[at] as number) | ((b[at + 1] as number) << 8);
const le24 = (b: Uint8Array, at: number) => le16(b, at) + (b[at + 2] as number) * 0x10000;
const le32 = (b: Uint8Array, at: number) => le16(b, at) + le16(b, at + 2) * 0x10000;

/** A picture turned a quarter by its orientation is shown with its sides swapped. */
const shown = (size: { width: number; height: number }, turned: number) =>
  turned >= 5 && turned <= 8 ? { width: size.height, height: size.width } : size;

function png(b: Uint8Array): Found {
  if (b.length < 33 || !ascii(b, 12, 'IHDR') || be32(b, 8) !== 13) return undefined;
  const size = { width: be32(b, 16), height: be32(b, 20) };
  let turned = 1;
  let animated = false;
  // Animation control and orientation count only before the first image data.
  for (let at = 8; at + 8 <= b.length; ) {
    if (ascii(b, at + 4, 'IDAT')) return { ...shown(size, turned), animated };
    const length = be32(b, at);
    if (ascii(b, at + 4, 'acTL')) animated = true;
    if (ascii(b, at + 4, 'eXIf'))
      turned = orientation(b, at + 8, Math.min(at + 8 + length, b.length));
    at += 12 + length;
  }
  return undefined;
}

/** The orientation tag of the TIFF block between `tiff` and `end`, 1 when there is none. */
function orientation(b: Uint8Array, tiff: number, end: number): number {
  const little = ascii(b, tiff, 'II');
  if (!little && !ascii(b, tiff, 'MM')) return 1;
  const u16 = (at: number) => (little ? le16(b, at) : be16(b, at));
  const u32 = (at: number) => (little ? le32(b, at) : be32(b, at));
  if (tiff + 8 > end) return 1;
  const ifd = tiff + u32(tiff + 4);
  if (ifd < tiff || ifd + 2 > end) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return 1;
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return 1;
}

function jpeg(b: Uint8Array): Found {
  // The first Exif segment decides; other APP1 segments, such as XMP, do not.
  let turned: number | undefined;
  for (let at = 2; at + 4 <= b.length; ) {
    if (b[at] !== 0xff) return undefined;
    const marker = b[at + 1] as number;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Markers without a length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return undefined;
    const length = be16(b, at + 2);
    if (length < 2 || at + 2 + length > b.length) return undefined;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) return undefined;
      const height = be16(b, at + 5);
      const width = be16(b, at + 7);
      return shown({ width, height }, turned ?? 1);
    }
    if (marker === 0xe1 && turned === undefined && ascii(b, at + 4, 'Exif\0\0'))
      turned = orientation(b, at + 10, at + 2 + length);
    at += 2 + length;
  }
  return undefined;
}

/** The size in one `VP8 ` or `VP8L` chunk payload. */
function bitstream(b: Uint8Array, at: number, type: 'VP8 ' | 'VP8L'): Found {
  if (type === 'VP8 ') {
    if (at + 10 > b.length || b[at + 3] !== 0x9d || b[at + 4] !== 0x01 || b[at + 5] !== 0x2a)
      return undefined;
    return { width: le16(b, at + 6) & 0x3fff, height: le16(b, at + 8) & 0x3fff };
  }
  if (at + 5 > b.length || b[at] !== 0x2f) return undefined;
  const bits = le32(b, at + 1);
  return { width: (bits & 0x3fff) + 1, height: (Math.floor(bits / 0x4000) & 0x3fff) + 1 };
}

function webp(b: Uint8Array): Found {
  let canvas: Found;
  for (let at = 12; at + 8 <= b.length; ) {
    const size = le32(b, at + 4);
    const data = at + 8;
    if (ascii(b, at, 'VP8X')) {
      if (at !== 12 || size < 10 || data + 10 > b.length) return undefined;
      canvas = { width: le24(b, data + 4) + 1, height: le24(b, data + 7) + 1 };
      if ((b[data] as number) & 0x02) return { ...canvas, animated: true };
    } else if (ascii(b, at, 'ANIM') || ascii(b, at, 'ANMF')) {
      return canvas && { ...canvas, animated: true };
    } else if (ascii(b, at, 'VP8 ') || ascii(b, at, 'VP8L')) {
      const frame = bitstream(b, data, ascii(b, at, 'VP8L') ? 'VP8L' : 'VP8 ');
      // A still picture's canvas is its frame; a header that says otherwise lies.
      if (canvas && frame && (frame.width !== canvas.width || frame.height !== canvas.height))
        return undefined;
      return frame;
    }
    at = data + size + (size % 2);
  }
  return undefined;
}

export function imageMime(b: Uint8Array): ImageMime | undefined {
  if (b[0] === 0x89 && ascii(b, 1, 'PNG\r\n\x1a\n')) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return 'image/webp';
  return undefined;
}

export function probeImage(bytes: Uint8Array): ProbeResult {
  const fail = (code: ProbeCode, message: string): ProbeResult => ({ ok: false, code, message });
  if (bytes.length > IMAGE_LIMITS.bytes)
    return fail('IMAGE_TOO_LARGE', 'the picture is larger than 16 MB');
  const mime = imageMime(bytes);
  if (!mime) return fail('IMAGE_TYPE', 'only PNG, JPEG and WebP pictures can be used');
  const found =
    mime === 'image/png' ? png(bytes) : mime === 'image/jpeg' ? jpeg(bytes) : webp(bytes);
  if (!found) return fail('IMAGE_CORRUPT', 'the picture headers cannot be read');
  if (found.animated) return fail('IMAGE_ANIMATED', 'animated pictures are not supported');
  const { width, height } = found;
  if (width < 1 || height < 1) return fail('IMAGE_CORRUPT', 'the picture has no size');
  if (
    width > IMAGE_LIMITS.side ||
    height > IMAGE_LIMITS.side ||
    width * height > IMAGE_LIMITS.pixels
  )
    return fail(
      'IMAGE_DIMENSIONS',
      `the picture is ${width} by ${height}; the limit is ${IMAGE_LIMITS.side} on a side and 64 megapixels`,
    );
  return { ok: true, mime, width, height };
}
