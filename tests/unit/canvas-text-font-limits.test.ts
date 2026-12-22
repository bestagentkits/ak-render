import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { documentFonts, FONT_LIMITS, fontFaceFromBytes } from '../../src/canvas/text/index.js';
import { nodeDecompressors } from '../../src/canvas/text/node-fonts.js';
import { sha256Bytes } from '../../src/spec/sha256.js';

const u16 = (...values: number[]): Buffer => {
  const out = Buffer.alloc(values.length * 2);
  values.forEach((v, i) => {
    out.writeUInt16BE(v & 0xffff, i * 2);
  });
  return out;
};
const u32 = (...values: number[]): Buffer => {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => {
    out.writeUInt32BE(v >>> 0, i * 4);
  });
  return out;
};

function sfnt(list: Array<[string, Buffer]>): Buffer {
  let offset = 12 + list.length * 16;
  const records = list.map(([tag, data]) => {
    const record = Buffer.concat([Buffer.from(tag), u32(0, offset, data.length)]);
    offset += data.length;
    return record;
  });
  return Buffer.concat([
    u32(0x00010000),
    u16(list.length, 0, 0, 0),
    ...records,
    ...list.map(([, data]) => data),
  ]);
}

/** A variable face with these glyph records and variation data, one weight axis. */
function variableFont(
  glyphs: Buffer[],
  variation: (glyph: number) => Buffer,
  shared?: { loca: number[]; glyf: Buffer; lightest: number },
): Buffer {
  const offsets = (parts: Buffer[]) => {
    let at = 0;
    return u32(0, ...parts.map((part) => (at += part.length)));
  };
  const data = glyphs.map((_, g) => variation(g));
  const head = Buffer.alloc(54);
  head.writeUInt16BE(1000, 18);
  head.writeInt16BE(-200, 38);
  head.writeInt16BE(900, 42);
  head.writeInt16BE(1, 50);
  const hhea = Buffer.alloc(36);
  hhea.writeInt16BE(800, 4);
  hhea.writeInt16BE(-200, 6);
  hhea.writeUInt16BE(1, 34);
  const gvar = Buffer.concat([
    u32(0x00010000),
    u16(1, 0),
    u32(0),
    u16(glyphs.length, 1),
    u32(20 + (glyphs.length + 1) * 4),
    offsets(data),
    ...data,
  ]);
  const fvar = Buffer.concat([
    u32(0x00010000),
    u16(16, 2, 1, 20, 0, 8),
    Buffer.from('wght'),
    u32((shared?.lightest ?? 400) << 16, 400 << 16, 900 << 16),
    u16(0, 256),
  ]);
  return sfnt([
    ['cmap', Buffer.concat([u16(0, 1, 3, 10), u32(12), u16(12, 0), u32(28, 0, 1, 0x61, 0x61, 1)])],
    ['head', head],
    ['hhea', hhea],
    ['hmtx', u16(500, 0)],
    ['maxp', Buffer.concat([u32(0x00005000), u16(glyphs.length)])],
    ['loca', shared ? u32(...shared.loca) : offsets(glyphs)],
    ['glyf', shared?.glyf ?? Buffer.concat(glyphs)],
    ['fvar', fvar],
    ['gvar', gvar],
    ['HVAR', Buffer.concat([u32(0x00010000, 20, 0, 0, 0), u16(1), u32(8), u16(0, 1, 0)])],
  ]);
}

/** A composite of `parts` copies of glyph 0, each with these flags and arguments. */
const composite = (parts: number, flags: number, extra: number[] = []): Buffer =>
  Buffer.concat([
    u16(-1, 0, 0, 500, 700),
    ...Array.from({ length: parts }, (_, i) =>
      u16(flags | (i < parts - 1 ? 0x20 : 0), 0, 0, 0, ...extra),
    ),
  ]);
/** One contour of `points` points, all flagged on the curve with byte steps. */
const simple = (points: number): Buffer =>
  Buffer.concat([u16(1, 0, 0, 500, 700, points - 1, 0), Buffer.alloc(points * 3 + (points % 2))]);

/** Loads `bytes` in a process with a 256 MB heap: whether it estimated, and the ink. */
async function inSmallHeap(bytes: Buffer): Promise<unknown> {
  const bundle = await build({
    stdin: {
      contents: `
        import { readFileSync } from 'node:fs';
        import { fontFaceFromBytes } from './fonts.ts';
        import { nodeDecompressors } from './node-fonts.ts';
        const face = fontFaceFromBytes('Mine', readFileSync(process.argv[2]), nodeDecompressors);
        process.stdout.write(JSON.stringify([face.inkEstimated, face.ink(900)]));
      `,
      resolveDir: 'src/canvas/text',
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  });
  const dir = mkdtempSync(join(tmpdir(), 'canvas-font-'));
  try {
    writeFileSync(join(dir, 'child.mjs'), bundle.outputFiles[0]?.text ?? '');
    writeFileSync(join(dir, 'font.ttf'), bytes);
    const out = execFileSync(
      process.execPath,
      ['--max-old-space-size=256', join(dir, 'child.mjs'), join(dir, 'font.ttf')],
      { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return JSON.parse(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * `count` composite glyphs that are all one block of `parts` records: the offsets
 * in `loca` go back and forth over it, with an empty glyph on each way back.
 */
function sharedParts(count: number, parts: number, flags: number, extra: number[] = []): Buffer {
  const first = simple(4);
  const block = composite(parts, flags, extra);
  const loca = [0, first.length];
  for (let i = 0; i < count; i += 1) loca.push(first.length + block.length, first.length);
  loca.pop();
  const glyphs = Array.from({ length: loca.length - 1 }, () => first);
  return variableFont(glyphs, () => Buffer.alloc(0), {
    loca,
    glyf: Buffer.concat([first, block]),
    lightest: 100,
  });
}

const none = (): Buffer => Buffer.alloc(0);
const load = (bytes: Buffer) => fontFaceFromBytes('Mine', bytes, nodeDecompressors);
const ESTIMATE = { top: 1150, bottom: 450 };

describe('how far a variable face paints', () => {
  it('estimates, in little memory, what many parts under many tuples would cost', async () => {
    const tuples = 4095;
    const bytes = variableFont([none(), composite(100_000, 0x3)], (g) =>
      g === 0
        ? none()
        : Buffer.concat([
            u16(tuples, 4 + tuples * 6),
            ...Array.from({ length: tuples }, () => u16(0, 0x8000, 0x4000)),
          ]),
    );
    expect(await inSmallHeap(bytes)).toEqual([true, ESTIMATE]);
  }, 60_000);

  it.each([
    ['placed', 100_000, 0x3, []],
    ['turned', 100_000, 0x83, [0, 0x4000, 0xc000, 0]],
    // Few enough records to read, too many to walk at every weight.
    ['placed, walked at every weight', 10_000, 0x3, []],
    ['turned, walked at every weight', 10_000, 0x83, [0, 0x4000, 0xc000, 0]],
  ] as Array<[string, number, number, number[]]>)(
    'estimates, in little memory, many glyphs sharing one block of parts, %s',
    async (_, parts, flags, extra) => {
      const bytes = sharedParts(39, parts, flags, extra);
      expect(await inSmallHeap(bytes)).toEqual([true, ESTIMATE]);
    },
    60_000,
  );

  it('keeps a face with more outline than the budget, and says so', () => {
    const glyph = simple(100);
    // One tuple over every point and the four past them: runs of zero movements.
    const bytes = variableFont(
      Array.from({ length: 18_000 }, () => glyph),
      () =>
        Buffer.concat([u16(1, 10), u16(4, 0x8000, 0x4000), Buffer.from([0xbf, 0xbf, 0xbf, 0x8f])]),
    );
    expect(bytes.length).toBeLessThan(FONT_LIMITS.fileBytes);
    const face = load(bytes);
    expect(face.inkEstimated).toBe(true);
    expect(face.ink(900)).toEqual(ESTIMATE);
    const loaded = documentFonts(
      {
        assets: {
          f: {
            mime: 'font/ttf',
            sha256: sha256Bytes(bytes),
            size: bytes.length,
            data: bytes.toString('base64'),
            family: 'Mine',
            weight: 400,
            fontStyle: 'normal',
          },
        },
      } as never,
      nodeDecompressors,
    );
    expect(loaded.problems).toEqual([]);
    expect(loaded.faces).toHaveLength(1);
    expect(loaded.diagnostics.map((d) => d.code)).toEqual(['font-ink-estimated']);
  }, 60_000);

  it.each([
    ['placed by point numbers', 0x1, []],
    ['scaled with its offset', 0x80b, [0x2000]],
  ] as Array<[string, number, number[]]>)('estimates a part %s', (_, flags, extra) => {
    const face = load(variableFont([simple(4), composite(1, flags, extra)], none));
    expect(face.inkEstimated).toBe(true);
    expect(face.ink(900)).toEqual(ESTIMATE);
  });

  it.each([
    ['moved', 0x3, []],
    ['scaled', 0xb, [0x2000]],
    ['stretched', 0x83, [0x4000, 0, 0x2000, 0x4000]],
  ] as Array<[string, number, number[]]>)('measures a part %s', (_, flags, extra) => {
    const face = load(variableFont([simple(4), composite(1, flags, extra)], none));
    expect(face.inkEstimated).toBeUndefined();
    expect(face.ink(900)).toEqual({ top: 900, bottom: 200 });
  });

  it('gives a turned part the height its width turns into', () => {
    // A quarter turn: y comes from x, which the child has from 0 to 500.
    const turned = composite(1, 0x83, [0, 0x4000, 0xc000, 0]);
    const face = load(variableFont([simple(4), turned], none));
    expect(face.inkEstimated).toBeUndefined();
    expect(face.ink(900)).toEqual({ top: 900, bottom: 200 });
  });

  it('counts a turned part that hangs below the baseline', () => {
    // The other way round, the same width lies under the baseline.
    const turned = composite(1, 0x83, [0, 0xc000, 0x4000, 0]);
    const face = load(variableFont([simple(4), turned], none));
    expect(face.ink(900)).toEqual({ top: 900, bottom: 500 });
  });

  it('estimates parts that contain themselves instead of walking them forever', () => {
    const itself = Buffer.concat([
      u16(-1, 0, 0, 500, 700),
      ...Array.from({ length: 40 }, (_, i) => u16(0x3 | (i < 39 ? 0x20 : 0), 0, 0, 0)),
    ]);
    const started = performance.now();
    expect(load(variableFont([itself], none)).inkEstimated).toBe(true);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
