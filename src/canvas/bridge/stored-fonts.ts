/**
 * WOFF and WOFF2 fonts stored without compression, which is how a pinned copy
 * holds them: a page with such a frame also builds where there is no zlib, as
 * in a browser or a Worker. The result is still a valid web font of the same
 * kind, with the same tables. A WOFF2 keeps its Brotli stream, written as
 * uncompressed meta-blocks (RFC 7932, section 9.2), and only that form is read
 * back here. Browser-safe.
 */

import {
  FONT_LIMITS,
  type FontDecompressors,
  readTables,
  view,
  woff2Directory,
} from '../text/font-container.js';

/** The most one uncompressed meta-block with a 16-bit length holds. */
const BLOCK = 65_536;

const padded = (length: number): number => Math.ceil(length / 4) * 4;

export function storedBrotli(data: Uint8Array): Uint8Array {
  const blocks = Math.ceil(data.length / BLOCK);
  const out = new Uint8Array(data.length + blocks * 3 + 1);
  let at = 0;
  for (let from = 0; from < data.length; from += BLOCK) {
    const part = data.subarray(from, from + BLOCK);
    // The first header also carries the window size, which adds one bit.
    const length = part.length - 1;
    const header = from === 0 ? (length << 4) | (1 << 20) : (length << 3) | (1 << 19);
    out.set([header & 0xff, (header >> 8) & 0xff, (header >> 16) & 0xff], at);
    out.set(part, at + 3);
    at += 3 + part.length;
  }
  // The last meta-block is empty.
  out[at] = 0x03;
  return out;
}

/** The bytes of a stream written by `storedBrotli`, or undefined for any other. */
export function readStoredBrotli(stream: Uint8Array, maxBytes: number): Uint8Array | undefined {
  const parts: Uint8Array[] = [];
  let total = 0;
  let at = 0;
  while (at + 3 < stream.length) {
    const header =
      (stream[at] as number) |
      ((stream[at + 1] as number) << 8) |
      ((stream[at + 2] as number) << 16);
    const first = at === 0;
    const flag = first ? 1 << 20 : 1 << 19;
    const shift = first ? 4 : 3;
    // Every bit but the length and the uncompressed flag is zero.
    if ((header & ~((0xffff << shift) | flag)) !== 0 || (header & flag) === 0) return undefined;
    const length = ((header >> shift) & 0xffff) + 1;
    total += length;
    if (total > maxBytes || at + 3 + length > stream.length) return undefined;
    parts.push(stream.subarray(at + 3, at + 3 + length));
    at += 3 + length;
  }
  if (at !== stream.length - 1 || stream[at] !== 0x03) return undefined;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function woff(bytes: Uint8Array, decompress: FontDecompressors): Uint8Array {
  const count = view(bytes).getUint16(12);
  const tables = Array.from({ length: count }, (_, i) => {
    const at = 44 + i * 20;
    const data = view(bytes);
    const offset = data.getUint32(at + 4);
    const stored = data.getUint32(at + 8);
    const length = data.getUint32(at + 12);
    const raw = bytes.subarray(offset, offset + stored);
    return { entry: at, data: stored < length ? decompress.inflate(raw, length) : raw };
  });
  const directory = 44 + count * 20;
  const out = new Uint8Array(
    tables.reduce((sum, table) => sum + padded(table.data.length), directory),
  );
  out.set(bytes.subarray(0, directory));
  const header = view(out);
  let at = directory;
  for (const table of tables) {
    header.setUint32(table.entry + 4, at);
    header.setUint32(table.entry + 8, table.data.length);
    out.set(table.data, at);
    at += padded(table.data.length);
  }
  header.setUint32(8, out.length);
  // The metadata and private blocks, which nothing here reads, are left out.
  out.fill(0, 24, 44);
  return out;
}

function woff2(bytes: Uint8Array, decompress: FontDecompressors): Uint8Array {
  const { start, compressed } = woff2Directory(bytes);
  const stream = storedBrotli(
    decompress.brotli(bytes.subarray(start, start + compressed), FONT_LIMITS.tableBytes),
  );
  const out = new Uint8Array(padded(start + stream.length));
  out.set(bytes.subarray(0, start));
  out.set(stream, start);
  const header = view(out);
  header.setUint32(8, out.length);
  header.setUint32(20, stream.length);
  out.fill(0, 28, 48);
  return out;
}

/**
 * A font file with nothing left to decompress: WOFF and WOFF2 rewritten, any
 * other file as it is. A damaged font throws what reading its tables throws.
 */
export function storedFont(bytes: Uint8Array, decompress: FontDecompressors): Uint8Array {
  if (bytes.length < 48) return bytes;
  const signature = view(bytes).getUint32(0);
  if (signature !== 0x774f4646 && signature !== 0x774f4632) return bytes;
  // Bounds and sizes are checked before anything is copied.
  readTables(bytes, decompress);
  return signature === 0x774f4646 ? woff(bytes, decompress) : woff2(bytes, decompress);
}
