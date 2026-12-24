/** Design frames on slides: fitted, readable and offline in every view. */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { compileDeck } from '../../src/deck/html/compile.js';

const spec = parse(readFileSync('fixtures/pages/canvas-frame.yaml', 'utf8'));
const { widgets: _widgets, ...block } = spec.blocks.at(-1);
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

async function open(page: Page, hash = ''): Promise<string[]> {
  const file = test.info().outputPath('deck.html');
  writeFileSync(file, html);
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
