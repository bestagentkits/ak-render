import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { prepareFrame } from '../../src/canvas/io/export-frame.js';
import { frameHtml } from '../../src/canvas/io/export-html.js';
import { drawPdf } from '../../src/canvas/io/export-pdf.js';
import { drawRaster } from '../../src/canvas/io/export-raster.js';
import { frameSvg } from '../../src/canvas/io/export-svg.js';
import type { DesignDocument } from '../../src/design/types.js';
import { board, text } from '../unit/canvas-export-fixtures.js';

// The exporter draws in its own Chromium; the specs give it the one Playwright runs.
let executablePath: string;
test.beforeEach(({ browser: _ }, info) => {
  executablePath = info.project.use.launchOptions?.executablePath ?? '';
});
const chosen = () => (executablePath ? { executablePath } : {});

let folder: string;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'canvas-export-'));
});
test.afterEach(() => rmSync(folder, { recursive: true, force: true }));
const at = (name: string) => join(folder, name);

const solid = (color: string) => [{ kind: 'solid', color }];
const shadow = (x: number, y: number, blur: number) => [{ x, y, blur, color: '#000000' }];
const linked = (id: string, href: string, more: Record<string, unknown> = {}) =>
  text(id, 'open the page', {
    width: 160,
    height: 30,
    runs: [{ start: 0, end: 13, textStyle: {}, href }],
    ...more,
  });

/** `depth` shadowed frames, each in the next, around a link. */
function nested(depth: number): DesignDocument {
  const boxes = Array.from({ length: depth }, (_, i) => ({
    id: `box${i}`,
    type: 'frame',
    x: 4,
    y: 4,
    width: 190 - i * 8,
    height: 100 - i * 8,
    fills: solid('#ffffff'),
    shadows: shadow(2, 2, 4),
    children: [i + 1 < depth ? `box${i + 1}` : 'words'],
  }));
  return board([...boxes, linked('words', 'https://example.com/deep', { width: 130 })]);
}

/** What the streams of a PDF hold, unpacked. */
function streams(body: string): string {
  let found = '';
  for (const match of body.matchAll(/stream\r?\n([\s\S]*?)endstream/g))
    try {
      found += inflateSync(Buffer.from(match[1] as string, 'latin1')).toString('latin1');
    } catch {
      // A picture or a font, packed in another way.
    }
  return found;
}

const pdf = async (document: DesignDocument) =>
  (await drawPdf(prepareFrame(document, 'board', 'pdf'), chosen())).toString('latin1');

async function raster(document: DesignDocument) {
  const staged = at('drawn.png');
  const made = await drawRaster(prepareFrame(document, 'board', 'png'), {
    format: 'png',
    scale: 1,
    staged,
    ...chosen(),
  });
  return { ...made, bytes: readFileSync(staged) };
}

async function open(browser: Browser, document: DesignDocument, width = 200, height = 120) {
  const file = at('page.html');
  writeFileSync(file, frameHtml(prepareFrame(document, 'board', 'html')));
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width, height },
  });
  const page = await context.newPage();
  await page.goto(pathToFileURL(file).href);
  return page;
}

/** How many pixels of a PNG are dark. */
async function dark(page: Page, bytes: Buffer): Promise<number> {
  const context = await page.context().browser()?.newContext();
  const reader = await (context as NonNullable<typeof context>).newPage();
  const count = await reader.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    let found = 0;
    for (let i = 0; i < pixels.length; i += 4) if ((pixels[i] as number) < 128) found += 1;
    return found;
  }, bytes.toString('base64'));
  await context?.close();
  return count;
}

test('text and links inside a shadowed card and artboard stay text and links in PDF', async () => {
  const document = board([
    {
      id: 'card',
      type: 'frame',
      x: 10,
      y: 10,
      width: 180,
      height: 60,
      fills: solid('#ffffff'),
      shadows: shadow(2, 4, 8),
      children: ['words'],
    },
    linked('words', 'https://example.com/here'),
  ]);
  const node = document.nodes.board as unknown as Record<string, unknown>;
  node.fills = solid('#f1f5f9');
  node.shadows = shadow(0, 2, 6);
  const body = await pdf(document);
  expect(body).toContain('/URI (https://example.com/here)');
  expect(streams(body)).toMatch(/\bT[jJ]\b/);
});

test('three shadowed boxes held in one another keep their link in PDF', async () => {
  const body = await pdf(nested(3));
  expect(body).toContain('/URI (https://example.com/deep)');
});

test('a PDF that runs out of time names no option it does not have', async () => {
  const failure = await drawPdf(prepareFrame(nested(1), 'board', 'pdf'), {
    ...chosen(),
    timeoutMs: 1,
  }).then(
    () => undefined,
    (error: { code: string; message: string }) => error,
  );
  expect(failure?.code).toBe('TIMEOUT');
  expect(failure?.message).toContain('raise --timeout');
  expect(failure?.message).not.toContain('--scale');
});

for (const grouped of [false, true])
  test(`the shadow of a ${grouped ? 'grouped ' : ''}layer outside the frame is drawn`, async ({
    browser,
  }) => {
    const caster = {
      id: 'caster',
      type: 'shape',
      shape: 'rectangle',
      x: -2000,
      y: 30,
      width: 60,
      height: 40,
      fills: solid('#000000'),
      shadows: shadow(2050, 0, 0),
    };
    const group = { id: 'held', type: 'group', x: 0, y: 0, width: 60, height: 40 };
    const document = board(grouped ? [{ ...group, children: ['caster'] }, caster] : [caster]);
    const picture = await raster(document);
    const page = await open(browser, document);
    const shot = await page.screenshot({ type: 'png' });
    expect(await dark(page, picture.bytes)).toBe(2400);
    expect(await dark(page, shot)).toBe(2400);
    await page.context().close();
  });

for (const [width, child] of [
  [100, 33.34],
  [100.0001, 33.33337],
] as const)
  test(`HTML breaks a row of ${width} as the design does`, async ({ browser }) => {
    const chips = ['a', 'b', 'c'].map((id) => ({
      id,
      type: 'shape',
      shape: 'rectangle',
      x: 0,
      y: 0,
      width: child,
      height: 30,
      fills: solid('#000000'),
    }));
    const document = board([
      {
        id: 'row',
        type: 'frame',
        x: 10,
        y: 10,
        width,
        height: 90,
        layout: { mode: 'row', wrap: true },
        children: ['a', 'b', 'c'],
      },
      ...chips,
    ]);
    const picture = await raster(document);
    const page = await open(browser, document);
    const places = await page.evaluate(() =>
      [...globalThis.document.querySelectorAll('.p rect, .p path')].map((shape) => {
        const box = shape.getBoundingClientRect();
        return [Math.round(box.x), Math.round(box.y)];
      }),
    );
    const shot = await page.screenshot({ type: 'png' });
    // Three chips that do not fit one row: two, then one.
    expect(new Set(places.map(([, y]) => y)).size).toBe(2);
    expect(await dark(page, shot)).toBeGreaterThan((await dark(page, picture.bytes)) * 0.98);
    await page.context().close();
  });

test('a link in HTML can be clicked under the box of a later layer', async ({ browser }) => {
  const document = board([
    linked('words', 'https://example.com/under', { x: 10, y: 10 }),
    {
      id: 'later',
      type: 'shape',
      shape: 'rectangle',
      x: 10,
      y: 60,
      width: 160,
      height: 30,
      fills: solid('#000000'),
      shadows: shadow(0, -10, 40),
    },
  ]);
  const page = await open(browser, document);
  const hit = await page.evaluate(() => {
    const link = globalThis.document.querySelector('a') as Element;
    const box = (link.querySelector('text') ?? link).getBoundingClientRect();
    const found = globalThis.document.elementFromPoint(box.x + 5, box.y + box.height / 2);
    return found?.closest('a') === link;
  });
  expect(hit).toBe(true);
  await page.context().close();
});

test('the SVG opens although a placeholder label holds a character XML cannot', async ({
  page,
}) => {
  const document = board([
    {
      id: 'chart',
      type: 'widget',
      x: 10,
      y: 10,
      width: 150,
      height: 60,
      ref: { kind: 'doc', document: 'a', block: 'a\u0001b' },
    },
  ]);
  const svg = frameSvg(prepareFrame(document, 'board', 'svg'));
  const errors = await page.evaluate(
    (source) =>
      new DOMParser().parseFromString(source, 'image/svg+xml').querySelectorAll('parsererror')
        .length,
    svg,
  );
  expect(errors).toBe(0);
});

test('a fourth shadowed box loses its link in PDF, as its report says', async () => {
  const body = await pdf(nested(4));
  expect(body).not.toContain('example.com/deep');
});

const RASTERIZER = (() => {
  try {
    execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** The page of a PDF as a PNG, one pixel for each CSS pixel. */
async function pdfPage(document: DesignDocument): Promise<Buffer> {
  writeFileSync(at('page.pdf'), await drawPdf(prepareFrame(document, 'board', 'pdf'), chosen()));
  execFileSync('pdftoppm', ['-r', '96', '-png', '-singlefile', at('page.pdf'), at('printed')]);
  return readFileSync(at('printed.png'));
}

/** Pixels of one kind of colour, from the row `below` down. */
async function count(
  browser: Browser,
  bytes: Buffer,
  kind: 'dark' | 'red' | 'blue' | 'any',
  below = 0,
): Promise<number> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const found = await page.evaluate(
    async ({ data, kind, below }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let total = 0;
      for (let i = below * image.width * 4; i < pixels.length; i += 4) {
        const [r, g, b] = [pixels[i] as number, pixels[i + 1] as number, pixels[i + 2] as number];
        if (
          kind === 'dark'
            ? r < 100 && g < 100 && b < 100
            : kind === 'red'
              ? r > 180 && g < 90 && b < 90
              : kind === 'blue'
                ? b > 180 && r < 90 && g < 140
                : r < 250 || g < 250 || b < 250
        )
          total += 1;
      }
      return total;
    },
    { data: bytes.toString('base64'), kind, below },
  );
  await context.close();
  return found;
}

/** One frame of a design as each visual format shows it, as pixels. */
async function everyFormat(
  browser: Browser,
  document: DesignDocument,
  size: { width: number; height: number },
): Promise<Record<string, Buffer>> {
  const context = await browser.newContext({ viewport: size });
  const page = await context.newPage();
  writeFileSync(at('drawn.svg'), frameSvg(prepareFrame(document, 'board', 'svg')));
  await page.goto(pathToFileURL(at('drawn.svg')).href);
  const svg = await page.screenshot({ type: 'png' });
  await context.close();
  const jpegFile = at('drawn.jpg');
  for (const file of [jpegFile, at('drawn.png'), at('page.pdf')]) rmSync(file, { force: true });
  await drawRaster(prepareFrame(document, 'board', 'jpeg'), {
    format: 'jpeg',
    scale: 1,
    staged: jpegFile,
    ...chosen(),
  });
  const html = await open(browser, document, size.width, size.height);
  const shot = await html.screenshot({ type: 'png' });
  await html.context().close();
  return {
    svg,
    png: (await raster(document)).bytes,
    jpeg: readFileSync(jpegFile),
    html: shot,
    ...(RASTERIZER ? { pdf: await pdfPage(document) } : {}),
  };
}

const card = (child: Record<string, unknown> & { id: string }) =>
  board(
    [
      {
        id: 'card',
        type: 'frame',
        x: 20,
        y: 20,
        width: 160,
        height: 60,
        fills: solid('#eef2ff'),
        shadows: [{ x: 4, y: 4, blur: 6, color: '#00000040' }],
        children: [child.id],
      },
      child,
    ],
    {},
    { width: 220, height: 300 },
  );
const small = { type: 'shape', shape: 'rectangle', x: 10, width: 40, height: 20 };
const OVERFLOWS = [
  [
    'overflowing text',
    'dark',
    text('over', 'one two three four five six seven eight nine ten eleven twelve', {
      x: 8,
      y: 8,
      width: 80,
      height: 40,
      textStyle: { fontSize: 20, color: '#000000' },
    }),
  ],
  [
    'an outside stroke',
    'red',
    {
      ...small,
      id: 'ringed',
      y: 30,
      fills: solid('#dc2626'),
      strokes: [{ paint: { kind: 'solid', color: '#dc2626' }, width: 40, align: 'outside' }],
    },
  ],
  [
    'the shadow of a layer',
    'blue',
    {
      ...small,
      id: 'caster',
      y: 10,
      fills: solid('#2563eb'),
      shadows: [{ x: 0, y: 90, blur: 0, color: '#2563eb' }],
    },
  ],
] as const;

for (const [what, colour, child] of OVERFLOWS)
  test(`every format shows ${what} that leaves a shadowed card`, async ({ browser }) => {
    const drawn = await everyFormat(browser, card(child), { width: 220, height: 300 });
    // The card ends at row 80 and its own shadow above row 97.
    const found: Record<string, number> = {};
    for (const [format, bytes] of Object.entries(drawn))
      found[format] = await count(browser, bytes, colour, 97);
    expect(found.png).toBeGreaterThan(200);
    for (const [format, total] of Object.entries(found)) {
      expect(total, `${format} ${JSON.stringify(found)}`).toBeGreaterThan((found.png ?? 0) * 0.85);
      expect(total, `${format} ${JSON.stringify(found)}`).toBeLessThan((found.png ?? 0) * 1.15);
    }
    if (!RASTERIZER) test.info().annotations.push({ type: 'unchecked', description: 'PDF pixels' });
  });

const SIDES = [
  ['top', { x: 60, y: -22 }, { x: 0, y: 12 }],
  ['left', { x: -62, y: 60 }, { x: 12, y: 0 }],
  ['right', { x: 202, y: 60 }, { x: -12, y: 0 }],
  ['bottom', { x: 60, y: 162 }, { x: 0, y: -12 }],
] as const;

for (const [side, place, offset] of SIDES)
  test(`a layer past the ${side} edge with an inner spread shadow leaves every format blank`, async ({
    browser,
  }) => {
    const document = board(
      [
        {
          id: 'gone',
          type: 'shape',
          shape: 'rectangle',
          ...place,
          width: 60,
          height: 20,
          fills: solid('#2563eb'),
          shadows: [{ ...offset, blur: 0, spread: 12, inset: true, color: '#ff000090' }],
        },
      ],
      {},
      { width: 200, height: 160 },
    );
    const drawn = await everyFormat(browser, document, { width: 200, height: 160 });
    for (const [format, bytes] of Object.entries(drawn))
      expect(await count(browser, bytes, 'any'), format).toBe(0);
  });

/** How many pixels of two PNGs of one size differ by more than edge smoothing does. */
async function differing(browser: Browser, a: Buffer, b: Buffer): Promise<number> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const found = await page.evaluate(
    async (files) => {
      const read = async (data: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height).data;
      };
      const [one, two] = await Promise.all(files.map(read));
      if (!one || !two || one.length !== two.length) return -1;
      let total = 0;
      for (let i = 0; i < one.length; i += 4)
        if ([0, 1, 2].some((c) => Math.abs((one[i + c] as number) - (two[i + c] as number)) > 24))
          total += 1;
      return total;
    },
    [a.toString('base64'), b.toString('base64')],
  );
  await context.close();
  return found;
}

const vignette = (spread: number) => [
  { x: 0, y: 0, blur: 24, spread, inset: true, color: '#000000' },
];
const fill = {
  id: 'cover',
  type: 'shape',
  shape: 'rectangle',
  x: 0,
  y: 0,
  width: 160,
  height: 100,
};

/** A white box with an inner shadow, all covered by what it holds. */
function shaded(on: 'frame' | 'artboard', clip: boolean, spread: number): DesignDocument {
  const held = [
    { ...fill, fills: solid('#f59e0b') },
    linked('words', 'https://example.com/under', { x: 4, y: 6, width: 150 }),
    text('plain', 'select these', { x: 4, y: 60, width: 150, height: 30 }),
  ];
  const children = held.map((node) => node.id);
  const box = { fills: solid('#ffffff'), shadows: vignette(spread), clip };
  const size = { width: 160, height: 100 };
  if (on === 'artboard') {
    const document = board(held, {}, size);
    Object.assign(document.nodes.board as object, box);
    return document;
  }
  const framed = { id: 'framed', type: 'frame', x: 40, y: 30, ...size, ...box, children };
  return board([framed, ...held], {}, { width: 240, height: 160 });
}

for (const on of ['frame', 'artboard'] as const)
  for (const clip of [false, true])
    for (const spread of [0, 6])
      test(`HTML lays the inner shadow of a ${clip ? 'clipping ' : ''}${on} over what it holds, spread ${spread}`, async ({
        browser,
      }) => {
        const document = shaded(on, clip, spread);
        const size = on === 'frame' ? { width: 240, height: 160 } : { width: 160, height: 100 };
        const drawn = await everyFormat(browser, document, size);
        expect(await differing(browser, drawn.html as Buffer, drawn.svg as Buffer)).toBeLessThan(
          60,
        );

        const page = await open(browser, document, size.width, size.height);
        const words = page.locator('a text').first();
        const at = await words.boundingBox();
        if (!at) throw new Error('the link is not shown');
        // What a click there reaches, and what a drag across the words selects.
        const hit = await page.evaluate(
          ([x, y]) =>
            window.document
              .elementFromPoint(x as number, y as number)
              ?.closest('a')
              ?.getAttribute('href'),
          [at.x + 6, at.y + at.height / 2],
        );
        expect(hit).toBe('https://example.com/under');
        const plain = await page.locator('text', { hasText: 'select' }).boundingBox();
        if (!plain) throw new Error('the text is not shown');
        await page.mouse.dblclick(plain.x + 8, plain.y + plain.height / 2);
        expect(await page.evaluate(() => String(getSelection()))).toContain('select');
        await page.context().close();
      });

/** A shadowed card holding a shadowed chip whose outline runs far past its box. */
const chips = (outer: boolean) =>
  board(
    [
      {
        id: 'outer',
        type: 'frame',
        x: 20,
        y: 20,
        width: 100,
        height: 100,
        fills: solid('#ffffff'),
        ...(outer ? { shadows: [{ x: 2, y: 2, blur: 2, color: '#00000060' }] } : {}),
        children: ['inner'],
      },
      {
        id: 'inner',
        type: 'frame',
        x: 30,
        y: 30,
        width: 40,
        height: 40,
        fills: solid('#ffffff'),
        shadows: [{ x: 150, y: 0, blur: 0, color: '#ff0000' }],
        children: ['ringed'],
      },
      {
        id: 'ringed',
        type: 'shape',
        shape: 'rectangle',
        x: 0,
        y: 0,
        width: 40,
        height: 40,
        fills: solid('#2563eb'),
        strokes: [{ paint: { kind: 'solid', color: '#2563eb' }, width: 20, align: 'outside' }],
      },
    ],
    {},
    { width: 320, height: 140 },
  );

test('a shadow that a layer inside a shadowed card casts from its overflow is whole', async ({
  browser,
}) => {
  const size = { width: 320, height: 140 };
  const whole = await everyFormat(browser, chips(false), size);
  const drawn = await everyFormat(browser, chips(true), size);
  for (const [format, bytes] of Object.entries(drawn)) {
    const all = await count(browser, whole[format] as Buffer, 'red');
    expect(all, format).toBeGreaterThan(5000);
    expect(await count(browser, bytes, 'red'), format).toBeGreaterThan(all * 0.98);
  }
});

// At 11 the outline just meets the room the card's own shadow already has.
for (const width of [11, 12])
  test(`an inner shadow follows content that leaves its frame by ${width}`, async ({ browser }) => {
    const document = board(
      [
        {
          id: 'framed',
          type: 'frame',
          x: 50,
          y: 30,
          width: 60,
          height: 60,
          fills: solid('#ffffff'),
          shadows: [{ x: 10, y: 0, blur: 0, inset: true, color: '#ff0000' }],
          children: ['ringed'],
        },
        {
          id: 'ringed',
          type: 'shape',
          shape: 'rectangle',
          x: 0,
          y: 10,
          width: 40,
          height: 40,
          fills: solid('#2563eb'),
          strokes: [{ paint: { kind: 'solid', color: '#2563eb' }, width, align: 'outside' }],
        },
      ],
      {},
      { width: 160, height: 120 },
    );
    const drawn = await everyFormat(browser, document, { width: 160, height: 120 });
    for (const [format, bytes] of Object.entries(drawn))
      expect(await count(browser, bytes, 'red'), format).toBeGreaterThan(500);
  });

/** A frame with spread shadows, around an outline that leaves it by 40 on every side. */
const wide = (shadows: Array<Record<string, unknown>>) =>
  board(
    [
      {
        id: 'framed',
        type: 'frame',
        x: 60,
        y: 60,
        width: 60,
        height: 60,
        fills: solid('#ffffff'),
        shadows,
        children: ['ringed'],
      },
      {
        id: 'ringed',
        type: 'shape',
        shape: 'rectangle',
        x: 0,
        y: 0,
        width: 60,
        height: 60,
        fills: solid('#2563eb'),
        strokes: [{ paint: { kind: 'solid', color: '#2563eb' }, width: 40, align: 'outside' }],
      },
    ],
    {},
    { width: 280, height: 200 },
  );
const inner = { x: 30, y: 0, blur: 0, spread: 2, inset: true, color: '#ff0000' };
for (const [what, shadows, least] of [
  // All but the 56 by 56 hole of the shadow, out of 19600 pixels.
  ['an inner spread shadow lies over all of', [inner], 16000],
  // 100 columns of the shadow lie right of the outline, beside the inner one.
  [
    'the outer shadow beside a spread one is cast by all of',
    [
      { x: 100, y: 0, blur: 0, color: '#ff0000' },
      { ...inner, color: '#00ff00' },
    ],
    13500,
  ],
] as const)
  test(`${what} the content that leaves its frame`, async ({ browser }) => {
    const size = { width: 280, height: 200 };
    const drawn = await everyFormat(browser, wide([...shadows]), size);
    for (const [format, bytes] of Object.entries(drawn))
      expect(await count(browser, bytes, 'red'), format).toBeGreaterThan(least);
  });
