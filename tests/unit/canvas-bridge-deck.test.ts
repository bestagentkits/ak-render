import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { resolveCanvasFrame } from '../../src/blocks/canvas/drawing.js';
import { prepareFrame } from '../../src/canvas/io/export-frame.js';
import { reportFrame } from '../../src/canvas/io/export-judge.js';
import { audienceDeck } from '../../src/deck/audience.js';
import { resolveDeck, TEXT_INSET } from '../../src/deck/geometry.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { BODY_STYLE } from '../../src/deck/layouts.js';
import { exportDeckPptx } from '../../src/deck/pptx/export.js';
import { createMeasurer, wrapParagraph } from '../../src/deck/text-metrics.js';
import type { BlockObject, DeckDocument } from '../../src/deck/types.js';
import { validateDeck } from '../../src/deck/validate.js';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';
import { board, fontAsset, text } from './canvas-export-fixtures.js';

let dir: Folder;
let block: Record<string, unknown>;
let assets: Record<string, unknown>;
beforeEach(() => {
  dir = folder();
  dir.write('page.yaml', PAGE);
  dir.write('art.akdesign', designText(full('Slide headline')));
  const done = dir.cli(
    'canvas',
    'frame',
    'embed',
    dir.at('page.yaml'),
    dir.at('art.akdesign'),
    '--frame',
    'board',
    '--alt',
    'The plan at a glance',
  );
  expect(done.err).toBe('');
  const page = parse(dir.read('page.yaml'));
  block = page.blocks.at(-1);
  assets = page.assets;
});
afterEach(() => dir.remove());

const deck = (): DeckDocument => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Deck' },
  assets,
  slides: [
    {
      layout: 'blank',
      objects: [{ type: 'block', frame: { x: 100, y: 100, w: 640, h: 200 }, block }],
    },
  ],
});
const errors = (value: DeckDocument) =>
  validateDeck(value).diagnostics.filter((d) => d.severity === 'error');

describe('a design frame on a slide', () => {
  it('is valid as the block object a deck already has', () => {
    expect(errors(deck())).toEqual([]);
  });

  it('reports estimated widths once per visible layer and once per deck drawing', () => {
    const style = { textStyle: { fontFamily: 'Mine' } };
    const artwork = board(
      [text('visible', 'بت بت', style), text('private', 'بت', { ...style, hidden: true })],
      { assets: { mine: fontAsset(0, 0x628) } },
    );
    for (const format of ['pdf', 'png', 'svg', 'html'] as const) {
      const frame = prepareFrame(artwork, 'board', format);
      const found = frame.warnings.filter((w) => w.code === 'JOINED_WIDTH_ESTIMATED');
      expect(found.map((w) => w.path)).toEqual(['nodes.visible']);
      const layers = reportFrame(frame, format).report.layers;
      expect(
        layers.filter((l) => l.reason?.includes('joined-width-estimated')).map((l) => l.id),
      ).toEqual(['visible']);
    }
    dir.write('joined.akdesign', designText(artwork));
    dir.write('joined.yaml', PAGE);
    dir.cli(
      'canvas',
      'frame',
      'embed',
      dir.at('joined.yaml'),
      dir.at('joined.akdesign'),
      '--frame',
      'board',
      '--alt',
      'Lettering',
    );
    const embedded = parse(dir.read('joined.yaml'));
    block = embedded.blocks.at(-1);
    assets = embedded.assets;
    const diagnostics = compileDeck(deck()).diagnostics;
    const estimates = diagnostics.filter((d) => d.details?.rule === 'joined-width-estimated');
    expect(estimates).toHaveLength(1);
    expect(estimates[0]).toMatchObject({
      path: 'slides[0].objects[0].block',
      severity: 'warning',
      message: expect.stringContaining('joined-width-estimated'),
    });
  });

  it('points at the object when its pinned copy is gone', () => {
    const broken = deck();
    delete broken.assets;
    expect(errors(broken).map((d) => d.path)).toContain('slides[0].objects[0].block.snapshot');
  });

  it('leaves where the copy came from out of the audience deck', () => {
    const copy = audienceDeck(deck());
    const shown = (copy.slides[0]?.objects?.[0] as BlockObject | undefined)?.block ?? {};
    expect(shown.source).toBeUndefined();
    expect(shown.snapshot).toBe(block.snapshot);
    expect(Object.keys(copy.assets ?? {})).toHaveLength(1);
    expect(JSON.stringify(copy)).not.toContain('art.akdesign');
  });

  it('carries no hidden layer or private name into the audience deck', () => {
    const source = full('Slide headline');
    Object.assign(source.nodes['dot-1'] as object, { hidden: true, name: 'NAME-OF-HIDDEN' });
    dir.write('secret.akdesign', designText(source));
    dir.write('other.yaml', PAGE);
    dir.cli(
      'canvas',
      'frame',
      'embed',
      dir.at('other.yaml'),
      dir.at('secret.akdesign'),
      '--frame',
      'board',
      '--alt',
      'Plan',
    );
    const pinned = parse(dir.read('other.yaml'));
    const copy = audienceDeck({
      ...deck(),
      assets: pinned.assets,
      slides: [
        {
          layout: 'blank',
          objects: [
            { type: 'block', frame: { x: 0, y: 0, w: 640, h: 200 }, block: pinned.blocks.at(-1) },
          ],
        },
      ],
    });
    const carried = Object.values(copy.assets ?? {})
      .map((asset) => Buffer.from((asset as { data: string }).data, 'base64').toString())
      .join();
    expect(carried).toContain('Slide headline');
    for (const secret of ['NAME-OF-HIDDEN', 'SECRET-LAYER-NAME', '"plan"', '"dot-1"'])
      expect(carried).not.toContain(secret);
  });

  it('fits the frame into its box, centred and in proportion', () => {
    // A 320 by 200 frame in a 640 by 200 box keeps its height.
    const placed = resolveCanvasFrame(block, assets, { x: 100, y: 100, w: 640, h: 200 }, 's1-');
    expect(placed).toMatchObject({ x: 260, y: 100, width: 320, height: 200, scale: 1 });
    expect(placed.viewBox).toBe('0 0 320 200');
    expect(placed.alt).toBe('The plan at a glance');
    expect(placed.body).toContain('Slide headline');
    expect(placed.faces.size).toBeGreaterThan(0);
    expect(placed.text.map((entry) => entry.text)).toEqual([
      'Slide headline',
      'revenue',
      'Read the report',
    ]);
  });

  it('gives each drawing its own ids and the same bytes every time', () => {
    const box = { x: 0, y: 0, w: 1280, h: 720 };
    const first = resolveCanvasFrame(block, assets, box, 's1-');
    expect(resolveCanvasFrame(block, assets, box, 's1-')).toEqual(first);
    expect(first.scale).toBe(3.6);
    expect(resolveCanvasFrame(block, assets, box, 's2-').body).not.toContain('s1-');
  });
});

/** Two slides: the frame twice on the first and once on the second. */
const threeFrames = (): DeckDocument => {
  const value = deck();
  const object = value.slides[0]?.objects?.[0] as BlockObject;
  const at = (x: number): BlockObject => ({ ...object, frame: { x, y: 100, w: 500, h: 400 } });
  value.slides = [
    { layout: 'blank', objects: [at(80), at(700)] },
    { layout: 'blank', objects: [at(80)] },
  ];
  return value;
};

describe('a design frame in the web deck', () => {
  it('draws the frame with its name, words, links and fonts', () => {
    const { html, diagnostics } = compileDeck(deck());
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(html).toContain(
      'aria-label="The plan at a glance" class="ak-canvas-art" height="200" role="img"',
    );
    expect(html).toContain('<li>Slide headline</li><li>revenue</li><li>Read the report</li>');
    expect(html).toContain('<a href="https://example.com/report" rel="noreferrer noopener">');
    expect(html).toContain('@font-face');
    expect(html).not.toContain('art.akdesign');
  });

  it('gives every drawing on every slide ids of its own, the same each time', () => {
    const { html } = compileDeck(threeFrames());
    expect(compileDeck(threeFrames()).html).toBe(html);
    const ids = [...html.matchAll(/ id="([^"]*)"/g)].map((match) => match[1] as string);
    expect(new Set(ids).size).toBe(ids.length);
    expect(html.match(/class="ak-canvas-art"/g)).toHaveLength(3);
    // The stylesheet of the frame is in the file once.
    expect(html.match(/\.ak-canvas\{margin-inline:0/g)).toHaveLength(1);
  });

  it('leaves a deck without a frame free of frame styles', () => {
    const plain = deck();
    plain.slides = [{ layout: 'blank', objects: [] }];
    expect(compileDeck(plain).html).not.toContain('ak-canvas');
  });

  it('refuses a box too small for the drawing under its caption', () => {
    const small = deck();
    const object = small.slides[0]?.objects?.[0] as BlockObject;
    object.frame = { x: 80, y: 100, w: 500, h: 100 };
    object.block = { ...object.block, caption: 'The release path' };
    expect(() => compileDeck(small)).toThrow(/clipped/);
    const found = compileDeck(small, { allowOverflow: true }).diagnostics;
    expect(found.map((d) => d.details?.rule)).toContain('deck/block-overflow');
  });

  it('refuses a frame inside another block, and says where it goes', () => {
    const nested = deck();
    const object = nested.slides[0]?.objects?.[0] as BlockObject;
    object.block = { type: 'stack', blocks: [object.block] };
    expect(() => compileDeck(nested)).toThrow(/as its own block object/);
  });

  it('refuses a widget mapping, which only a page can hold', () => {
    const mapped = deck();
    const object = mapped.slides[0]?.objects?.[0] as BlockObject;
    object.block = { ...object.block, widgets: [{ layer: 'numbers', block: 'revenue' }] };
    const found = errors(mapped);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ path: 'slides[0].objects[0].block.widgets' });
    expect(found[0]?.message).toContain('a deck has none; remove widgets');
  });
});

/** A drawing of `size` pinned into a page, whose text is set at the default 16 px. */
const drawingOf = (size: { width: number; height: number }, caption = '') => {
  const source = full('Slide headline', size);
  // The widget has its own smaller label. Measure the 16 px body alone.
  source.nodes.numbers = { ...source.nodes.numbers, hidden: true } as (typeof source.nodes)[string];
  dir.write('sized.akdesign', designText(source));
  dir.write('sized.yaml', PAGE);
  dir.cli(
    'canvas',
    'frame',
    'embed',
    dir.at('sized.yaml'),
    dir.at('sized.akdesign'),
    '--frame',
    'board',
    '--alt',
    'Plan',
  );
  const page = parse(dir.read('sized.yaml'));
  return (w: number, h: number): DeckDocument => ({
    ...deck(),
    assets: page.assets,
    slides: [
      {
        layout: 'blank',
        objects: [
          {
            type: 'block',
            frame: { x: 40, y: 0, w, h },
            block: { ...page.blocks.at(-1), ...(caption === '' ? {} : { caption }) },
          },
        ],
      },
    ],
  });
};
const smallText = (value: DeckDocument) =>
  compileDeck(value).diagnostics.filter((d) => d.details?.rule === 'deck/frame-text-small');

describe('text of a design frame drawn too small', () => {
  it('warns with the drawn size and a box that would be enough', () => {
    const wide = drawingOf({ width: 1440, height: 720 });
    const [found, ...rest] = smallText(wide(540, 500));
    expect(rest).toEqual([]);
    expect(found).toMatchObject({ severity: 'warning', path: 'slides[0].objects[0].block' });
    expect(found?.message).toContain('is 6 units on the slide, under the 13.5');
    const [, w, h] = /a box of about (\d+) by (\d+) units/.exec(found?.message ?? '') ?? [];
    expect(Number(w)).toBe(1215);
    // The box it names is enough.
    expect(smallText(wide(Number(w), Number(h)))).toEqual([]);
  });

  it('is silent when the drawing reads', () => {
    expect(smallText(drawingOf({ width: 640, height: 360 })(640, 360))).toEqual([]);
  });

  it('asks for larger text where no box on the slide would be enough', () => {
    const [found] = smallText(drawingOf({ width: 2880, height: 1440 })(1120, 600));
    expect(found?.message).toContain('set text of at least');
    expect(found?.message).toContain('larger than the slide');
  });

  it('is refused under strict', () => {
    const value = drawingOf({ width: 1440, height: 720 })(540, 500);
    expect(() => compileDeck(value, { strict: true })).toThrow(/too small to read/);
  });
});

/** A 960 by 540 drawing of the given text layers, one box unit for each pixel. */
const drawingWith = (...layers: Parameters<typeof board>[0]) => {
  dir.write('sized.akdesign', designText(board(layers, {}, { width: 960, height: 540 })));
  dir.write('sized.yaml', PAGE);
  dir.cli(
    'canvas',
    'frame',
    'embed',
    dir.at('sized.yaml'),
    dir.at('sized.akdesign'),
    '--frame',
    'board',
    '--alt',
    'Plan',
  );
  const page = parse(dir.read('sized.yaml'));
  return {
    ...deck(),
    assets: page.assets,
    slides: [
      {
        layout: 'blank',
        objects: [
          { type: 'block', frame: { x: 0, y: 0, w: 960, h: 540 }, block: page.blocks.at(-1) },
        ],
      },
    ],
  } as DeckDocument;
};
const sized = (id: string, value: string, size: number, more: Record<string, unknown> = {}) =>
  text(id, value, { width: 600, height: 60, textStyle: { fontSize: size }, ...more });

describe('which text of a design frame counts as too small', () => {
  it('leaves out text outside the frame, which nobody sees', () => {
    const value = drawingWith(
      sized('headline', 'Slide headline', 24),
      sized('note', 'Note for the designer', 10, { x: 1100 }),
    );
    expect(smallText(value)).toEqual([]);
    expect(() => compileDeck(value, { strict: true })).not.toThrow();
  });

  it('leaves out characters that draw nothing', () => {
    const value = drawingWith(
      sized('headline', 'Slide headline', 24),
      sized('space', '\u00a0', 6, { y: 100 }),
    );
    expect(smallText(value)).toEqual([]);
  });

  it('checks the actual placeholder label and font size of a widget', () => {
    const value = drawingWith({
      id: 'sales',
      name: 'Other',
      type: 'widget',
      x: 10,
      y: 10,
      width: 140,
      height: 40,
      ref: { kind: 'page-spec', document: 'plan', block: 'revenue' },
    });
    const [warning] = smallText(value);
    expect(warning?.message).toContain('"revenue"');
    expect(warning?.message).toContain('is 10 units on the slide');
  });
  it('keeps a placeholder whose label reaches past a covered widget', () => {
    const narrow = {
      id: 'sales',
      type: 'widget',
      x: 120,
      y: 60,
      width: 20,
      height: 40,
      ref: { kind: 'page-spec', document: 'plan', block: 'very-long-widget-name' },
    };
    const cover = {
      id: 'cover',
      type: 'shape',
      shape: 'rectangle',
      x: 119,
      y: 58,
      width: 22,
      height: 44,
      fills: [{ kind: 'solid', color: '#000000' }],
    };
    expect(smallText(drawingWith(narrow, cover))[0]?.message).toContain('"very-long-widget-name"');
    expect(smallText(drawingWith(narrow, { ...cover, x: 0, width: 300 }))).toEqual([]);
  });

  it('checks each run at its own baseline when a layer covers only part of a text box', () => {
    const twoLines = sized('note', 'tiny\nBIG', 8, {
      height: 160,
      runs: [{ start: 5, end: 8, textStyle: { fontSize: 32 } }],
    });
    const cover = {
      id: 'cover',
      type: 'shape',
      shape: 'rectangle',
      x: 0,
      y: 0,
      width: 130,
      height: 30,
      fills: [{ kind: 'solid', color: '#000000' }],
    };
    const hidden = drawingWith(twoLines, cover);
    expect(smallText(hidden)).toEqual([]);
    expect(() => compileDeck(hidden, { strict: true })).not.toThrow();
    const aligned = { ...twoLines, verticalAlign: 'bottom' };
    expect(smallText(drawingWith(aligned, cover))[0]?.message).toContain('"tiny"');
    expect(smallText(drawingWith(twoLines, { ...cover, height: 1 }))[0]?.message).toContain(
      '"tiny"',
    );
  });

  it('quotes only a contiguous small run on a line', () => {
    const value = drawingWith(
      sized('mixed', 'Tiny middle last', 10, {
        runs: [{ start: 4, end: 12, textStyle: { fontSize: 24 } }],
      }),
    );
    expect(smallText(value)[0]?.message).toContain('"Tiny"');
  });
  it('ignores fully transparent glyphs, and counts even faintly visible ones', () => {
    const note = (color: string) =>
      sized('note', 'Small', 8, { textStyle: { color, fontSize: 8 } });
    expect(smallText(drawingWith(note('#00000000')))).toEqual([]);
    expect(smallText(drawingWith(note('#00000001')))).toHaveLength(1);
  });
  it('leaves out fully covered ink only when the cover is opaque and on top', () => {
    const note = sized('note', 'Small text', 8);
    const cover = {
      id: 'cover',
      type: 'shape',
      shape: 'rectangle',
      x: 0,
      y: 0,
      width: 120,
      height: 50,
      fills: [{ kind: 'solid', color: '#000000' }],
    };
    expect(smallText(drawingWith(note, cover))).toEqual([]);
    expect(smallText(drawingWith(cover, note))).toHaveLength(1);
    expect(smallText(drawingWith(note, { ...cover, opacity: 0.8 }))).toHaveLength(1);
    expect(smallText(drawingWith(note, { ...cover, width: 14 }))).toHaveLength(1);
  });
  it('quotes the text it means', () => {
    const [found] = smallText(
      drawingWith(
        sized('headline', 'Slide headline', 24),
        sized('source', 'Source: the annual survey of release teams and their habits', 8, {
          y: 100,
        }),
      ),
    );
    expect(found?.message).toContain('"Source: the annual survey of release\u2026"');
    expect(found?.message).toContain('is 8 units on the slide');
  });
});

describe('the panel around a drawing', () => {
  it('is wide enough for a monospace caption drawn on whole pixels', () => {
    const value = drawingOf({ width: 360, height: 360 })(1120, 456);
    const caption = 'The release path from a first draft to a shipped build, every step';
    const object = value.slides[0]?.objects?.[0] as BlockObject;
    object.block = { ...object.block, caption };
    const { html } = compileDeck({ ...value, theme: { preset: 'terminal-mono' } });
    const width = Number(/\{width:([\d.]+)px;height:[\d.]+px!important/.exec(html)?.[1]);
    // Where advances are hinted, each 9.6 unit glyph at 16 px takes 10.
    expect(width).toBeGreaterThanOrEqual(caption.length * 10);
  });
});

describe('a short drawing on a slide', () => {
  it('needs no more height than it has at the width of its box', () => {
    const strip = drawingOf({ width: 1600, height: 200 }, 'The release path');
    // 70 units for the strip, 62 for its caption and link, in a box 140 high.
    const value = strip(560, 140);
    const found = compileDeck(value).diagnostics;
    expect(found.map((d) => d.details?.rule)).not.toContain('deck/block-overflow');
    expect(() => compileDeck(strip(560, 125))).toThrow(/clipped/);
  });
});

const compileMeasure = (value: DeckDocument) => ({
  font: createMeasurer(resolveDeck(value).theme.body, 400),
});

describe('a design frame in PowerPoint', () => {
  const slideText = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

  it('reports the lost drawing for the object and writes nothing unasked', () => {
    const result = exportDeckPptx(deck());
    expect(result.ok).toBe(false);
    expect(result.report?.slides[0]?.objects[0]).toMatchObject({
      status: 'unsupported',
      loss: 'critical',
    });
    expect(result.diagnostics.map((d) => d.message).join()).toContain('no native PowerPoint form');
  });

  it('keeps the words and links of the drawing in the fallback', () => {
    const result = exportDeckPptx(deck(), { allowFallback: true });
    expect(result.ok).toBe(true);
    expect(result.report?.slides[0]?.objects[0]).toMatchObject({ fallback: 'placeholder' });
    const file = slideText(result.bytes as Uint8Array);
    for (const words of ['Design drawing not exported', 'Slide headline', 'Read the report'])
      expect(file).toContain(words);
    expect(file).toContain('https://example.com/report');
    expect(file).not.toContain('art.akdesign');
    expect(exportDeckPptx(deck(), { allowFallback: true, strict: true }).ok).toBe(false);
  });

  it('shortens a long description to the box and says so', () => {
    const long = deck();
    const object = long.slides[0]?.objects?.[0] as BlockObject;
    object.frame = { x: 80, y: 100, w: 400, h: 200 };
    object.block = { ...object.block, alt: 'A release is drafted and reviewed. '.repeat(57) };
    const result = exportDeckPptx(long, { allowFallback: true });
    const reason = result.report?.slides[0]?.objects[0]?.reason;
    expect(reason).toContain('only in its alternative text');
    expect(reason).toContain('which holds the whole description');

    const xml = slideText(result.bytes as Uint8Array);
    const body = /<p:txBody>(?:(?!<\/p:txBody>).)*Design drawing not exported.*?<\/p:txBody>/s.exec(
      xml,
    )?.[0] as string;
    const paragraphs = [...body.matchAll(/<a:p>(.*?)<\/a:p>/gs)].map((p) =>
      [...(p[1] as string).matchAll(/<a:t>([^<]*)<\/a:t>/g)]
        .map((run) => Buffer.from(run[1] as string, 'latin1').toString('utf8'))
        .join(''),
    );
    const { font } = compileMeasure(long);
    const lines = paragraphs.reduce(
      (sum, text) =>
        sum + wrapParagraph(text, 400 - 2 * TEXT_INSET.x, BODY_STYLE.minSize, font).length,
      0,
    );
    expect(paragraphs[1]).toMatch(/^A release is drafted.*\u2026$/);
    expect(paragraphs.at(-1)).toMatch(/more in the alternative text$/);
    expect(lines * BODY_STYLE.minSize * BODY_STYLE.lineHeight).toBeLessThanOrEqual(
      200 - 2 * TEXT_INSET.y,
    );
  });

  it('says what a small box shows only in its alternative text', () => {
    const small = deck();
    const object = small.slides[0]?.objects?.[0] as BlockObject;
    object.frame = { x: 80, y: 100, w: 500, h: 110 };
    const result = exportDeckPptx(small, { allowFallback: true });
    expect(result.report?.slides[0]?.objects[0]?.reason).toContain('only in its alternative text');
    expect(slideText(result.bytes as Uint8Array)).toContain('more in the alternative text');
  });

  it('writes only what a very small box can hold', () => {
    const tiny = deck();
    const object = tiny.slides[0]?.objects?.[0] as BlockObject;
    object.frame = { x: 80, y: 100, w: 90, h: 40 };
    const result = exportDeckPptx(tiny, { allowFallback: true });
    expect(result.ok).toBe(true);
    expect(result.report?.slides[0]?.objects[0]?.reason).toContain('only in its alternative text');
    const file = slideText(result.bytes as Uint8Array);
    expect(file).not.toContain('<a:t>Design drawing not exported</a:t>');
    expect(file).not.toContain('more in the alternative text</a:t>');
    expect(file).toContain('Slide headline');
  });
});
