import { readPngTile } from '../../../src/export/png-stitch.js';

/** Decodes an 8-bit RGB or RGBA PNG to its raw pixels, for comparing images in tests. */
export function pngPixels(bytes: Buffer): { width: number; height: number; pixels: Buffer } {
  const tile = readPngTile(bytes);
  const bpp = tile.colorType === 6 ? 4 : 3;
  const length = tile.width * bpp;
  const pixels = Buffer.alloc(length * tile.height);
  for (let r = 0; r < tile.height; r += 1) {
    const filter = tile.scanlines[r * (length + 1)] as number;
    const source = r * (length + 1) + 1;
    for (let i = 0; i < length; i += 1) {
      const a = i >= bpp ? (pixels[r * length + i - bpp] as number) : 0;
      const b = r > 0 ? (pixels[(r - 1) * length + i] as number) : 0;
      const c = r > 0 && i >= bpp ? (pixels[(r - 1) * length + i - bpp] as number) : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      const predictor = [0, a, b, (a + b) >>> 1, paeth][filter] as number;
      pixels[r * length + i] = ((tile.scanlines[source + i] as number) + predictor) & 0xff;
    }
  }
  return { width: tile.width, height: tile.height, pixels };
}
