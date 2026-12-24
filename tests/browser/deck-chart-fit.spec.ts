/**
 * Chart text stays inside its own box: long titles do not run over the plot and
 * a monospace theme's labels are measured with the face they are set in.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

test.use({ viewport: { width: 1280, height: 720 } });

const CATEGORIES = ['Garbage collection in the gateway process', 'Cross-zone network', 'Disk'];
const chart = (slot: string, title?: string) => ({
  type: 'chart',
  slot,
  chart: 'bar',
  ...(title === undefined ? {} : { title }),
  categories: CATEGORIES,
  series: [{ name: 'Latency', values: [42, 31, 8] }],
});

async function open(page: Page, theme: string, layout: string, objects: object[]): Promise<void> {
  const file = test.info().outputPath('chart.html');
  const deck = {
    kind: 'deck',
    version: 1,
    theme,
    meta: { title: 'Charts' },
    slides: [{ id: 'a', layout, objects }],
  };
  writeFileSync(file, compileDeck(deck, { allowOverflow: true }).html);
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
}

const heading = { type: 'text', slot: 'title', text: 'Latency' };
const note = { type: 'text', slot: 'left', text: 'Now\nShip it.' };

for (const [layout, slot] of [
  ['title-content', 'body'],
  ['comparison', 'right'],
] as const) {
  test(`monospace chart labels stay inside a ${layout} chart`, async ({ page }) => {
    await open(page, 'terminal-mono', layout, [
      heading,
      ...(slot === 'right' ? [note] : []),
      chart(slot),
    ]);
    const outside = await page.locator('.ak-deck-chart').evaluate((root) => {
      const box = root.getBoundingClientRect();
      return [...root.querySelectorAll('.ak-plot--wide text')]
        .map((text) => ({ text: text.textContent, r: text.getBoundingClientRect() }))
        .filter(({ r }) => r.left < box.left - 1 || r.right > box.right + 1)
        .map(({ text, r }) => `${text} ${Math.round(r.left)}..${Math.round(r.right)}`);
    });
    expect(outside).toEqual([]);
  });
}

const LONG =
  'Monthly recurring revenue by region, after refunds and currency conversion, compared with the plan agreed by the leadership team';

for (const [layout, slot] of [
  ['title-content', 'body'],
  ['comparison', 'left'],
] as const) {
  test(`a long chart title stays above the plot in a ${layout} chart`, async ({ page }) => {
    await open(page, 'editorial', layout, [heading, chart(slot, LONG)]);
    const { title, plot, box, chartBox } = await page.locator('.ak-deck-chart').evaluate((root) => {
      const bottom = (s: string) => root.querySelector(s)!.getBoundingClientRect().bottom;
      const title = root.querySelector('.ak-plot-title')!;
      // The words, not the box: overflowing text leaves a fixed box as it was.
      const words = document.createRange();
      words.selectNodeContents(title);
      return {
        title: Math.max(...[...words.getClientRects()].map((r) => r.bottom)),
        plot: root.querySelector('.ak-plot--wide')!.getBoundingClientRect().top,
        box: bottom('.ak-plot--wide'),
        chartBox: root.getBoundingClientRect().bottom,
      };
    });
    expect(title).toBeLessThanOrEqual(plot + 1);
    expect(box).toBeLessThanOrEqual(chartBox + 1);
  });
}
