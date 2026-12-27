/** Design frames on slides: fitted, readable and offline in every view. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { embedFrame } from '../../src/canvas/bridge/refresh.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { designText, full, PAGE } from '../unit/canvas-bridge-fixtures.js';

const spec = parse(readFileSync('fixtures/pages/canvas-frame.yaml', 'utf8'));
const { widgets: _widgets, ...block } = spec.blocks.at(-1);
type Rect = { x: number; y: number; width: number; height: number };
const WORDS = [
  'How a release ships',
  'Draft the change',
  'Review it twice',
  'Ship to staging',
  'revenue',
  'Read the full report',
];
const title = (text: string) => ({
  type: 'text',
  text,
  slot: 'title',
});
const frame = (x: number, y: number, w: number, h: number) => ({
  type: 'block',
  block,
  frame: { x, y, w, h },
});

const { html } = compileDeck({
  kind: 'deck',
  version: 1,
  meta: { title: 'Release path' },
  assets: spec.assets,
  slides: [
    {
      id: 'one',
      layout: 'title-content',
      objects: [title('One drawing'), frame(80, 200, 1120, 470)],
    },
    {
      id: 'two',
      layout: 'title-content',
      background: 'accent',
      objects: [title('Twice on one slide'), frame(80, 200, 540, 420), frame(660, 200, 540, 300)],
    },
  ],
});

async function open(page: Page, hash = '', deck = html): Promise<string[]> {
  const file = test.info().outputPath('deck.html');
  writeFileSync(file, deck);
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('request', (r) => {
    if (!/^(file|data):/.test(r.url())) problems.push(`request ${r.url()}`);
  });
  await page.goto(pathToFileURL(file).href + hash);
  return problems;
}

/** Each drawing keeps its proportions and stays inside its object box. */
async function fitted(page: Page, selector: string, count: number): Promise<void> {
  const found = await page.locator(selector).evaluateAll((objects) =>
    objects.map((object) => {
      const box = object.getBoundingClientRect();
      const art = object.querySelector('svg.ak-canvas-art') as SVGSVGElement;
      const drawn = art.getBoundingClientRect();
      const view = art.viewBox.baseVal;
      const parts = [art, ...object.querySelectorAll('figcaption,.ak-canvas-links')];
      return {
        off: drawn.width / drawn.height - view.width / view.height,
        width: drawn.width / box.width,
        height: drawn.height / box.height,
        outside: parts.filter((part) => {
          const r = part.getBoundingClientRect();
          return (
            r.left < box.left - 1 ||
            r.right > box.right + 1 ||
            r.top < box.top - 1 ||
            r.bottom > box.bottom + 1
          );
        }).length,
      };
    }),
  );
  expect(found).toHaveLength(count);
  for (const one of found) {
    expect(Math.abs(one.off)).toBeLessThan(0.02);
    expect(one.outside).toBe(0);
    expect(Math.max(one.width, one.height)).toBeGreaterThan(0.75);
  }
}

async function unique(page: Page): Promise<void> {
  const ids = await page.locator('[id]').evaluateAll((all) => all.map((e) => e.id));
  expect(ids.length).toBe(new Set(ids).size);
}

for (const scheme of ['light', 'dark'] as const) {
  for (const [width, height] of [
    [1440, 900],
    [375, 800],
  ] as const) {
    test(`fits and reads at ${width} px in ${scheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const problems = await open(page);
      await unique(page);
      const slides = width > 600 ? ['one', 'two'] : ['one'];
      for (const [i, id] of slides.entries()) {
        if (i > 0) await page.keyboard.press('ArrowRight');
        const current = page.locator('.ak-slide.is-current');
        await expect(current).toHaveAttribute('data-ak-slide', id);
        const art = current.getByRole('img', { name: /^A release goes/ }).first();
        await expect(art).toBeVisible();
        await expect(current.locator('.ak-canvas .ak-sr').first().locator('li')).toHaveText(WORDS);
        await expect(
          current.getByRole('link', { name: 'Read the full report' }).first(),
        ).toBeVisible();
        if (width > 600) await fitted(page, '.ak-slide.is-current .ak-has-frame', i + 1);
        await page.screenshot({ path: test.info().outputPath(`${id}-${width}-${scheme}.png`) });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      expect(problems).toEqual([]);
    });
  }
}

async function still(browser: Browser, width: number) {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width, height: 900 },
  });
  const page = await context.newPage();
  return { context, page, problems: await open(page) };
}

test('shows every frame without scripts and on paper', async ({ browser }) => {
  const { context, page, problems } = await still(browser, 1280);
  await expect(page.getByRole('img', { name: /^A release goes/ })).toHaveCount(3);
  await fitted(page, '.ak-has-frame', 3);
  await page.screenshot({ path: test.info().outputPath('no-script.png'), fullPage: true });
  await page.emulateMedia({ media: 'print' });
  await fitted(page, '.ak-has-frame', 3);
  await page.screenshot({ path: test.info().outputPath('print.png'), fullPage: true });
  expect(problems).toEqual([]);
  await context.close();
});

test('keeps the drawing inside a phone without scripts', async ({ browser }) => {
  const { context, page, problems } = await still(browser, 375);
  for (const art of await page.locator('svg.ak-canvas-art').all()) {
    const box = await art.boundingBox();
    expect(box?.width).toBeGreaterThan(200);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(375);
    expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(2, 1);
  }
  await page.screenshot({ path: test.info().outputPath('phone.png'), fullPage: true });
  expect(problems).toEqual([]);
  await context.close();
});

/** A frame of `size` holding `words`, pinned as a block and its assets. */
function pinned(size: { width: number; height: number }, words: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ak-deck-frame-'));
  try {
    const host = join(dir, 'page.yaml');
    const design = join(dir, 'art.akdesign');
    writeFileSync(host, PAGE);
    writeFileSync(design, designText(full(words, size)));
    embedFrame(host, { design, frame: 'board', alt: 'A plan' });
    const page = parse(readFileSync(host, 'utf8'));
    return { block: page.blocks.at(-1), assets: page.assets };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const deckOf = (
  assets: unknown,
  background: string,
  box: { x: number; y: number; w: number; h: number },
  ...blocks: object[]
) =>
  compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'Frames' },
    assets,
    slides: blocks.map((each, i) => ({
      id: `s${i + 1}`,
      layout: 'blank',
      background,
      objects: [{ type: 'block', block: each, frame: box }],
    })),
  }).html;

test('draws labels in the same place under a right-to-left name', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { block: one, assets } = pinned(
    { width: 320, height: 200 },
    '\u05E9\u05DC\u05D5\u05DD plan',
  );
  const box = { x: 320, y: 160, w: 640, h: 400 };
  const deck = deckOf(assets, 'background', box, one, {
    ...one,
    alt: '\u05EA\u05D5\u05DB\u05E0\u05D9\u05EA',
  });
  const problems = await open(page, '', deck);
  const places = () =>
    page.locator('.ak-slide.is-current svg.ak-canvas-art').evaluate((art) => {
      const from = art.getBoundingClientRect();
      return [...art.querySelectorAll('text')].map((text) => {
        const r = text.getBoundingClientRect();
        return [Math.round(r.x - from.x), Math.round(r.y - from.y), Math.round(r.width)];
      });
    });
  const english = await places();
  expect(english.length).toBeGreaterThan(1);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.ak-slide.is-current .ak-widget')).toHaveAttribute('dir', 'rtl');
  expect(await places()).toEqual(english);
  await page.screenshot({ path: test.info().outputPath('rtl.png') });
  expect(problems).toEqual([]);
});

test('a panel is no larger than the drawing it holds', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { block: phone, assets } = pinned({ width: 390, height: 844 }, 'Phone');
  const box = { x: 80, y: 120, w: 1120, h: 560 };
  const problems = await open(
    page,
    '',
    deckOf(assets, 'accent', box, { ...phone, caption: 'One' }),
  );
  const stage = (await page.locator('.ak-slide.is-current .ak-stage').boundingBox()) as Rect;
  const panel = (await page.locator('.ak-slide.is-current .ak-has-frame').boundingBox()) as Rect;
  const art = (await page.locator('.ak-slide.is-current svg.ak-canvas-art').boundingBox()) as Rect;
  const unit = stage.width / 1280;
  expect(panel.width / art.width).toBeLessThan(1.1);
  expect(art.height / unit).toBeGreaterThan(490);
  // It stays in the middle of the box it was given, and starts where the box does.
  expect((panel.y - stage.y) / unit).toBeCloseTo(box.y, 0);
  expect((panel.x + panel.width / 2 - stage.x) / unit).toBeCloseTo(box.x + box.w / 2, 0);
  await fitted(page, '.ak-slide.is-current .ak-has-frame', 1);
  await page.screenshot({ path: test.info().outputPath('panel.png') });
  // A tall drawing keeps its natural phone width. Stretching the panel to
  // the full column leaves just a narrow stripe of accent on either side.
  for (const width of [600, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const column = page.locator('.ak-slide.is-current .ak-has-frame');
    const paper = (await column.boundingBox()) as Rect;
    const drawing = (await column.locator('svg.ak-canvas-art').boundingBox()) as Rect;
    expect(drawing.width).toBeCloseTo((390 * box.h) / 844, 0);
    expect(paper.width / drawing.width).toBeLessThan(1.1);
    expect(paper.x + paper.width / 2).toBeCloseTo(width / 2, 0);
    await fitted(page, '.ak-slide.is-current .ak-has-frame', 1);
    await page.screenshot({ path: test.info().outputPath(`panel-${width}.png`) });
  }
  expect(problems).toEqual([]);
});

test('a drawing in the full-height slot sits as high on a panel as without one', async ({
  page,
}) => {
  const slide = (id: string, background?: string) => ({
    id,
    layout: 'image-story',
    ...(background ? { background } : {}),
    objects: [title('A picture'), { type: 'block', slot: 'media', block }],
  });
  const deck = compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'Release path' },
    assets: spec.assets,
    slides: [slide('plain'), slide('tinted', 'accent')],
  }).html;
  await page.setViewportSize({ width: 1280, height: 720 });
  const top = async (id: string) => {
    await open(page, `#${id}`, deck);
    await page.waitForTimeout(600);
    const art = await page.locator(`#s-${id} svg.ak-canvas-art`).boundingBox();
    return (art as Rect).y;
  };
  const plain = await top('plain');
  await page.goto('about:blank');
  expect(Math.abs((await top('tinted')) - plain)).toBeLessThan(2);
});

test('the control bar leaves the full-height slots clear at 1280 by 720', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#one');
  const bar = await page.locator('body > .ak-bar').boundingBox();
  // Content slots end 656 units down the 720 unit stage.
  expect((bar as Rect).y).toBeGreaterThanOrEqual(656);
});
