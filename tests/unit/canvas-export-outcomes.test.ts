/** What a frame export says about each layer, and how it refuses or warns. */
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runExport } from '../../src/canvas/cli/export.js';
import { prepareFrame, type VisualFormat } from '../../src/canvas/io/export-frame.js';
import { frameHtml } from '../../src/canvas/io/export-html.js';
import { reportFrame } from '../../src/canvas/io/export-judge.js';
import { frameSvg } from '../../src/canvas/io/export-svg.js';
import type { DesignDocument } from '../../src/design/index.js';
import { board, fontAsset, parsed, text } from './canvas-export-fixtures.js';

const FORMATS: VisualFormat[] = ['svg', 'png', 'jpeg', 'pdf', 'html'];
const solid = (color: string) => [{ kind: 'solid', color }];
const box = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  type: 'shape',
  shape: 'rectangle',
  x: 10,
  y: 10,
  width: 40,
  height: 40,
  fills: solid('#2563eb'),
  ...more,
});
const stroke = (width: number, align = 'outside') => [
  { paint: { kind: 'solid', color: '#ff0000' }, width, align },
];
const shadow = (more: Record<string, unknown> = {}) => [
  { x: 0, y: 0, blur: 0, color: '#000000', ...more },
];

let folder: string;
let out: string;
let err: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'canvas-outcomes-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const at = (name: string) => join(folder, name);

async function run(
  document: DesignDocument,
  flags: Record<string, unknown>,
  more: string[] = [],
): Promise<number> {
  out = '';
  err = '';
  writeFileSync(at('d.akdesign'), JSON.stringify(document));
  return runExport(
    [at('d.akdesign'), ...more],
    { stdout: (s: string) => (out += s), stderr: (s: string) => (err += s) },
    { json: false, ...flags },
  );
}

const layer = (document: DesignDocument, id: string, format: VisualFormat = 'svg') =>
  reportFrame(prepareFrame(document, 'board', format), format).report.layers.find(
    (entry) => entry.id === id,
  );

const warned = (): Array<{ code: string; path: string; message: string }> =>
  JSON.parse(out).warnings;

describe('what reaches into a frame', () => {
  it('keeps clipping in canvas coordinates when the exported board is far from the origin', () => {
    const doc = board([
      box('visible'),
      box('outside', { x: 220 }),
      {
        id: 'clip',
        type: 'frame',
        x: 60,
        y: 10,
        width: 60,
        height: 60,
        clip: true,
        children: ['visible-in', 'clipped'],
      },
      box('visible-in'),
      box('clipped', { x: 70 }),
    ]);
    Object.assign(doc.nodes.board as object, { x: 445, y: -300, clip: true });
    for (const format of FORMATS) {
      const frame = prepareFrame(doc, 'board', format);
      for (const id of ['visible', 'clip', 'visible-in'])
        expect(frame.layers.get(id)?.unseen).toBeUndefined();
      for (const id of ['outside', 'clipped'])
        expect(frame.layers.get(id)?.unseen).toContain('outside');
    }
  });

  const reaching = () =>
    board(
      [
        box('shadowed', { x: -60, width: 55, shadows: shadow({ x: 50 }) }),
        box('stroked', { x: 205, strokes: stroke(20) }),
        {
          id: 'group',
          type: 'group',
          x: -100,
          y: 0,
          width: 130,
          height: 60,
          children: ['far', 'near'],
        },
        box('far', { x: 0 }),
        box('near', { x: 90 }),
        box('tall', { y: -55, height: 50, shadows: shadow({ y: 30, blur: 8 }) }),
      ],
      {},
      { width: 200, height: 120 },
    );

  it('is judged by what it paints, not by its box', () => {
    for (const format of FORMATS) {
      const document = reaching();
      for (const id of ['shadowed', 'stroked', 'group', 'near', 'tall']) {
        const found = layer(document, id, format);
        expect(found?.outcome, `${id} ${format}`).not.toBe('omitted');
        expect(found?.reason ?? '', `${id} ${format}`).not.toContain('outside');
      }
      expect(layer(document, 'far', format)?.reason).toContain('outside');
    }
  });

  it('counts text that hangs out of its box', () => {
    const document = board([text('hang', 'g\ng\ng\ng', { x: 10, y: -40, width: 100, height: 20 })]);
    expect(layer(document, 'hang')?.reason ?? '').not.toContain('outside');
  });

  it('keeps a box that casts nothing into the frame outside it', () => {
    const document = board([
      box('gone', { x: 260, strokes: stroke(20), shadows: shadow({ x: 9 }) }),
    ]);
    expect(layer(document, 'gone')?.reason).toContain('outside');
  });
});

describe('paint of the frame itself that does not fit the file', () => {
  const framed = () => board([box('in')], {}, { width: 100, height: 60 });
  const cut = (more: Record<string, unknown>) => {
    const document = framed();
    Object.assign(document.nodes.board as object, { fills: solid('#ffffff'), ...more });
    return document;
  };

  it('is reported on the frame and warned about, with the step that works', async () => {
    const document = cut({ strokes: stroke(10), shadows: shadow({ y: 8, blur: 12 }) });
    for (const format of FORMATS)
      expect(layer(document, 'board', format)?.reason, format).toMatch(/cut off at the edge/);
    expect(await run(document, { format: 'svg', json: true })).toBe(0);
    const warning = warned().find((w) => w.code === 'FRAME_PAINT_CUT');
    expect(warning?.path).toBe('nodes.board');
    expect(warning?.message).toContain('larger artboard');
    expect(await run(document, { format: 'html' }, ['--force'])).toBe(0);
    expect(err).toContain('cut off at the edge');
  });

  it('says nothing about paint that stays inside', async () => {
    const document = cut({ strokes: stroke(10, 'inside'), shadows: shadow({ inset: true, y: 4 }) });
    expect(await run(document, { format: 'svg', json: true })).toBe(0);
    expect(warned().filter((w) => w.code === 'FRAME_PAINT_CUT')).toEqual([]);
    expect(layer(document, 'board')?.reason ?? '').not.toContain('cut off');
  });
});

describe('a layer of a type this version does not know', () => {
  it('that holds layers is said to draw only those', () => {
    const document = board([
      { id: 'later', type: 'hologram', x: 0, y: 0, width: 100, height: 80, children: ['in'] },
      box('in'),
    ]);
    const reason = layer(document, 'later')?.reason;
    expect(reason).toContain('only the layers inside it are drawn');
    expect(reason).not.toContain('labelled box');
  });

  it('and a widget are warned about, on stderr and in JSON', async () => {
    const document = board([
      { id: 'later', type: 'hologram', x: 0, y: 0, width: 80, height: 40 },
      {
        id: 'chart',
        type: 'widget',
        x: 90,
        y: 0,
        width: 80,
        height: 40,
        ref: { kind: 'doc', document: 'a', block: 'chart' },
      },
    ]);
    expect(await run(document, { format: 'svg', json: true })).toBe(0);
    const paths = warned()
      .filter((w) => w.code === 'LAYER_CHANGED')
      .map((w) => w.path);
    expect(paths.sort()).toEqual(['nodes.chart', 'nodes.later']);
    expect(await run(document, { format: 'svg' }, ['--force'])).toBe(0);
    expect(err).toContain('warning: nodes.chart: drawn as a placeholder');
    expect(err).toContain('warning: nodes.later: ');
  });
});

describe('a weight or slant the font does not have', () => {
  const asked = () =>
    board(
      [
        text('mine', 'ab', { textStyle: { fontFamily: 'Mine', fontWeight: 900, italic: true } }),
        text('part', 'plain slanted', {
          y: 60,
          textStyle: { fontFamily: 'AK Geist' },
          runs: [{ start: 6, end: 13, textStyle: { italic: true } }],
        }),
      ],
      { assets: { f: fontAsset(0) } },
    );

  it('is drawn, and reported with the style asked for and the style drawn', () => {
    for (const format of FORMATS) {
      const mine = layer(asked(), 'mine', format);
      expect(mine?.outcome, format).not.toBe('editable');
      expect(mine?.reason).toContain('asks for weight 900 italic of "Mine"');
      expect(mine?.reason).toContain('drawn at weight 400 upright');
      expect(layer(asked(), 'part', format)?.reason).toContain(
        'asks for weight 400 italic of "AK Geist" and is drawn at weight 400 upright',
      );
    }
  });

  it('is warned about', async () => {
    expect(await run(asked(), { format: 'svg', json: true })).toBe(0);
    const paths = warned()
      .filter((w) => w.code === 'FONT_STYLE')
      .map((w) => w.path);
    expect(paths.sort()).toEqual(['nodes.mine', 'nodes.part']);
  });

  it('is not claimed for a weight a variable font covers', () => {
    const document = board([
      text('bold', 'đậm', { textStyle: { fontFamily: 'AK Geist', fontWeight: 650 } }),
    ]);
    expect(layer(document, 'bold')).toEqual({ id: 'bold', outcome: 'editable' });
  });
});

const chunk = (type: string, data: string) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, Buffer.from(data, 'latin1'), Buffer.alloc(4)]);
};
const png = (...extra: Buffer[]) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(4, 0);
  header.writeUInt32BE(4, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', header.toString('latin1')),
    ...extra,
    chunk('IDAT', 'x'),
    chunk('IEND', ''),
  ]);
};
const segment = (marker: number, data: string) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, Buffer.from(data, 'latin1')]);
};
const jpeg = (...extra: Buffer[]) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...extra,
    segment(0xc0, '\x08\x00\x04\x00\x04\x01\x01\x11\x00'),
    Buffer.from([0xff, 0xd9]),
  ]);
const riff = (...chunks: Array<[string, Buffer]>) => {
  const parts = chunks.map(([type, data]) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
  });
  const body = Buffer.concat([Buffer.from('WEBP'), ...parts]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};
// A still WebP of four by four: the extended header, then the start of a frame.
const webp = (...extra: Array<[string, Buffer]>) =>
  riff(
    ['VP8X', Buffer.from([0, 0, 0, 0, 3, 0, 0, 3, 0, 0])],
    ['VP8L', Buffer.from([0x2f, 0x03, 0xc0, 0x00, 0x00])],
    ...extra,
  );

const pictured = (mime: string, bytes: Buffer) =>
  board([{ id: 'photo', type: 'image', x: 0, y: 0, width: 40, height: 40, asset: 'p' }], {
    assets: {
      p: {
        mime,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
        data: bytes.toString('base64'),
      },
    },
  });

describe('a picture that carries data about itself', () => {
  const carrying: Array<[string, string, Buffer]> = [
    ['a JPEG with Exif', 'image/jpeg', jpeg(segment(0xe1, 'Exif\0\0MM\0*\0\0\0\x08\0\0'))],
    ['a JPEG with a comment', 'image/jpeg', jpeg(segment(0xfe, 'taken at home'))],
    ['a PNG with Exif', 'image/png', png(chunk('eXIf', 'MM\0*'))],
    ['a PNG with text', 'image/png', png(chunk('tEXt', 'Author\0someone'))],
    ['a WebP with XMP', 'image/webp', webp(['XMP ', Buffer.from('<x/>')])],
  ];
  const plain: Array<[string, string, Buffer]> = [
    ['a bare JPEG', 'image/jpeg', jpeg(segment(0xe0, 'JFIF\0\x01\x02\0\0\x01\0\x01\0\0'))],
    ['a bare PNG', 'image/png', png()],
    ['a bare WebP', 'image/webp', webp()],
  ];

  it.each(carrying)(
    '%s is warned about for every file that may hold it',
    async (_, mime, bytes) => {
      for (const format of ['svg', 'html', 'pdf']) {
        expect(await run(pictured(mime, bytes), { format, json: true, dryRun: true })).toBe(0);
        expect(
          warned().map((w) => w.code),
          format,
        ).toContain('PICTURE_METADATA');
      }
      expect(await run(pictured(mime, bytes), { format: 'png', json: true, dryRun: true })).toBe(0);
      expect(warned().map((w) => w.code)).not.toContain('PICTURE_METADATA');
    },
  );

  it.each(plain)('%s is not', async (_, mime, bytes) => {
    expect(await run(pictured(mime, bytes), { format: 'svg', json: true, dryRun: true })).toBe(0);
    expect(warned().map((w) => w.code)).not.toContain('PICTURE_METADATA');
  });

  it('is named by the limits of every format that embeds pictures', () => {
    for (const format of ['svg', 'html', 'pdf'] as const) {
      const { report } = reportFrame(prepareFrame(board([]), 'board', format), format);
      expect(report.limits.join(' '), format).toContain('metadata');
    }
  });
});

describe('text that no XML file can hold', () => {
  // Code points XML 1.0 has no way to write.
  const writable = (code: number) =>
    code === 9 ||
    code === 10 ||
    code === 13 ||
    (code >= 0x20 && !(code >= 0xd800 && code <= 0xdfff) && code !== 0xfffe && code !== 0xffff);
  const unwritable = (made: string) => [...made].filter((c) => !writable(c.codePointAt(0) ?? 0));
  const bad = () =>
    board([
      {
        id: 'chart',
        type: 'widget',
        x: 0,
        y: 0,
        width: 80,
        height: 40,
        ref: { kind: 'doc', document: 'a', block: 'a\u0001b' },
      },
      { id: 'later', type: 'x\ufffey', x: 90, y: 0, width: 80, height: 40 },
      text('words', 'a\u0002b\ud800c', { y: 60 }),
    ]);

  it('is replaced wherever it would be written', () => {
    for (const format of ['svg', 'html'] as const) {
      const frame = prepareFrame(bad(), 'board', format);
      const made = format === 'svg' ? frameSvg(frame) : frameHtml(frame);
      expect(unwritable(made)).toEqual([]);
      expect(made).toContain('a\ufffdb');
    }
  });
});

describe('a refusal', () => {
  const two = () =>
    board(
      Array.from({ length: 12 }, (_, i) => ({
        id: `f${i}`,
        type: 'frame',
        name: i < 2 ? 'twin' : `card ${i}`,
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        children: [],
      })),
    );

  it('for several frames of one name is a usage error', async () => {
    expect(await run(two(), { format: 'svg', frame: 'twin', json: true })).toBe(2);
    expect(JSON.parse(out).error.code).toBe('FRAME_AMBIGUOUS');
  });

  it('about frames carries every id and name in JSON', async () => {
    for (const frame of [undefined, 'nope', 'twin']) {
      expect(await run(two(), { format: 'svg', frame, json: true })).toBe(2);
      const { frames } = JSON.parse(out).error;
      expect(frames).toHaveLength(frame === 'twin' ? 2 : 13);
      expect(frames.at(-1)).toEqual(
        frame === 'twin' ? { id: 'f1', name: 'twin' } : { id: 'f11', name: 'card 11' },
      );
    }
  });

  it('of a page too large for PDF is made in a dry run too', async () => {
    const wide = board([], {}, { width: 25_000, height: 100 });
    expect(await run(wide, { format: 'pdf', dryRun: true, json: true })).toBe(1);
    expect(JSON.parse(out).error.code).toBe('EXPORT_TOO_LARGE');
  });

  it('names what each option goes with', async () => {
    expect(await run(board([]), { format: 'yaml', scale: '2' })).toBe(2);
    expect(err).toContain('--scale goes with png and jpeg\n');
    expect(await run(board([]), { format: 'gif', out: at('a.png') })).toBe(2);
    expect(err).toContain(
      '--format must be package, yaml, json, svg, png, jpeg, pdf, html or editable-html',
    );
    for (const format of ['svg', 'png']) {
      expect(await run(board([]), { format }, ['--include-history'])).toBe(2);
      expect(err).toContain('--include-history goes with a package');
    }
    expect(readdirSync(folder)).toEqual(['d.akdesign']);
  });
});

describe('the work of writing HTML', () => {
  class Visits extends Map<string, unknown> {
    seen = 0;
    override *[Symbol.iterator](): MapIterator<[string, unknown]> {
      for (const entry of super.entries()) {
        this.seen += 1;
        yield entry;
      }
    }
    override get(key: string): unknown {
      this.seen += 1;
      return super.get(key);
    }
  }

  it('grows with the number of layers, not with its square', () => {
    const count = 400;
    const document = board(Array.from({ length: count }, (_, i) => box(`b${i}`)));
    Object.assign(document.nodes.board as object, { layout: { mode: 'row', wrap: true } });
    const frame = prepareFrame(document, 'board', 'html');
    const items = new Visits(frame.scene.items);
    const nodes = new Visits(frame.scene.layout.nodes);
    items.seen = 0;
    nodes.seen = 0;
    Object.assign(frame.scene, { items, layout: { ...frame.scene.layout, nodes } });
    frameHtml(frame);
    expect(items.seen + nodes.seen).toBeGreaterThan(count);
    expect(items.seen + nodes.seen).toBeLessThan(count * 40);
  });
});

describe('shadowed boxes held in one another', () => {
  const nested = (depth: number, step = 4) =>
    board([
      ...Array.from({ length: depth }, (_, i) => ({
        id: `box${i}`,
        type: 'frame',
        x: step,
        y: step,
        width: 190 - i * step * 2,
        height: 100 - i * (step === 4 ? 8 : 1),
        fills: [{ kind: 'solid', color: '#ffffff' }],
        shadows: [{ x: 2, y: 2, blur: 4, color: '#000000' }],
        children: [i + 1 < depth ? `box${i + 1}` : 'words'],
      })),
      text('words', 'open the page', {
        ...(step === 4 ? {} : { width: 40, height: 20 }),
        runs: [{ start: 0, end: 13, textStyle: {}, href: 'https://example.com/deep' }],
      }),
    ]);
  const judged = (depth: number) => reportFrame(prepareFrame(nested(depth), 'board', 'pdf'), 'pdf');

  it('keep their text in a PDF as far as shadows are drawn apart', () => {
    const made = judged(3);
    expect(made.flattenedByShadow).toEqual([]);
    expect(made.lostLinks).toEqual([]);
    const words = made.report.layers.find((layer) => layer.id === 'words');
    expect(words?.reason).toContain('stays selectable');
  });

  // The work a printer does: how often a layer is drawn, and how many filters there are.
  const drawing = (depth: number) => {
    const svg = frameSvg(prepareFrame(nested(depth, 0.5), 'board', 'pdf'), { apart: true });
    const count = (part: string) => svg.split(part).length - 1;
    return { copies: count('<use '), filters: count('<filter ') };
  };

  it('are drawn once each past that, so the work grows with their number', () => {
    expect(drawing(3).copies).toBeGreaterThan(0);
    for (const depth of [4, 8, 16, 60])
      expect(drawing(depth), `${depth}`).toEqual({ copies: 0, filters: depth });
  });

  it('are reported as a picture, with the links they lose, past that', async () => {
    const made = judged(4);
    expect(made.flattenedByShadow.sort()).toEqual(['box0', 'box1', 'box2', 'box3', 'words']);
    expect(made.lostLinks).toEqual(['https://example.com/deep']);
    const words = made.report.layers.find((layer) => layer.id === 'words');
    expect(words?.outcome).toBe('rasterized');
    expect(words?.reason).not.toContain('stays selectable');
    expect(await run(nested(4), { frame: 'board', format: 'pdf', dryRun: true }), err).toBe(0);
    expect(err).toContain('https://example.com/deep');
  });
});

describe('a layer of an unknown type that holds others', () => {
  const unknown = (hidden: boolean) =>
    board([
      {
        id: 'odd',
        type: 'hologram',
        x: 10,
        y: 10,
        width: 60,
        height: 40,
        children: ['inner'],
      },
      box('inner', { hidden }),
    ]);

  for (const hidden of [false, true])
    it(`draws nothing of its own in HTML${hidden ? ', its layers hidden' : ''}`, () => {
      for (const drawn of [
        frameHtml(prepareFrame(unknown(hidden), 'board', 'html')),
        frameSvg(prepareFrame(unknown(hidden), 'board', 'svg')),
      ]) {
        expect(drawn).not.toContain('hologram');
        expect(drawn).not.toContain('stroke-dasharray');
      }
    });
});

describe('layers of a clipping frame that lies outside the frame', () => {
  const document = (x: number, y: number) =>
    board([
      {
        id: 'away',
        type: 'frame',
        x,
        y,
        width: 80,
        height: 60,
        clip: true,
        children: ['corner', 'middle'],
      },
      box('corner', { x: 0, y: 0 }),
      box('middle', { x: 30, y: 20 }),
    ]);

  for (const [side, x, y] of [
    ['right', 300, 20],
    ['bottom', 20, 300],
    ['diagonal', 300, 300],
    ['left', -300, 20],
    ['top', 20, -300],
  ] as const)
    it(`are all outside it, past the ${side} edge`, () => {
      const picture = reportFrame(prepareFrame(document(x, y), 'board', 'png'), 'png');
      for (const id of ['away', 'corner', 'middle'])
        expect(picture.report.layers.find((l) => l.id === id)?.outcome, id).toBe('omitted');
      const drawn = reportFrame(prepareFrame(document(x, y), 'board', 'svg'), 'svg');
      expect(drawn.unseen.sort()).toEqual(['away', 'corner', 'middle']);
    });
});

describe('an artboard whose own paint is cut', () => {
  const cut = { id: 'board', type: 'artboard', x: 0, y: 0, width: 100, height: 80, children: [] };
  const paint = {
    fills: solid('#ffffff'),
    shadows: [{ x: 0, y: 8, blur: 8, color: '#000000' }],
  };
  const made = (nodes: Array<Record<string, unknown> & { id: string }>) =>
    parsed(
      JSON.stringify({
        format: 'akdesign',
        version: 1,
        id: 'made-for-a-test',
        name: 'Test',
        children: [nodes[0]?.id],
        nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
      }),
    );

  it('is given steps that lead to an export without the warning', async () => {
    const before = made([{ ...cut, ...paint }]);
    expect(await run(before, { format: 'svg' }), err).toBe(0);
    expect(err).toContain('change its type to frame');
    expect(err).toContain('inside a larger artboard');
    const after = made([
      { id: 'around', type: 'artboard', x: 0, y: 0, width: 140, height: 120, children: ['board'] },
      { ...cut, ...paint, type: 'frame', x: 20, y: 20 },
    ]);
    rmSync(at('d.svg'));
    rmSync(at('d.svg.report.json'));
    err = '';
    expect(await run(after, { frame: 'around', format: 'svg' }), err).toBe(0);
    expect(err).not.toContain('reaches past');
  });
});
