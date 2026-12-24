import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeRoom } from '../../src/canvas/image/edit.js';
import {
  cropImageCommands,
  cropLayout,
  IMAGE_LIMITS,
  imageSvg,
  insertImageCommands,
  probeImage,
  resolveImage,
} from '../../src/canvas/image/index.js';
import {
  applyCommands,
  type Command,
  type DesignDocument,
  validateDesign,
} from '../../src/design/index.js';

const applied = (doc: DesignDocument, commands: Command[]) => {
  const result = applyCommands(doc, commands);
  if (!result.ok) throw new Error(result.message);
  return result.document;
};
const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)),
  );
const be = (n: number, size: number) =>
  Array.from({ length: size }, (_, i) => (n >>> (8 * (size - 1 - i))) & 255);
const le = (n: number, size: number) => be(n, size).reverse();
const chunk = (type: string, data: number[]) => [
  ...be(data.length, 4),
  ...bytes(type),
  ...data,
  0,
  0,
  0,
  0,
];
const png = (w: number, h: number, extra: number[] = []) =>
  bytes(
    [0x89],
    'PNG\r\n\x1a\n',
    chunk('IHDR', [...be(w, 4), ...be(h, 4), 8, 2, 0, 0, 0]),
    extra,
    chunk('IDAT', [0]),
    chunk('IEND', []),
  );
const jpeg = (w: number, h: number, exif?: number) =>
  bytes(
    [0xff, 0xd8],
    exif === undefined
      ? []
      : [
          0xff,
          0xe1,
          ...be(34, 2),
          ...bytes('Exif\0\0MM'),
          0,
          42,
          ...be(8, 4),
          0,
          1,
          1,
          0x12,
          0,
          3,
          ...be(1, 4),
          0,
          exif,
          0,
          0,
          ...be(0, 4),
        ],
    [0xff, 0xc0, 0, 11, 8, ...be(h, 2), ...be(w, 2), 1, 1, 0x11, 0],
    [0xff, 0xd9],
  );
const riff = (...chunks: number[][]) => {
  const body = chunks.flat();
  return bytes('RIFF', le(body.length + 4, 4), 'WEBP', body);
};
const webpChunk = (type: string, data: number[]) => [
  ...bytes(type),
  ...le(data.length, 4),
  ...data,
  ...(data.length % 2 ? [0] : []),
];
const vp8 = (w: number, h: number) =>
  webpChunk('VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, ...le(w, 2), ...le(h, 2)]);
const vp8l = (w: number, h: number) =>
  webpChunk('VP8L', [0x2f, ...le(w - 1 + (h - 1) * 0x4000, 4), 0]);
const vp8x = (w: number, h: number, flags = 0) =>
  webpChunk('VP8X', [flags, 0, 0, 0, ...le(w - 1, 3), ...le(h - 1, 3)]);

describe('probe', () => {
  it('reads the size of each format from its headers', () => {
    const size = (b: Uint8Array) => probeImage(b);
    for (const file of [
      png(300, 200),
      jpeg(300, 200),
      riff(vp8(300, 200)),
      riff(vp8l(300, 200)),
      riff(vp8x(300, 200), vp8(300, 200)),
    ])
      expect(size(file)).toMatchObject({ ok: true, width: 300, height: 200 });
    // Turned on its side by its EXIF orientation.
    expect(size(jpeg(300, 200, 6))).toMatchObject({ width: 200, height: 300 });
    expect(size(jpeg(300, 200, 3))).toMatchObject({ width: 300, height: 200 });
  });

  it('refuses what is too large, animated, truncated or lying', () => {
    const code = (b: Uint8Array) => {
      const r = probeImage(b);
      return r.ok ? 'ok' : r.code;
    };
    expect(code(png(IMAGE_LIMITS.side + 1, 1))).toBe('IMAGE_DIMENSIONS');
    expect(code(png(9000, 9000))).toBe('IMAGE_DIMENSIONS');
    expect(code(png(0, 5))).toBe('IMAGE_CORRUPT');
    expect(code(new Uint8Array(IMAGE_LIMITS.bytes + 1))).toBe('IMAGE_TOO_LARGE');
    expect(code(bytes('GIF89a'))).toBe('IMAGE_TYPE');
    expect(code(png(5, 5, chunk('acTL', [0, 0, 0, 2, 0, 0, 0, 0])))).toBe('IMAGE_ANIMATED');
    expect(code(riff(vp8x(5, 5, 2)))).toBe('IMAGE_ANIMATED');
    expect(code(riff(vp8x(5, 5), vp8(50, 50)))).toBe('IMAGE_CORRUPT');
    for (const whole of [png(5, 5), jpeg(5, 5), riff(vp8(5, 5))])
      expect(code(whole.slice(0, 14))).toBe('IMAGE_CORRUPT');
  });
});

describe('image layers', () => {
  const empty: DesignDocument = {
    format: 'akdesign',
    version: 1,
    id: 'd',
    children: [],
    nodes: {},
  };
  const file = readFileSync('fixtures/canvas/image/quadrants.png');
  const inserted = () => {
    const result = insertImageCommands(empty, file, {
      id: 'i',
      x: 0,
      y: 0,
      width: 80,
      alt: '<a"b>',
    });
    if (!result.ok) throw new Error(result.message);
    return applied(empty, result.commands);
  };

  it('keeps proportions, adds the bytes once and crops without touching them', () => {
    const doc = inserted();
    expect(validateDesign(doc)).toEqual([]);
    expect(doc.nodes.i).toMatchObject({ width: 80, height: 80 });
    const second = insertImageCommands(doc, file, { x: 0, y: 0 });
    expect(second.ok && second.commands.map((c) => c.type)).toEqual(['insert']);
    const cropped = cropImageCommands(doc, 'i', {
      crop: { x: 0.5, y: -1, width: 9, height: 0 },
      fit: 'contain',
    });
    if (!cropped.ok) throw new Error(cropped.message);
    const next = applied(doc, cropped.commands);
    expect(next.nodes.i).toMatchObject({
      crop: { x: 0.5, y: 0, width: 0.5, height: 0.125 },
      fit: 'contain',
    });
    expect(next.assets).toEqual(doc.assets);
    const whole = cropImageCommands(next, 'i', { crop: null });
    expect(whole.ok && applied(next, whole.commands).nodes.i).not.toHaveProperty('crop');
  });

  it('fits the cropped part', () => {
    const natural = { width: 200, height: 100 };
    const box = { width: 100, height: 100 };
    expect(cropLayout(natural, box).source).toEqual({ x: 50, y: 0, width: 100, height: 100 });
    expect(cropLayout(natural, box, undefined, 'contain').target).toEqual({
      x: 0,
      y: 25,
      width: 100,
      height: 50,
    });
    expect(
      cropLayout(natural, box, { x: 0, y: 0, width: 0.5, height: 1 }, 'fill').source.width,
    ).toBe(100);
  });

  it('draws the picture, escapes its description and shows a box when bytes lie', () => {
    const doc = inserted() as any;
    const drawn = imageSvg(doc, doc.nodes.i, { width: 80, height: 80 }, { idPrefix: 'k' });
    expect(drawn?.body).toContain('href="data:image/png;base64,');
    expect(drawn?.body).not.toContain('<a');
    const id = doc.nodes.i.asset;
    const broken = { ...doc, assets: { [id]: { ...doc.assets[id], sha256: '0'.repeat(64) } } };
    expect(resolveImage(broken, broken.nodes.i)).toMatchObject({
      ok: false,
      code: 'IMAGE_MISMATCH',
    });
    expect(
      imageSvg(broken, broken.nodes.i, { width: 8, height: 8 }, { idPrefix: 'k' })?.body,
    ).not.toContain('data:');
  });
});

describe('pictures nothing shows any more', () => {
  /** A picture of 12 MiB: a small one with a long text chunk after its header. */
  const big = (mark: number) => {
    const small = png(4, 4);
    const header = 8 + 25;
    const text = 12 * 1024 * 1024;
    const file = new Uint8Array(small.length + 12 + text).fill(mark);
    file.set(small.subarray(0, header));
    file.set([...be(text, 4), ...bytes('tEXt')], header);
    file.set(small.subarray(header), header + 12 + text);
    return file;
  };
  const empty: DesignDocument = {
    format: 'akdesign',
    version: 1,
    id: 'd',
    children: [],
    nodes: {},
  };

  it('take no room, and leave in the same batch when room is needed', () => {
    let doc = empty;
    for (const [id, mark] of [
      ['a', 1],
      ['b', 2],
    ] as const) {
      const added = insertImageCommands(doc, big(mark), { id, x: 0, y: 0 });
      if (!added.ok) throw new Error(added.message);
      // Deleted as an older build did it: the layer goes and its bytes stay.
      doc = applied(applied(doc, added.commands), [{ type: 'delete', id }]);
    }
    const third = insertImageCommands(doc, big(3), { id: 'c', x: 0, y: 0 });
    if (!third.ok) throw new Error(third.message);
    const batch = makeRoom(doc, third.commands);
    expect(Object.keys(applied(doc, batch).assets ?? {})).toHaveLength(1);
  }, 120_000);
});
