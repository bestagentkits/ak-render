import { join } from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { exportPage } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { atEveryShot } from './at-every-shot.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * The side column of `main-aside` and `rail-layout` stays in view on a wide
 * screen. One with links that is taller than the window is capped to it and
 * scrolls by itself, so a link focused in it is never held out of sight.
 */

const workspace = browserWorkspace('side-column');

const links = (count: number) => ({
  type: 'digest-list',
  title: 'Related',
  items: Array.from({ length: count }, (_, index) => ({
    title: `Release note ${index + 1} explains what changed for operators`,
    href: `#note-${index + 1}`,
  })),
});

const unlinked = {
  type: 'key-value',
  title: 'Facts',
  items: Array.from({ length: 24 }, (_, index) => ({
    key: `Fact ${index + 1}`,
    value: 'Recorded by the release job',
  })),
};

const main = Array.from({ length: 40 }, (_, index) => ({
  type: 'text',
  text: `Paragraph ${index + 1}. The main column runs well past the end of the column beside it, so that column stays in view while this one is read. It says what changed, who it touches, what an operator does next and when the change reaches every region, at enough length to fill several lines of a wide column.`,
}));

const LAYOUTS = [
  { type: 'main-aside', slot: 'aside', column: '.ak-main-aside > .ak-layout-side', edge: 'right' },
  { type: 'rail-layout', slot: 'rail', column: '.ak-rail-layout > .ak-rail', edge: 'left' },
] as const;

type Layout = (typeof LAYOUTS)[number];

const spec = (layout: Layout, side: object[]) =>
  ({
    version: 1,
    meta: { title: 'A side column' },
    blocks: [
      { type: 'hero', title: 'A side column' },
      { type: layout.type, [layout.slot]: side, blocks: main },
    ],
  }) as never;

const tall = [links(24), { type: 'link', label: 'Back to the top', href: '#top' }];

async function show(
  page: Page,
  layout: Layout,
  name: string,
  side: object[],
  width: number,
  height: number,
): Promise<void> {
  const target = workspace.write(`${layout.type}-${name}`, compile(spec(layout, side)).html);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
}

const columnBox = (page: Page, layout: Layout) =>
  page.evaluate((selector) => {
    const column = document.querySelector(selector) as HTMLElement;
    const style = getComputedStyle(column);
    const first = (column.firstElementChild as Element).getBoundingClientRect();
    const layout = column.parentElement as Element;
    const frame = layout.getBoundingClientRect();
    const beside = (
      layout.querySelector(':scope > .ak-layout-main > *') as Element
    ).getBoundingClientRect();
    return {
      position: style.position,
      maxHeight: style.maxHeight,
      overflowY: style.overflowY,
      natural: column.scrollHeight,
      layout: frame.height,
      hidden: column.scrollHeight - column.clientHeight,
      sideways: column.scrollWidth - column.clientWidth,
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      top: first.top,
      beside: beside.top,
      left: first.left - frame.left,
      right: frame.right - first.right,
    };
  }, layout.column);

/**
 * Focuses each link of the column from the top of the page and says where it came
 * to rest: its place in the window, and its focus ring's place in the column.
 */
const focusEachLink = (page: Page, layout: Layout) =>
  page.evaluate((selector) => {
    const column = document.querySelector(selector) as HTMLElement;
    return [...column.querySelectorAll<HTMLAnchorElement>('a[href]')].map((link) => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.scrollTo(0, 0);
      column.scrollTop = 0;
      link.focus();
      const style = getComputedStyle(link);
      const ring = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
      const box = link.getBoundingClientRect();
      const frame = column.getBoundingClientRect();
      const clips = getComputedStyle(column).overflowY !== 'visible';
      return {
        text: link.textContent,
        above: -box.top,
        below: box.bottom - innerHeight,
        cut: clips
          ? Math.max(
              frame.left - (box.left - ring),
              box.right + ring - (frame.left + column.clientWidth),
              frame.top - (box.top - ring),
              box.bottom + ring - (frame.top + column.clientHeight),
            )
          : 0,
      };
    });
  }, layout.column);

for (const layout of LAYOUTS) {
  test.describe(layout.type, () => {
    for (const [width, height] of [
      [1024, 640],
      [1440, 800],
    ] as const) {
      test(`every link of a tall column comes into the window (${width}x${height})`, async ({
        page,
      }) => {
        await show(page, layout, `tall-${width}`, tall, width, height);
        const box = await columnBox(page, layout);
        expect(box.natural, 'the column is taller than the window').toBeGreaterThan(height);
        expect(box.layout, 'with room to stick').toBeGreaterThan(box.natural + height);
        // Nothing moves: the column still opens level with the main one, edge to edge.
        expect(Math.abs(box.top - box.beside)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(box[layout.edge])).toBeLessThanOrEqual(0.5);
        expect(box.sideways).toBeLessThanOrEqual(0);
        expect(box.page).toBe(0);
        const found = await focusEachLink(page, layout);
        expect(found).toHaveLength(25);
        for (const link of found) {
          expect(link.above, `${link.text} is not above the window`).toBeLessThanOrEqual(0.5);
          expect(link.below, `${link.text} is not below the window`).toBeLessThanOrEqual(0.5);
          expect(link.cut, `${link.text} keeps its focus ring whole`).toBeLessThanOrEqual(0.5);
        }
        const audit = await new AxeBuilder({ page })
          .withRules(['scrollable-region-focusable'])
          .analyze();
        expect(audit.violations).toEqual([]);
      });
    }

    test('a short column still rides down the page, where it did', async ({ page }) => {
      await show(page, layout, 'short', [links(3)], 1440, 800);
      await page.evaluate(() => window.scrollTo(0, 900));
      const box = await columnBox(page, layout);
      expect(box.position).toBe('sticky');
      expect(box.hidden).toBe(0);
      // Four space units from the top of the window.
      expect(box.top).toBeCloseTo(32, 0);
    });

    test('a column with nothing to focus never becomes a scroll box', async ({ page }) => {
      // A keyboard could not scroll it, so what it held back would be lost to one.
      await show(page, layout, 'unlinked', [unlinked], 1440, 640);
      expect(await columnBox(page, layout)).toMatchObject({
        position: 'sticky',
        maxHeight: 'none',
        overflowY: 'visible',
      });
    });

    test('a tall column prints whole and in place', async ({ page }) => {
      await show(page, layout, 'print', tall, 1100, 800);
      await page.emulateMedia({ media: 'print' });
      expect(await columnBox(page, layout)).toMatchObject({
        position: 'static',
        maxHeight: 'none',
        overflowY: 'visible',
        hidden: 0,
      });
    });

    test('a PNG export holds the whole of a tall column', async ({ page }) => {
      test.setTimeout(90_000);
      const html = compile(spec(layout, tall)).html;
      const out = join(workspace.dir(), `${layout.type}-export.png`);
      const shots = await atEveryShot(
        page,
        () => {
          const column = document.querySelector(
            '.ak-main-aside > .ak-layout-side, .ak-rail-layout > .ak-rail',
          ) as HTMLElement;
          return column.scrollHeight - column.clientHeight;
        },
        // The default size: a 1440 by 900 window at two pixels to one.
        () => exportPage({ html, format: 'png', out }),
      );
      expect(shots.length).toBeGreaterThan(0);
      expect(shots).toEqual(shots.map(() => 0));
    });
  });
}
