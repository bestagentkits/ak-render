/**
 * A picture as it goes into the package: camera, location, author and comment
 * metadata removed, colour information kept, and the EXIF orientation returned
 * so the slide can apply it. Pixels are never re-encoded.
 */

export interface PreparedPicture {
  data: Uint8Array;
  /** EXIF orientation, 1 to 8. */
  orientation: number;
}

const ascii = (bytes: Uint8Array, at: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + length));

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The orientation tag of a TIFF block, or 1 when it has none. */
function tiffOrientation(block: Uint8Array): number {
  if (block.length < 8) return 1;
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const little = ascii(block, 0, 2) === 'II';
  const directory = view.getUint32(4, little);
  if (directory + 2 > block.length) return 1;
  const count = view.getUint16(directory, little);
  for (let i = 0; i < count; i += 1) {
    const entry = directory + 2 + i * 12;
    if (entry + 12 > block.length) break;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const value = view.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/** An APP or comment segment to keep, rewritten if need be. */
function jpegMetadata(marker: number, segment: Uint8Array): Uint8Array | undefined {
  if (marker === 0xfe) return undefined;
  if (marker < 0xe0 || marker > 0xef) return segment;
  if (marker === 0xe2 && ascii(segment, 4, 12) === 'ICC_PROFILE\0') return segment;
  // Adobe's segment says how to read the colour channels.
  if (marker === 0xee && ascii(segment, 4, 5) === 'Adobe') return segment;
  if (marker !== 0xe0 || ascii(segment, 4, 5) !== 'JFIF\0' || segment.length < 18) return undefined;
  // JFIF may carry a thumbnail of the picture before any editing.
  const header = segment.slice(0, 18);
  header[2] = 0;
  header[3] = 16;
  header[16] = 0;
  header[17] = 0;
  return header;
}

/** Ends at the end-of-image marker, so appended pictures and data are dropped. */
function jpeg(bytes: Uint8Array): PreparedPicture | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let orientation = 1;
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] as number;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      parts.push(bytes.subarray(at, at + 2));
      if (marker === 0xd9) break;
      at += 2;
      continue;
    }
    const length = ((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number);
    const end = at + 2 + length;
    if (!(length >= 2) || end > bytes.length) return undefined;
    const segment = bytes.subarray(at, end);
    if (marker === 0xe1 && ascii(segment, 4, 6) === 'Exif\0\0') {
      orientation = tiffOrientation(segment.subarray(10));
    }
    const kept = jpegMetadata(marker, segment);
    if (kept !== undefined) parts.push(kept);
    at = end;
    if (marker !== 0xda) continue;
    // Scan data runs to the next marker that is not a stuffed byte or restart.
    let next = at;
    while (next < bytes.length) {
      const following = bytes[next + 1] ?? 0;
      const stuffed = following === 0 || following === 0xff;
      const restart = following >= 0xd0 && following <= 0xd7;
      if (bytes[next] === 0xff && !stuffed && !restart) break;
      next += 1;
    }
    parts.push(bytes.subarray(at, next));
    at = next;
  }
  return { data: join(parts), orientation };
}

/** Chunks that decide how the pixels look; text, time and EXIF are not among them. */
const PNG_KEPT = new Set(
  'IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB iCCP cICP sBIT bKGD pHYs acTL fcTL fdAT'.split(' '),
);

function png(bytes: Uint8Array): PreparedPicture | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let orientation = 1;
  let at = 8;
  while (at + 12 <= bytes.length) {
    const end = at + 12 + view.getUint32(at);
    if (end > bytes.length) return undefined;
    const type = ascii(bytes, at + 4, 4);
    if (type === 'eXIf') orientation = tiffOrientation(bytes.subarray(at + 8, end - 4));
    if (PNG_KEPT.has(type)) parts.push(bytes.subarray(at, end));
    if (type === 'IEND') return { data: join(parts), orientation };
    at = end;
  }
  return undefined;
}

/** The offset after a chain of GIF sub-blocks. */
function subBlocks(bytes: Uint8Array, from: number): number {
  let at = from;
  while (at < bytes.length && bytes[at] !== 0) at += 1 + (bytes[at] as number);
  return at + 1;
}

const colourTable = (flags: number): number => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);

/** Keeps frames, their timing and the loop count; comments and XMP are dropped. */
function gif(bytes: Uint8Array): PreparedPicture | undefined {
  let at = 13 + colourTable(bytes[10] ?? 0);
  const parts: Uint8Array[] = [bytes.subarray(0, at)];
  while (at < bytes.length) {
    const block = bytes[at];
    if (block === 0x3b) {
      parts.push(bytes.subarray(at, at + 1));
      return { data: join(parts), orientation: 1 };
    }
    let end: number;
    let keep = true;
    if (block === 0x2c) {
      end = subBlocks(bytes, at + 11 + colourTable(bytes[at + 9] ?? 0));
    } else if (block === 0x21) {
      const label = bytes[at + 1];
      const loops =
        label === 0xff && /^(?:NETSCAPE2\.0|ANIMEXTS1\.0)$/u.test(ascii(bytes, at + 3, 11));
      keep = label === 0xf9 || loops;
      end = subBlocks(bytes, at + 2);
    } else return undefined;
    if (end > bytes.length) return undefined;
    if (keep) parts.push(bytes.subarray(at, end));
    at = end;
  }
  return undefined;
}

const READERS = { 'image/png': png, 'image/jpeg': jpeg, 'image/gif': gif } as const;

/** `undefined` when the file is damaged and cannot be cleaned safely. */
export function preparePicture(type: string, bytes: Uint8Array): PreparedPicture | undefined {
  return Object.hasOwn(READERS, type) ? READERS[type as keyof typeof READERS](bytes) : undefined;
}

export interface Turn {
  /** Clockwise degrees, applied after the flip. */
  degrees: number;
  flipH?: boolean;
  flipV?: boolean;
}

/** How to show the stored pixels of each EXIF orientation upright. */
export const TURNS: readonly Turn[] = [
  { degrees: 0 },
  { degrees: 0, flipH: true },
  { degrees: 180 },
  { degrees: 0, flipV: true },
  { degrees: 270, flipH: true },
  { degrees: 90 },
  { degrees: 90, flipH: true },
  { degrees: 270 },
];
