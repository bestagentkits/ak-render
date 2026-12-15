import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { bandHeight, bandUnit, MAX_CAPTURE_PIXELS } from '../../src/export/page-export.js';
import { PngStitcher, readPngTile } from '../../src/export/png-stitch.js';
import { pngPixels } from './support/png-pixels.js';

const dir = mkdtempSync(join(tmpdir(), 'ak-render-png-stitch-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Deterministic pixels with gradients, edges and noise, so every filter type matters. */
function pixels(width: number, height: number, bpp: number): Buffer {
  const out = Buffer.alloc(width * height * bpp);
  let seed = 7;
  for (let i = 0; i < out.length; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const x = Math.floor(i / bpp) % width;
    const y = Math.floor(i / bpp / width);
    out[i] = (x * 3 + y * 5 + (seed >> 20) * (x % 7 === 0 ? 1 : 0)) & 0xff;
  }
  return out;
}

/** Filters `raw` with `filterFor(row)` (0-4), as a PNG encoder would, row 0 against zeros. */
function filtered(raw: Buffer, width: number, bpp: number, filterFor: (row: number) => number) {
  const length = width * bpp;
  const height = raw.length / length;
  const out = Buffer.alloc((length + 1) * height);
  for (let r = 0; r < height; r += 1) {
    const filter = filterFor(r);
    out[r * (length + 1)] = filter;
    for (let i = 0; i < length; i += 1) {
      const x = raw[r * length + i] as number;
      const a = i >= bpp ? (raw[r * length + i - bpp] as number) : 0;
      const b = r > 0 ? (raw[(r - 1) * length + i] as number) : 0;
      const c = r > 0 && i >= bpp ? (raw[(r - 1) * length + i - bpp] as number) : 0;
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      const predictor = [0, a, b, (a + b) >>> 1, paeth][filter] as number;
      out[r * (length + 1) + 1 + i] = (x - predictor) & 0xff;
    }
  }
  return out;
}

/** A tiny PNG encoder for the fixtures: one IHDR, one IDAT, one IEND. */
function encode(width: number, height: number, colorType: number, scanlines: Buffer): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    // The reader does not check CRCs; a zero CRC keeps the fixture encoder small.
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = colorType;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function tileOf(raw: Buffer, width: number, bpp: number, rows: [number, number], filter: number) {
  const length = width * bpp;
  const part = raw.subarray(rows[0] * length, rows[1] * length);
  const colorType = bpp === 4 ? 6 : 2;
  const height = rows[1] - rows[0];
  return readPngTile(
    encode(
      width,
      height,
      colorType,
      filtered(part, width, bpp, (r) => (r + filter) % 5),
    ),
  );
}

describe('PngStitcher', () => {
  for (const bpp of [3, 4]) {
    for (const filter of [0, 1, 2, 3, 4]) {
      it(`stitches ${bpp === 3 ? 'RGB' : 'RGBA'} tiles whose first row uses filter ${filter}`, async () => {
        const width = 37;
        const raw = pixels(width, 50, bpp);
        const out = join(dir, `stitched-${bpp}-${filter}.png`);
        const stitcher = new PngStitcher(out, width);
        for (const rows of [
          [0, 17],
          [17, 34],
          [34, 50],
        ] as [number, number][]) {
          await stitcher.add(tileOf(raw, width, bpp, rows, filter));
        }
        expect(await stitcher.finish()).toEqual({ width, height: 50 });
        const decoded = pngPixels(readFileSync(out));
        expect(decoded.width).toBe(width);
        expect(decoded.height).toBe(50);
        expect(decoded.pixels.equals(raw)).toBe(true);
      });
    }
  }

  it('writes a valid PNG: checksums of every chunk match', async () => {
    const raw = pixels(8, 6, 3);
    const out = join(dir, 'crc.png');
    const stitcher = new PngStitcher(out, 8);
    await stitcher.add(tileOf(raw, 8, 3, [0, 3], 1));
    await stitcher.add(tileOf(raw, 8, 3, [3, 6], 4));
    await stitcher.finish();
    const bytes = readFileSync(out);
    const { crc32 } = await import('node:zlib').then((zlib) => ({
      crc32: (zlib as { crc32?: (data: Buffer) => number }).crc32,
    }));
    if (crc32 === undefined) return; // Node before 20.15 has no zlib.crc32 to check against.
    for (let offset = 8; offset < bytes.length; ) {
      const length = bytes.readUInt32BE(offset);
      const typed = bytes.subarray(offset + 4, offset + 8 + length);
      expect(bytes.readUInt32BE(offset + 8 + length)).toBe(crc32(typed));
      offset += 12 + length;
    }
  });

  it('is deterministic: the same tiles give the same bytes', async () => {
    const raw = pixels(20, 30, 3);
    const write = async (name: string) => {
      const out = join(dir, name);
      const stitcher = new PngStitcher(out, 20);
      await stitcher.add(tileOf(raw, 20, 3, [0, 10], 2));
      await stitcher.add(tileOf(raw, 20, 3, [10, 30], 3));
      await stitcher.finish();
      return readFileSync(out);
    };
    expect((await write('a.png')).equals(await write('b.png'))).toBe(true);
  });

  it('refuses a tile of another width or colour type', async () => {
    const stitcher = new PngStitcher(join(dir, 'mixed.png'), 4);
    await stitcher.add(tileOf(pixels(4, 2, 3), 4, 3, [0, 2], 0));
    await expect(stitcher.add(tileOf(pixels(5, 2, 3), 5, 3, [0, 2], 0))).rejects.toThrow(/wide/u);
    await expect(stitcher.add(tileOf(pixels(4, 2, 4), 4, 4, [0, 2], 0))).rejects.toThrow(
      /colour type/u,
    );
    stitcher.abort();
  });

  it('refuses bytes that are not a PNG', () => {
    expect(() => readPngTile(Buffer.from('not a png'))).toThrow(/not a PNG/u);
  });
});

describe('band height', () => {
  it('keeps every band within the pixel cap and on whole device rows', () => {
    for (const [width, scale] of [
      [1440, 2],
      [1440, 1],
      [1440, 1.5],
      [1280, 3],
      [390, 2.25],
    ] as const) {
      const band = bandHeight(width, scale, MAX_CAPTURE_PIXELS);
      expect(Math.round(width * scale) * band * scale).toBeLessThanOrEqual(MAX_CAPTURE_PIXELS);
      expect(Number.isInteger(band * scale)).toBe(true);
      expect(band).toBeGreaterThan(0);
    }
    // 1440 px at scale 2 is the documented case: 4096 CSS px per band.
    expect(bandHeight(1440, 2, MAX_CAPTURE_PIXELS)).toBe(4096);
  });

  it('aligns fractional scales and refuses one it cannot align', () => {
    expect(bandUnit(2)).toBe(1);
    expect(bandUnit(1.5)).toBe(2);
    expect(bandUnit(2.25)).toBe(4);
    expect(bandUnit(1.0001234)).toBeUndefined();
    expect(() => bandHeight(1440, 1.0001234, MAX_CAPTURE_PIXELS)).toThrow(/scale/u);
  });
});
