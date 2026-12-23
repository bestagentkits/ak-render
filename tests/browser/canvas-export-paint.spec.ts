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
