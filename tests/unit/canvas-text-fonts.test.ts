import { readFileSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { brotliCompressSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  canvasFontFaceCss,
  createFontRegistry,
  documentFonts,
  FONT_LIMITS,
  FontError,
  fontFaceFromBytes,
  layoutText,
} from '../../src/canvas/text/index.js';
import { nodeDecompressors } from '../../src/canvas/text/node-fonts.js';
import { sha256Bytes } from '../../src/spec/sha256.js';

const be = (...fields: Array<[number, number]>): Buffer => {
  const out = Buffer.alloc(fields.reduce((n, [size]) => n + size, 0));
  let at = 0;
  for (const [size, value] of fields) {
    out.writeIntBE(value > 0 && size === 2 && value > 0x7fff ? value - 0x10000 : value, at, size);
    at += size;
  }
  return out;
};

const at = (length: number, values: Record<number, number>): Buffer => {
  const out = Buffer.alloc(length);
  for (const [offset, value] of Object.entries(values)) out.writeInt16BE(value, Number(offset));
  return out;
};

/** A static face that maps `a` and `b` to advances of 500 and 600 units. */
function tables(fsType: number | undefined): Array<[string, Buffer]> {
  const cmap = Buffer.concat([
    be([2, 0], [2, 1], [2, 3], [2, 10], [4, 12]),
    be([2, 12], [2, 0], [4, 28], [4, 0], [4, 1], [4, 0x61], [4, 0x62], [4, 1]),
  ]);
  const list: Array<[string, Buffer]> = [
    ['cmap', cmap],
    ['head', at(54, { 18: 1000, 38: -200, 42: 900 })],
    ['hhea', at(36, { 4: 800, 6: -200, 34: 3 })],
    ['hmtx', be([2, 0], [2, 0], [2, 500], [2, 0], [2, 600], [2, 0])],
  ];
  if (fsType !== undefined) list.push(['OS/2', at(96, { 4: 400, 8: fsType })]);
  return list;
}

function sfnt(list: Array<[string, Buffer]>): Buffer {
  let offset = 12 + list.length * 16;
  const records = list.map(([tag, data]) => {
    const record = Buffer.concat([Buffer.from(tag), be([4, 0], [4, offset], [4, data.length])]);
    offset += data.length;
    return record;
  });
  return Buffer.concat([
    be([4, 0x00010000], [2, list.length], [6, 0]),
    ...records,
    ...list.map(([, d]) => d),
  ]);
}

function woff(list: Array<[string, Buffer]>, declared?: number): Buffer {
  let offset = 44 + list.length * 20;
  const stored = list.map(([, data]) => {
    const packed = deflateSync(data);
    return packed.length < data.length ? packed : data;
  });
  const records = list.map(([tag, data], i) => {
    const body = stored[i] as Buffer;
    const record = Buffer.concat([
      Buffer.from(tag),
      be([4, offset], [4, body.length], [4, declared ?? data.length], [4, 0]),
    ]);
    offset += body.length;
    return record;
  });
  const header = Buffer.alloc(44);
  header.write('wOFF');
  header.writeUInt16BE(list.length, 12);
  return Buffer.concat([header, ...records, ...stored]);
}

const face = (bytes: Uint8Array) => fontFaceFromBytes('Mine', bytes, nodeDecompressors);

describe('canvas local fonts', () => {
  it('reads TTF and WOFF the same way', () => {
    for (const bytes of [sfnt(tables(0)), woff(tables(0))]) {
      const f = face(bytes);
      expect([f.advance(0x61, 400), f.advance(0x62, 400), f.advance(0x63, 400)]).toEqual([
        500,
        600,
        undefined,
      ]);
      expect([f.ascender, f.descender, f.ink(400)]).toEqual([800, 200, { top: 900, bottom: 200 }]);
    }
  });

  it.each([
    [0x0000, true, true, undefined],
    [0x0002, false, false, 'restricted'],
    [0x0004, false, true, 'preview-print'],
    [0x0008, true, true, undefined],
    [0x0100, true, true, undefined],
    [0x0200, false, false, 'bitmap-only'],
    [0x000a, false, false, 'restricted'],
    [undefined, false, false, 'no-os2'],
  ])('applies fsType %s', (fsType, editable, print, reason) => {
    const rights = face(sfnt(tables(fsType))).rights;
    expect(rights).toEqual({
      editable,
      print,
      noSubsetting: fsType === 0x0100,
      ...(reason ? { reason } : {}),
    });
    const layout = layoutText(
      { text: 'ab', textStyle: { fontFamily: 'Mine' } },
      {},
      createFontRegistry([face(sfnt(tables(fsType)))]),
    );
    expect(layout.diagnostics.some((d) => d.code === 'font-embedding-restricted')).toBe(!editable);
    expect(layout.lines[0]?.fragments[0]?.style.family).toBe('Mine');
  });

  it('parses every bundled WOFF2 and agrees with the generated metrics', () => {
    const bytes = readFileSync(new URL('../../assets/fonts/geist/latin.woff2', import.meta.url));
    const local = face(bytes);
    const bundled = createFontRegistry().resolve('AK Geist', 700, false).face;
    for (const char of 'AVaiw09 ') {
      const cp = char.codePointAt(0) as number;
      expect(local.advance(cp, 700)).toBe(bundled.advance(cp, 700));
    }
    expect(local.rights.editable).toBe(true);
  });

  it('applies the weight-dependent glyph swaps a browser applies', () => {
    const bytes = readFileSync(new URL('../../assets/fonts/fraunces/latin.woff2', import.meta.url));
    const bundled = createFontRegistry().resolve('AK Fraunces', 100, false).face;
    // Measured in Chromium 159: `rvrn` draws another `n`, 17 units wider than the mapped glyph.
    for (const f of [face(bytes), bundled]) expect(f.advance(0x6e, 100)).toBeCloseTo(1160, 0);
  });

  it('refuses hostile font files with a FontError, before allocating', () => {
    const good = sfnt(tables(0));
    const bomb = woff([['head', Buffer.alloc(1 << 20)]], FONT_LIMITS.tableBytes + 1);
    const liar = woff(tables(0), 4);
    const woff2 = Buffer.alloc(64);
    woff2.write('wOF2');
    woff2.writeUInt16BE(1, 12);
    woff2.writeUInt32BE(16, 20);
    woff2.set([0x01, 0x04], 48);
    brotliCompressSync(Buffer.alloc(1 << 20)).copy(woff2, 50, 0, 14);
    const groups = tables(0);
    (groups[0] as [string, Buffer])[1].writeUInt32BE(0x10ffff, 12 + 16 + 4);
    (groups[0] as [string, Buffer])[1].writeUInt32BE(0, 12 + 16);
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.from('not a font at all, just text that is long enough to pass'),
      good.subarray(0, 60),
      good.subarray(0, good.length - 40),
      bomb,
      liar,
      woff2,
      sfnt(groups),
      sfnt(tables(0).filter(([tag]) => tag !== 'cmap')),
      Buffer.alloc(FONT_LIMITS.fileBytes + 1),
    ])
      expect(() => face(bytes)).toThrow(FontError);
  });

  it('registers font assets under their family, weights and style', () => {
    const bytes = sfnt(tables(0));
    const asset = {
      mime: 'font/ttf',
      sha256: sha256Bytes(bytes),
      size: bytes.length,
      data: bytes.toString('base64'),
      name: 'Display name only',
      family: 'Mine',
      weight: 400,
      fontStyle: 'normal',
    };
    const doc = {
      assets: {
        a: asset,
        b: { ...asset, weight: [600, 800], fontStyle: 'italic' },
        c: { ...asset, sha256: '0'.repeat(64) },
        d: { ...asset, name: undefined, family: 'Khác' },
      },
    };
    const loaded = documentFonts(doc as never, nodeDecompressors);
    expect(loaded.faces.map((f) => [f.family, f.weightMin, f.weightMax, f.italic])).toEqual([
      ['Mine', 400, 400, false],
      ['Mine', 600, 800, true],
      ['Khác', 400, 400, false],
    ]);
    expect(new Set(loaded.faces.map((f) => f.id)).size).toBe(3);
    expect(loaded.problems.map((p) => p.asset)).toEqual(['c']);
    // The file is one upright regular face, so only `b` says something else.
    expect(loaded.diagnostics.map((d) => [d.asset, d.code])).toEqual([['b', 'font-face-mismatch']]);
    const registry = createFontRegistry(loaded.faces);
    expect(registry.resolve('Mine', 700, true).face.weightMin).toBe(600);
    expect(registry.resolve('Display name only', 400, false).substitution?.reason).toBe(
      'missing-family',
    );
    expect(registry.resolve('mine', 400, false).substitution?.reason).toBe('missing-family');
  });

  it('declares the code points each bundled subset covers', () => {
    const css = canvasFontFaceCss(['AK Geist', 'Unknown']);
    expect(css.match(/@font-face/g)).toHaveLength(2);
    expect(css).toContain('U+1ea0-1ef9');
  });
});

/** A WOFF2 holding the tables as they are. */
function woff2Of(list: Array<[string, Buffer]>): Buffer {
  const base128 = (value: number): number[] => {
    const out = [value & 0x7f];
    for (let v = Math.floor(value / 128); v > 0; v = Math.floor(v / 128))
      out.unshift((v & 0x7f) | 0x80);
    return out;
  };
  const directory = list.flatMap(([tag, data]) => [
    63,
    ...Buffer.from(tag),
    ...base128(data.length),
  ]);
  const body = brotliCompressSync(Buffer.concat(list.map(([, d]) => d)));
  const header = Buffer.alloc(48);
  header.write('wOF2');
  header.writeUInt16BE(list.length, 12);
  header.writeUInt32BE(body.length, 20);
  return Buffer.concat([header, Buffer.from(directory), body]);
}

const docOf = (fonts: Buffer[]) =>
  ({
    assets: Object.fromEntries(
      fonts.map((bytes, i) => [
        `f${i}`,
        {
          mime: 'font/woff2',
          sha256: sha256Bytes(bytes),
          size: bytes.length,
          data: bytes.toString('base64'),
          family: `Mine ${i}`,
          weight: 400,
          fontStyle: 'normal',
        },
      ]),
    ),
  }) as never;

const collect = (): void => {
  setFlagsFromString('--expose-gc');
  (runInNewContext('gc') as () => void)();
};

describe('canvas local font limits', () => {
  it('frees the decompressed stream and stops at a total budget', () => {
    const fonts = Array.from({ length: 7 }, (_, i) =>
      woff2Of([...tables(0), ['zzzz', Buffer.alloc((31 << 20) + i)]]),
    );
    collect();
    const before = process.memoryUsage().arrayBuffers;
    const loaded = documentFonts(docOf(fonts), nodeDecompressors);
    collect();
    collect();
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(40 << 20);
    expect(loaded.faces.length).toBeGreaterThan(0);
    expect(loaded.faces.length).toBeLessThan(7);
    expect(loaded.faces.length + loaded.problems.length).toBe(7);
    expect(loaded.problems[0]?.message).toContain('budget');
  }, 60_000);

  it('limits how many faces a design loads', () => {
    const fonts = Array.from({ length: 70 }, (_, i) =>
      woff2Of([...tables(0), ['zzzz', Buffer.alloc(i + 1)]]),
    );
    const loaded = documentFonts(docOf(fonts), nodeDecompressors);
    expect([loaded.faces.length, loaded.problems.length]).toEqual([64, 6]);
  });

  it('refuses truncated tables while parsing, not while setting text', () => {
    const shortHmtx = tables(0);
    (shortHmtx[2] as [string, Buffer])[1].writeUInt16BE(1000, 34);
    const fvar = Buffer.concat([
      be([4, 0x00010000], [2, 16], [2, 2], [2, 1], [2, 20], [2, 0], [2, 8]),
      Buffer.from('wght'),
      be([4, 400 << 16], [4, 400 << 16], [4, 900 << 16], [2, 0], [2, 256]),
    ]);
    const hvar = be([4, 0x00010000], [4, 5000], [4, 0], [4, 0], [4, 0]);
    const badStore: Array<[string, Buffer]> = [...tables(0), ['fvar', fvar], ['HVAR', hvar]];
    for (const list of [shortHmtx, badStore]) expect(() => face(sfnt(list))).toThrow(FontError);
  });

  it('charges every coverage range and refuses inverted ones quickly', () => {
    const subtables = 19_000;
    const ranges = 65_535;
    // One feature variation whose `rvrn` lookup repeats one coverage of empty ranges.
    const header = be([2, 1], [2, 1], [2, 0], [2, 14], [2, 28], [4, 0]);
    const features = Buffer.concat([be([2, 1]), Buffer.from('rvrn'), be([2, 8], [2, 0], [2, 0])]);
    const variations = Buffer.concat([
      be([2, 1], [2, 0], [4, 1], [4, 16], [4, 18]),
      be([2, 0]),
      be([2, 1], [2, 0], [2, 1], [2, 0], [4, 12], [2, 1], [2, 1], [2, 0]),
    ]);
    const lookupList = be([2, 1], [2, 4]);
    const lookup = Buffer.alloc(6 + subtables * 2);
    lookup.writeUInt16BE(1, 0);
    lookup.writeUInt16BE(subtables, 4);
    const single = lookup.length;
    for (let i = 0; i < subtables; i += 1) lookup.writeUInt16BE(single, 6 + i * 2);
    const coverage = Buffer.alloc(4 + ranges * 6);
    coverage.writeUInt16BE(2, 0);
    coverage.writeUInt16BE(ranges, 2);
    for (let i = 0; i < ranges; i += 1) coverage.writeUInt16BE(1, 4 + i * 6);
    const body = [features, lookupList, lookup, be([2, 1], [2, 6], [2, 0]), coverage];
    header.writeUInt16BE(14 + features.length, 8);
    header.writeUInt32BE(14 + body.reduce((n, b) => n + b.length, 0), 10);
    const gsub = Buffer.concat([header.subarray(0, 14), ...body, variations]);
    const bytes = sfnt([...tables(0), ['GSUB', gsub]]);
    const started = performance.now();
    expect(() => face(bytes)).toThrow(FontError);
    expect(performance.now() - started).toBeLessThan(100);
  });
});
