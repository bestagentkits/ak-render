/**
 * Stitches PNG tiles, top to bottom, into one PNG written as a stream.
 *
 * A tall page is captured as bands of bounded height (see `page-export.ts`),
 * so neither Chromium nor Node ever holds the whole bitmap. Each tile is
 * inflated on its own and its filtered scanlines go straight into one shared
 * deflate stream, so memory is bounded by the largest tile, not by the page.
 *
 * Scanlines are copied as the browser filtered them. Only the first row of a
 * later tile is rewritten: the browser filtered it against an all-zero row,
 * while in the stitched image the row above it is the previous tile's last
 * row, so it is unfiltered and written with filter type None. Every other row
 * references a row of its own tile, which is unchanged. Equal tiles therefore
 * always give equal bytes.
 */

import { closeSync, openSync, writeSync } from 'node:fs';
import { createDeflate, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Bytes per pixel of the 8-bit, non-interlaced colour types the browser writes. */
const CHANNELS: Readonly<Record<number, number>> = { 2: 3, 6: 4 };

export interface PngTile {
  width: number;
  height: number;
  /** PNG colour type: 2 (RGB) or 6 (RGBA). */
  colorType: number;
  /** Inflated IDAT: one filter byte, then the filtered scanline, per row. */
  scanlines: Buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(parts: readonly Buffer[]): number {
  let c = 0xffffffff;
  for (const part of parts) {
    for (const byte of part) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32([head.subarray(4), data]), 0);
  return Buffer.concat([head, data, tail]);
}

/** Parses an 8-bit, non-interlaced RGB or RGBA PNG; anything else is refused. */
export function readPngTile(bytes: Buffer): PngTile {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  let offset = 8;
  let header: Buffer | undefined;
  const idat: Buffer[] = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') header = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (header === undefined || header.length < 13) throw new Error('PNG has no IHDR');
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const colorType = header[9] as number;
  if (header[8] !== 8 || CHANNELS[colorType] === undefined || header[12] !== 0) {
    throw new Error(
      `unsupported PNG layout (bit depth ${header[8]}, colour type ${colorType}, interlace ${header[12]})`,
    );
  }
  const scanlines = inflateSync(Buffer.concat(idat));
  const stride = width * (CHANNELS[colorType] as number) + 1;
  if (scanlines.length !== stride * height) throw new Error('PNG image data has the wrong length');
  return { width, height, colorType, scanlines };
}

/** The first row of `tile`, unfiltered against an all-zero previous row, with filter None. */
export function firstRowUnfiltered(tile: PngTile): Buffer {
  const bpp = CHANNELS[tile.colorType] as number;
  const length = tile.width * bpp;
  const filter = tile.scanlines[0] as number;
  const source = tile.scanlines.subarray(1, 1 + length);
  if (filter > 4) throw new Error(`unknown PNG filter type ${filter}`);
  const row = Buffer.alloc(length + 1);
  for (let i = 0; i < length; i += 1) {
    const left = i >= bpp ? (row[1 + i - bpp] as number) : 0;
    const x = source[i] as number;
    // The row above is zero: Up adds nothing, Average halves left, Paeth picks left.
    const add = filter === 1 || filter === 4 ? left : filter === 3 ? left >>> 1 : 0;
    row[1 + i] = (x + add) & 0xff;
  }
  return row;
}

/**
 * The file calls the stitcher makes; tests substitute a writer that fails.
 * Like `fs.writeSync`, `write` may write fewer bytes than asked and returns
 * how many it wrote.
 */
export interface StitchIo {
  write(fd: number, data: Buffer, offset?: number, length?: number, position?: number): number;
  close(fd: number): void;
}

const NODE_IO: StitchIo = {
  write: (fd, data, offset = 0, length = data.length, position) =>
    writeSync(fd, data, offset, length, position ?? null),
  close: closeSync,
};

/**
 * Writes every byte of `data`, at `position` when given, else at the file's
 * current offset. A full disk or a file size limit can make one write(2)
 * store only part of a buffer and report no error; the next call then fails
 * with the real cause (ENOSPC, EFBIG), which propagates. A write that stores
 * nothing makes no progress, so it is reported as a full disk.
 */
export function writeAll(io: StitchIo, fd: number, data: Buffer, position?: number): void {
  let done = 0;
  while (done < data.length) {
    const at = position === undefined ? undefined : position + done;
    const written = io.write(fd, data, done, data.length - done, at);
    if (!(written > 0)) {
      throw Object.assign(
        new Error(`ENOSPC: no space left on device, write (${done} of ${data.length} bytes)`),
        { code: 'ENOSPC', syscall: 'write' },
      );
    }
    done += written;
  }
}

/**
 * Writes one PNG `width` px wide from tiles added in order, top to bottom. Its
 * height is the sum of the tiles' heights, patched into the header at the end.
 *
 * Every write goes through `writeAll`, so a short write is never taken for a
 * whole one. A write that fails (a full disk, a file size limit) destroys the deflate
 * stream with that error: the pending or next `add()` and `finish()` reject
 * with it, and nothing is left as an unhandled rejection.
 */
export class PngStitcher {
  private readonly fd: number;
  private readonly deflate = createDeflate();
  private readonly done: Promise<void>;
  private rows = 0;
  private colorType: number | undefined;
  private failure: Error | undefined;
  private closed = false;

  constructor(
    path: string,
    private readonly width: number,
    private readonly io: StitchIo = NODE_IO,
  ) {
    this.fd = openSync(path, 'w');
    this.done = new Promise((resolve, reject) => {
      this.deflate.on('data', (data: Buffer) => {
        try {
          writeAll(this.io, this.fd, chunk('IDAT', data));
        } catch (error) {
          this.deflate.destroy(error as Error);
        }
      });
      this.deflate.on('end', resolve);
      this.deflate.on('error', (error: Error) => {
        this.failure ??= error;
        reject(error);
      });
      // After 'end' this is a no-op; before it, the stream was destroyed.
      this.deflate.on('close', () => reject(this.stopped()));
    });
    // A write can fail between two add() calls, before anyone awaits `done`.
    // Observing it here keeps that from crashing the process; finish() still
    // awaits the original promise and sees the error.
    this.done.catch(() => undefined);
  }

  /** The error that stopped the stream, or a plain one when it was aborted. */
  private stopped(): Error {
    return this.failure ?? new Error('the PNG stream was closed before it ended');
  }

  /** Waits for the deflate buffer to drain; rejects if the stream closes first. */
  private drained(): Promise<void> {
    return new Promise((resolve, reject) => {
      const settle = (error?: Error) => {
        this.deflate.off('drain', onDrain);
        this.deflate.off('close', onClose);
        if (error === undefined) resolve();
        else reject(error);
      };
      const onDrain = () => settle();
      const onClose = () => settle(this.stopped());
      this.deflate.once('drain', onDrain);
      this.deflate.once('close', onClose);
    });
  }

  /** Closes the file once, however many of finish() and abort() run. */
  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.io.close(this.fd);
  }

  /** Appends the rows of `tile`; its width and colour type must match the first tile. */
  async add(tile: PngTile): Promise<void> {
    if (tile.width !== this.width) {
      throw new Error(`tile is ${tile.width} px wide, expected ${this.width}`);
    }
    if (this.colorType === undefined) {
      this.colorType = tile.colorType;
      const header = Buffer.alloc(13);
      header.writeUInt32BE(this.width, 0);
      header[8] = 8;
      header[9] = tile.colorType;
      writeAll(this.io, this.fd, SIGNATURE);
      writeAll(this.io, this.fd, chunk('IHDR', header));
    } else if (tile.colorType !== this.colorType) {
      throw new Error(`tile colour type ${tile.colorType} differs from ${this.colorType}`);
    }
    if (this.deflate.destroyed) throw this.stopped();
    const stride = tile.scanlines.length / tile.height;
    const parts =
      this.rows === 0
        ? [tile.scanlines]
        : [firstRowUnfiltered(tile), tile.scanlines.subarray(stride)];
    this.rows += tile.height;
    for (const part of parts) {
      if (this.deflate.destroyed) throw this.stopped();
      if (!this.deflate.write(part)) await this.drained();
    }
  }

  /** Ends the stream, writes the final height into the header and closes the file. */
  async finish(): Promise<{ width: number; height: number }> {
    try {
      if (this.colorType === undefined || this.rows === 0) throw new Error('no tiles were added');
      this.deflate.end();
      await this.done;
      writeAll(this.io, this.fd, chunk('IEND', Buffer.alloc(0)));
      const header = Buffer.alloc(13);
      header.writeUInt32BE(this.width, 0);
      header.writeUInt32BE(this.rows, 4);
      header[8] = 8;
      header[9] = this.colorType;
      // The IHDR chunk sits right after the signature: length, type, data, CRC.
      writeAll(this.io, this.fd, chunk('IHDR', header), SIGNATURE.length);
      return { width: this.width, height: this.rows };
    } finally {
      this.close();
    }
  }

  /**
   * Stops writing and closes the file after a failure. Safe after finish():
   * the descriptor is closed only once, so a number the process has since
   * reused for another file is never closed by mistake.
   */
  abort(): void {
    this.deflate.destroy();
    try {
      this.close();
    } catch {
      // The export already failed; a failed close adds nothing to report.
    }
  }
}

/** Whether every pixel of `tile` has one colour: a frame with nothing drawn on it. */
export function isOneColour(tile: PngTile): boolean {
  const bpp = CHANNELS[tile.colorType] as number;
  const length = tile.width * bpp;
  let above = Buffer.alloc(length);
  let row = Buffer.alloc(length);
  for (let y = 0; y < tile.height; y += 1) {
    const at = y * (length + 1);
    const filter = tile.scanlines[at] as number;
    if (filter > 4) throw new Error(`unknown PNG filter type ${filter}`);
    for (let i = 0; i < length; i += 1) {
      const left = i >= bpp ? (row[i - bpp] as number) : 0;
      const up = above[i] as number;
      const corner = i >= bpp ? (above[i - bpp] as number) : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >>> 1;
      else if (filter === 4) add = paeth(left, up, corner);
      row[i] = ((tile.scanlines[at + 1 + i] as number) + add) & 0xff;
      // The first pixel of the image is what every other byte is held to.
      if (y > 0 || i >= bpp) {
        const first = i % bpp;
        const wanted = y === 0 ? (row[first] as number) : (above[first] as number);
        if (row[i] !== wanted) return false;
      }
    }
    [above, row] = [row, above];
  }
  return true;
}

function paeth(left: number, up: number, corner: number): number {
  const p = left + up - corner;
  const toLeft = Math.abs(p - left);
  const toUp = Math.abs(p - up);
  const toCorner = Math.abs(p - corner);
  if (toLeft <= toUp && toLeft <= toCorner) return left;
  return toUp <= toCorner ? up : corner;
}
