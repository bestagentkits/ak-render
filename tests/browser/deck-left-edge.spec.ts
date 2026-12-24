/**
 * The words of a slide's left column start where the accent bar, a chart's title
 * and the footer start.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

test.use({ viewport: { width: 1280, height: 720 } });

test('titles and body start at the left edge of the bar and the chart', async ({ page }) => {
  const made = compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'Edge', lang: 'en' },
    slides: [
      {
        id: 'c',
        layout: 'chart',
        objects: [
          { type: 'text', slot: 'title', text: 'Revenue' },
          {
            type: 'chart',
            slot: 'chart',
            chart: 'line',
            title: 'By quarter',
            categories: ['a', 'b'],
            series: [{ name: 's', values: [1, 2] }],
          },
        ],
      },
      {
        id: 'b',
        layout: 'title-content',
        objects: [
          { type: 'text', slot: 'title', text: 'Plan' },
          { type: 'text', slot: 'body', text: 'First we listen.' },
        ],
      },
    ],
  });
  const file = test.info().outputPath('edge.html');
  writeFileSync(file, made.html);
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
  const lefts = await page.locator('.ak-slide').evaluateAll((slides) =>
    slides.flatMap((slide) => {
      slide.classList.add('is-current');
      const origin = (slide.querySelector('.ak-stage') as HTMLElement).getBoundingClientRect();
      return [...slide.querySelectorAll('.ak-rule, .ak-obj-text > *, .ak-plot-title')].map((e) => {
        const range = document.createRange();
        range.selectNodeContents(e);
        const box = e.matches('.ak-rule') ? e.getBoundingClientRect() : range.getClientRects()[0];
        return Math.round((box as DOMRect).left - origin.left);
      });
    }),
  );
  expect(lefts.length).toBe(6);
  expect(new Set(lefts)).toEqual(new Set([80]));
});

test('captions and comparison cards end where the title does', async ({ page }) => {
  const made = compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'Edge', lang: 'en' },
    slides: [
      {
        id: 'a',
        layout: 'chart',
        objects: [{ type: 'text', slot: 'caption', text: 'Source: ledger' }],
      },
      {
        id: 'b',
        layout: 'comparison',
        objects: [
          { type: 'text', slot: 'left', text: 'Before\nManual' },
          { type: 'text', slot: 'right', text: 'After\nLive' },
        ],
      },
    ],
  });
  const file = test.info().outputPath('cards.html');
  writeFileSync(file, made.html);
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
  const edges = await page.locator('.ak-slide').evaluateAll((slides) =>
    slides.map((slide) => {
      slide.classList.add('is-current');
      const origin = (slide.querySelector('.ak-stage') as HTMLElement).getBoundingClientRect();
      return [...slide.querySelectorAll('.ak-obj-text')].map((e) => {
        const box = e.getBoundingClientRect();
        const card = getComputedStyle(e, '::before');
        if (card.content === 'none') {
          const range = document.createRange();
          range.selectNodeContents(e.firstElementChild as Element);
          return [Math.round((range.getClientRects()[0] as DOMRect).left - origin.left)];
        }
        const left = box.left - origin.left + Number.parseFloat(card.left);
        return [
          Math.round(left),
          Math.round(box.right - origin.left - Number.parseFloat(card.right)),
        ];
      });
    }),
  );
  expect(edges).toEqual([
    [[80]],
    [
      [80, 632],
      [648, 1200],
    ],
  ]);
});
