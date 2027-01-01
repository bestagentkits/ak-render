import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * Figures, labels and attributions longer than their room: a number stays on
 * one line and shrinks to its cell, a phrase breaks only between words, and no
 * page scrolls sideways.
 */

const workspace = browserWorkspace('long-figures');
const WIDTHS = [320, 390, 481, 768, 1024, 1440] as const;
const WORD = 'Abcdefghij'.repeat(6);

const doc = (blocks: unknown[], preset?: string) => ({
  version: 1,
  meta: { title: 'Long figures' },
  ...(preset === undefined ? {} : { theme: { preset } }),
  blocks,
});

const FIGURES = {
  type: 'stats',
  items: [
    { label: 'Downloads', value: '$1,250,000' },
    { label: 'Requests', value: '42,000,000,000' },
    { label: 'Linked', value: '€3,400,000', href: 'https://example.com/figures' },
    { label: 'Score', value: '60' },
    { label: 'Checks', value: '12 of 14' },
  ],
};

async function open(page: Page, name: string, spec: unknown, width: number): Promise<void> {
  const target = workspace.write(name, compile(spec as never).html);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Every word of every figure: how many lines it takes and whether it stays in its cell. */
const words = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.ak-stat dd')].flatMap((value) => {
      const cell = value.closest('.ak-stat')?.getBoundingClientRect();
      const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
      const found: { word: string; lines: number; inside: boolean }[] = [];
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        for (const match of (node.textContent ?? '').matchAll(/\S+/gu)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const rects = [...range.getClientRects()];
          found.push({
            word: match[0],
            lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
            inside: rects.every(
              (rect) =>
                rect.left >= (cell?.left ?? 0) - 0.5 && rect.right <= (cell?.right ?? 0) + 0.5,
            ),
          });
        }
      }
      return found;
    }),
  );

/** The widest amount by which any stats grid hides content of its own. */
const clipped = (page: Page) =>
  page.$$eval('.ak-stats', (grids) =>
    Math.max(...grids.map((grid) => grid.scrollWidth - grid.clientWidth)),
  );

for (const preset of [undefined, 'crimson-press', 'terminal-mono', 'data-console']) {
  test(`a long figure stays on one line in its cell (${preset ?? 'default'})`, async ({ page }) => {
    await open(page, `figures-${preset ?? 'default'}`, doc([FIGURES], preset), 320);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      const found = await words(page);
      expect(found.map((entry) => entry.word)).toContain('42,000,000,000');
      for (const entry of found) {
        expect(entry.lines, `${entry.word} at ${width}px`).toBe(1);
        expect(entry.inside, `${entry.word} stays in its cell at ${width}px`).toBe(true);
      }
      expect(await clipped(page), `clipped at ${width}px`).toBeLessThanOrEqual(0);
      expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

// A fitted figure with room to spare is capped at exactly the theme's own size,
// read here by taking the fit off the same list.
for (const preset of [undefined, 'crimson-press']) {
  test(`a figure with room to spare keeps the theme size (${preset ?? 'default'})`, async ({
    page,
  }) => {
    const roomy = doc(
      [
        {
          type: 'stats',
          items: [
            { label: 'Score', value: '60' },
            { label: 'Share', value: '99.9%' },
          ],
        },
      ],
      preset,
    );
    await open(page, `roomy-${preset ?? 'default'}`, roomy, 390);
    await expect(page.locator('.ak-stats[data-ak-fit]')).toHaveCount(1);
    for (const width of [390, 600, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const [fitted, theme] = await page.$eval('.ak-stats', (list) => {
        const size = () =>
          [...list.querySelectorAll('dd')].map((value) => getComputedStyle(value).fontSize);
        const now = size();
        list.removeAttribute('data-ak-fit');
        const plain = size();
        list.setAttribute('data-ak-fit', '');
        return [now, plain];
      });
      expect(fitted, `at ${width}px`).toEqual(theme);
    }
  });
}

test('a long unbroken label and attribution stay inside the page', async ({ page }) => {
  const spec = doc([
    {
      type: 'stats',
      items: [
        { label: WORD, value: '12' },
        { label: 'Ok', value: '3' },
      ],
    },
    { type: 'quote', text: 'Short quote.', cite: WORD },
    { type: 'stats', items: [{ label: 'One word', value: WORD }] },
  ]);
  await open(page, 'words', spec, 320);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    expect(await clipped(page), `clipped at ${width}px`).toBeLessThanOrEqual(0);
    const spill = await page.$$eval('.ak-stat dt, .ak-stat dd, .ak-quote cite', (boxes) =>
      boxes.map((box) => box.scrollWidth - box.clientWidth),
    );
    expect(Math.max(...spill), `text outside its box at ${width}px`).toBeLessThanOrEqual(1);
  }
});

test('a fitted figure still counts up and settles on the authored value', async ({ page }) => {
  const spec = doc([{ type: 'stats', items: [{ label: 'Downloads', value: '1,250,000' }] }]);
  const target = workspace.write('count', compile(spec as never).html);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
  const value = page.locator('.ak-stat dd');
  await expect(value.locator('[aria-hidden="true"]')).toHaveCount(1);
  await expect(value.locator('[aria-hidden="true"]')).toHaveCount(0);
  await expect(value).toHaveText('1,250,000');
});
