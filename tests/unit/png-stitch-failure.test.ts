import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ExportError } from '../../src/export/export-errors.js';
import {
  type BandProgress,
  type CapturePage,
  capturePng,
  pngTimeoutMessage,
} from '../../src/export/page-export.js';
import { PngStitcher, readPngTile, type StitchIo } from '../../src/export/png-stitch.js';

const dir = mkdtempSync(join(tmpdir(), 'ak-render-png-stitch-failure-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Staged files left behind; their names are random. */
const stagedFiles = () => readdirSync(dir).filter((name) => name.endsWith('.partial'));

/** Unhandled rejections seen while a test runs; each test expects none. */
let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
beforeEach(() => {
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
});

/** Noise pixels: deflate cannot shrink them, so every tile is many stream chunks. */
function noise(length: number, seed: number): Buffer {
  const out = Buffer.alloc(length);
  let s = seed;
  for (let i = 0; i < length; i += 1) {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    out[i] = s >> 16;
  }
  return out;
}

/** An RGBA PNG of noise, every row with filter None. */
function noisePng(width: number, height: number, seed: number): Buffer {
  const stride = width * 4 + 1;
  const scanlines = noise(stride * height, seed);
  for (let r = 0; r < height; r += 1) scanlines[r * stride] = 0;
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Real file calls that fail with ENOSPC once `budget` bytes are written, like a full disk. */
function fullDisk(budget: number) {
  const state = { written: 0, failures: 0, closes: new Map<number, number>() };
  const io: StitchIo = {
    write(fd, data, offset = 0, length = data.length, position) {
      if (state.written + length > budget) {
        state.failures += 1;
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), {
          code: 'ENOSPC',
          errno: -28,
          syscall: 'write',
        });
      }
      state.written += length;
      return writeSync(fd, data, offset, length, position ?? null);
    },
    close(fd) {
      state.closes.set(fd, (state.closes.get(fd) ?? 0) + 1);
      closeSync(fd);
    },
  };
  return { io, state };
}

/** A page `width` × `height` CSS px whose screenshots are noise PNGs of the clipped size. */
function fakePage(width: number, height: number): CapturePage {
  return {
    evaluate: (async () => ({ width, height })) as CapturePage['evaluate'],
    async screenshot(options) {
      const clip = options.clip ?? { x: 0, y: 0, width, height };
      return noisePng(clip.width, clip.height, clip.y + 1);
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('PNG stitching when a write fails', () => {
  it('a full disk mid-stream is write-failed: no crash, no hang, no .partial left', async () => {
    const out = join(dir, 'full-disk.png');
    const { io, state } = fullDisk(200_000);
    // 400 × 1200 at scale 1 in bands of 300 rows: four noise tiles of 480 kB each.
    const progress: BandProgress = { bands: 0, captured: 0, startedAt: Date.now() };
    const error = await capturePng(fakePage(400, 1200), {
      out,
      scale: 1,
      maxPixels: 400 * 300,
      remaining: () => 10_000,
      progress,
      io,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ExportError);
    expect((error as ExportError).code).toBe('write-failed');
    expect((error as ExportError).message).toMatch(/ENOSPC/u);
    expect(state.failures).toBe(1);
    expect(progress.bands).toBe(4);
    expect(progress.captured).toBe(0);
    expect(stagedFiles()).toEqual([]);
    expect(existsSync(out)).toBe(false);
    expect([...state.closes.values()]).toEqual([1]);
    await tick();
    expect(unhandled).toEqual([]);
  });

  it('a browser that closes while a band is stitched fails the capture, not the process', async () => {
    const out = join(dir, 'closed.png');
    const page = fakePage(400, 1200);
    let shots = 0;
    const closing: CapturePage = {
      ...page,
      screenshot: (options) => {
        shots += 1;
        // Rejects at once, long before the first band is on disk.
        return shots === 1 ? page.screenshot(options) : Promise.reject(new Error('page closed'));
      },
    };
    await expect(
      capturePng(closing, {
        out,
        scale: 1,
        maxPixels: 400 * 300,
        remaining: () => 10_000,
      }),
    ).rejects.toThrow('page closed');
    expect(shots).toBe(2);
    expect(existsSync(`${out}.partial`)).toBe(false);
    expect(existsSync(out)).toBe(false);
    await tick();
    expect(unhandled).toEqual([]);
  });

  it('add() rejects instead of waiting for a drain that never comes', async () => {
    const out = join(dir, 'drain.png');
    const { io } = fullDisk(50_000);
    const stitcher = new PngStitcher(out, 400, io);
    const tile = {
      width: 400,
      height: 300,
      colorType: 6,
      scanlines: noise((400 * 4 + 1) * 300, 3),
    };
    for (let r = 0; r < 300; r += 1) tile.scanlines[r * (400 * 4 + 1)] = 0;
    // 480 kB is far past the stream's buffer, so add() waits for a drain.
    await expect(stitcher.add(tile)).rejects.toThrow(/ENOSPC/u);
    await expect(stitcher.finish()).rejects.toThrow(/ENOSPC/u);
    stitcher.abort();
    await tick();
    expect(unhandled).toEqual([]);
  });

  it('a write that fails between two add() calls is not an unhandled rejection', async () => {
    const out = join(dir, 'between.png');
    const { io, state } = fullDisk(20_000);
    const stitcher = new PngStitcher(out, 40, io);
    // Small tiles stay under the stream's buffer, so add() returns before deflate writes.
    for (let i = 0; i < 50 && state.failures === 0; i += 1) {
      const scanlines = noise((40 * 4 + 1) * 40, i + 1);
      for (let r = 0; r < 40; r += 1) scanlines[r * (40 * 4 + 1)] = 0;
      await stitcher.add({ width: 40, height: 40, colorType: 6, scanlines });
      await tick();
    }
    expect(state.failures).toBe(1);
    await tick();
    expect(unhandled).toEqual([]);
    const scanlines = Buffer.alloc((40 * 4 + 1) * 40);
    await expect(stitcher.add({ width: 40, height: 40, colorType: 6, scanlines })).rejects.toThrow(
      /ENOSPC/u,
    );
    await expect(stitcher.finish()).rejects.toThrow(/ENOSPC/u);
    stitcher.abort();
    expect([...state.closes.values()]).toEqual([1]);
  });
});

/**
 * Real file calls where each write stores at most `perCall` bytes, and nothing
 * at all once `budget` bytes are in the file: the short writes a full disk or
 * a file size limit gives, where write(2) reports no error.
 */
function shortWrites(perCall: number, budget = Number.POSITIVE_INFINITY) {
  const state = { written: 0, calls: 0, zeroes: 0 };
  const io: StitchIo = {
    write(fd, data, offset = 0, length = data.length, position) {
      state.calls += 1;
      const room = position === undefined ? budget - state.written : length;
      const take = Math.max(0, Math.min(length, perCall, room));
      if (take === 0) {
        state.zeroes += 1;
        return 0;
      }
      if (position === undefined) state.written += take;
      return writeSync(fd, data, offset, take, position ?? null);
    },
    close: closeSync,
  };
  return { io, state };
}

const captureOptions = (out: string, io?: StitchIo) => ({
  out,
  scale: 1,
  maxPixels: 40 * 30,
  remaining: () => 10_000,
  ...(io === undefined ? {} : { io }),
});

describe('PNG stitching when a write is short', () => {
  it('a writer that stores a few bytes per call still gives the same PNG, byte for byte', async () => {
    const whole = join(dir, 'whole.png');
    const pieces = join(dir, 'pieces.png');
    await capturePng(fakePage(40, 120), captureOptions(whole));
    const { io, state } = shortWrites(7);
    const result = await capturePng(fakePage(40, 120), captureOptions(pieces, io));
    const expected = readFileSync(whole);
    expect(result.tiles).toBe(4);
    expect(state.calls).toBeGreaterThan(expected.length / 7);
    expect(readFileSync(pieces).equals(expected)).toBe(true);
    expect(readPngTile(readFileSync(pieces)).height).toBe(120);
  });

  it('a write cut short in IEND, then a write that stores nothing, is write-failed', async () => {
    const reference = join(dir, 'reference.png');
    await capturePng(fakePage(40, 120), captureOptions(reference));
    const size = statSync(reference).size;
    const out = join(dir, 'cut-iend.png');
    // IEND is the last 12 bytes: the file fills up five bytes before its end.
    const { io, state } = shortWrites(Number.POSITIVE_INFINITY, size - 5);
    const error = await capturePng(fakePage(40, 120), captureOptions(out, io)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ExportError);
    expect((error as ExportError).code).toBe('write-failed');
    expect((error as ExportError).message).toMatch(/ENOSPC/u);
    expect(state.zeroes).toBe(1);
    expect(stagedFiles()).toEqual([]);
    expect(existsSync(out)).toBe(false);
    await tick();
    expect(unhandled).toEqual([]);
  });

  // `ulimit -f` with SIGXFSZ ignored gives short writes only on Linux, and the
  // child runs the TypeScript source, which needs Node's type transform (22.7+).
  const canLimit =
    process.platform === 'linux' &&
    process.allowedNodeEnvironmentFlags.has('--experimental-transform-types');
  it.skipIf(!canLimit)(
    'a real file size limit that cuts the last write is reported, not finished (Linux, Node 22.7+)',
    () => {
      // Two noise tiles one row high: deflate cannot shrink noise, so the file
      // size steps by 8 bytes per pixel of width. Pick a width whose file ends
      // 1 to 11 bytes past a 1024-byte block, so the limit falls inside IEND.
      const stitchModule = resolve('src/export/png-stitch.ts');
      const child = join(dir, 'ulimit-child.ts');
      writeFileSync(
        child,
        `const { PngStitcher } = await import(${JSON.stringify(stitchModule)});
const [out, width] = [process.argv[2], Number(process.argv[3])];
const stitcher = new PngStitcher(out, width);
try {
  for (let seed = 1; seed <= 2; seed += 1) {
    const scanlines = Buffer.alloc(width * 4 + 1);
    let s = seed;
    for (let i = 1; i < scanlines.length; i += 1) {
      s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
      scanlines[i] = s >> 16;
    }
    await stitcher.add({ width, height: 1, colorType: 6, scanlines });
  }
  await stitcher.finish();
  console.log('finished');
} catch (error) {
  stitcher.abort();
  console.log(\`failed: \${error.code}\`);
}
`,
      );
      const run = (out: string, width: number, limit?: number) =>
        spawnSync(
          'bash',
          [
            '-c',
            `trap '' XFSZ; ${limit === undefined ? '' : `ulimit -f ${limit};`} exec "$0" --experimental-transform-types --no-warnings "$@"`,
            process.execPath,
            child,
            out,
            String(width),
          ],
          { encoding: 'utf8' },
        );
      let width = 0;
      let size = 0;
      for (let candidate = 100; candidate < 400 && width === 0; candidate += 1) {
        const probe = join(dir, 'ulimit-probe.png');
        const result = run(probe, candidate);
        expect(result.stdout.trim(), result.stderr).toBe('finished');
        size = statSync(probe).size;
        if (size % 1024 >= 1 && size % 1024 <= 11) width = candidate;
      }
      expect(width).toBeGreaterThan(0);
      const out = join(dir, 'ulimit.png');
      const limited = run(out, width, Math.floor(size / 1024));
      expect(limited.stderr).toBe('');
      expect(limited.stdout.trim()).toBe('failed: EFBIG');
    },
    // Starts up to 129 Node processes in turn, which passes 5 s on a busy machine.
    60_000,
  );
});

describe('PNG stitching closes its file once', () => {
  it('abort() after a failed finish() does not close the descriptor again', async () => {
    const { io, state } = fullDisk(Number.POSITIVE_INFINITY);
    const stitcher = new PngStitcher(join(dir, 'empty.png'), 8, io);
    await expect(stitcher.finish()).rejects.toThrow(/no tiles/u);
    stitcher.abort();
    stitcher.abort();
    expect([...state.closes.values()]).toEqual([1]);
  });

  it('a failed rename after finish() closes once and leaves no .partial', async () => {
    const { io, state } = fullDisk(Number.POSITIVE_INFINITY);
    // A non-empty directory at the output path makes the final rename fail.
    const out = join(dir, 'occupied.png');
    mkdirSync(out);
    writeFileSync(join(out, 'keep'), 'x');
    const error = await capturePng(fakePage(40, 120), {
      out,
      scale: 1,
      maxPixels: 40 * 30,
      remaining: () => 10_000,
      io,
    }).catch((caught: unknown) => caught);
    expect((error as ExportError).code).toBe('write-failed');
    expect(stagedFiles()).toEqual([]);
    expect([...state.closes.values()]).toEqual([1]);
  });
});

describe('PNG timeout message', () => {
  const base = 'capturing did not finish within the 60000ms budget';

  it('names the --timeout a banded page needs, from the pace of the bands done', () => {
    // 6 s to load, then 16 of 32 bands in 54 s: about 114 s in all, 150 s with headroom.
    const message = pngTimeoutMessage(
      base,
      { bands: 32, captured: 16, startedAt: 6_000 },
      0,
      60_000,
    );
    expect(message).toBe(
      `${base}; the page is captured in 32 bands and 16 were done, so it needs about 150000ms: pass --timeout 150000, or lower --scale or use --format pdf`,
    );
  });

  it('names only the other remedies when the projection is past the limit', () => {
    const message = pngTimeoutMessage(base, { bands: 64, captured: 4, startedAt: 0 }, 0, 60_000);
    expect(message).toMatch(/past the 300000ms limit: lower --scale or use --format pdf$/u);
  });

  it('stays generic for a single capture or before any band is done', () => {
    for (const progress of [
      { bands: 1, captured: 0, startedAt: 0 },
      { bands: 8, captured: 0, startedAt: 0 },
    ]) {
      expect(pngTimeoutMessage(base, progress, 0, 60_000)).toBe(
        `${base}; raise --timeout (at most 300000), lower --scale or use --format pdf`,
      );
    }
  });
});

describe('PNG capture when a later band fails', () => {
  it('a screenshot that rejects while the previous band is stitched reaches the caller', async () => {
    const out = join(dir, 'band-rejects.png');
    const failure = new ExportError('timeout', 'the screenshot timed out');
    const page = fakePage(400, 1200);
    const shoot = page.screenshot.bind(page);
    // The second band is already rejected while add() waits for the first one to drain.
    page.screenshot = (options) =>
      (options.clip?.y ?? 0) === 0 ? shoot(options) : Promise.reject(failure);
    const io: StitchIo = { write: writeSync, close: closeSync };
    const stitcher = PngStitcher.prototype;
    const add = stitcher.add;
    stitcher.add = async function (tile) {
      await tick();
      return add.call(this, tile);
    };
    try {
      const error = await capturePng(page, {
        out,
        scale: 1,
        maxPixels: 400 * 300,
        remaining: () => 10_000,
        io,
      }).catch((caught: unknown) => caught);
      expect(error).toBe(failure);
    } finally {
      stitcher.add = add;
    }
    expect(stagedFiles()).toEqual([]);
    expect(existsSync(out)).toBe(false);
    await tick();
    expect(unhandled).toEqual([]);
  });
});
