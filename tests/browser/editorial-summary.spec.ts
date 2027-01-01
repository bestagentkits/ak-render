import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * A front page with a summary rail, numbered highlights, linked figures and a
 * ranked list: where the regions sit, that every link lands, and that each link
 * is large enough to touch on a phone.
 */

const pagesDir = fileURLToPath(new URL('../../fixtures/pages/', import.meta.url));
const workspace = browserWorkspace('editorial-summary');
const PAGES = ['news-front-rail', 'report-summary'] as const;
const LINKS = '.ak-stat-link, .ak-digest-title-line a';

async function open(page: Page, name: string, width: number): Promise<void> {
  const html = compile(readFileSync(`${pagesDir}${name}.yaml`, 'utf8')).html;
  const target = workspace.write(`${name}-${width}`, html);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
}

const regions = (page: Page) =>
  page.evaluate(() =>
    ['.ak-bs-rail', '.ak-bs-lead', '.ak-bs-aside'].map((selector) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      if (rect === undefined) throw new Error(`no ${selector}`);
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    }),
  );

for (const name of PAGES) {
  test.describe(name, () => {
    test('reads rail, lead, aside across a desktop', async ({ page }) => {
      await open(page, name, 1440);
      const [rail, lead, aside] = await regions(page);
      expect(rail?.right).toBeLessThanOrEqual((lead?.left ?? 0) + 1);
      expect(lead?.right).toBeLessThanOrEqual((aside?.left ?? 0) + 1);
      // The blocks of the aside share its width.
      const widths = await page.$$eval('.ak-bs-aside > .ak-digest', (blocks) =>
        blocks.map((block) => Math.round(block.getBoundingClientRect().width)),
      );
      expect(new Set(widths).size).toBeLessThanOrEqual(1);
    });

    test('puts the rail beside the lead on a tablet, the aside below', async ({ page }) => {
      await open(page, name, 768);
      const [rail, lead, aside] = await regions(page);
      expect(rail?.right).toBeLessThanOrEqual((lead?.left ?? 0) + 1);
      expect(aside?.top).toBeGreaterThanOrEqual((lead?.bottom ?? 0) - 1);
    });

    for (const width of [320, 390]) {
      test(`is one column in reading order with full targets at ${width}px`, async ({ page }) => {
        await open(page, name, width);
        const [rail, lead, aside] = await regions(page);
        expect(lead?.top).toBeGreaterThanOrEqual((rail?.bottom ?? 0) - 1);
        expect(aside?.top).toBeGreaterThanOrEqual((lead?.bottom ?? 0) - 1);
        const boxes = await page.$$eval(LINKS, (links) =>
          links.map((link) => {
            const rect = link.getBoundingClientRect();
            return {
              text: link.textContent,
              width: rect.width,
              top: rect.top,
              bottom: rect.bottom,
            };
          }),
        );
        expect(boxes.length).toBeGreaterThan(0);
        for (const box of boxes) {
          expect(box.width, `${box.text} width`).toBeGreaterThanOrEqual(44);
          expect(box.bottom - box.top, `${box.text} height`).toBeGreaterThanOrEqual(44);
        }
        // No two headline targets of one list share any height.
        const overlaps = await page.$$eval('.ak-digest-list', (lists) =>
          lists.flatMap((list) => {
            const rects = [...list.querySelectorAll('.ak-digest-title-line a')].map((link) =>
              link.getBoundingClientRect(),
            );
            return rects.filter((rect, index) => rect.top < (rects[index - 1]?.bottom ?? 0) - 0.5);
          }),
        );
        expect(overlaps).toHaveLength(0);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    }

    test('lands every highlight, ranked and figure link on an element', async ({ page }) => {
      await open(page, name, 1440);
      const dangling = await page.$$eval(LINKS, (links) =>
        links
          .map((link) => link.getAttribute('href') ?? '')
          .filter(
            (href) => !href.startsWith('#') || document.getElementById(href.slice(1)) === null,
          ),
      );
      expect(dangling).toEqual([]);
      expect(await page.locator('body [style]').count()).toBe(0);
    });
  });
}
