import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * A headline link of a plain digest list on a phone: at least 44px of it answers
 * a tap, no two links share any of that, and the words stay where they were.
 * Nothing is tapped on paper, which is narrow too and keeps its own rows.
 */

const workspace = browserWorkspace('digest-targets');
const href = (slug: string) => `https://example.com/${slug}`;

const SPEC = {
  version: 1,
  meta: { title: 'Digest targets' },
  blocks: [
    {
      type: 'digest-list',
      title: 'Diary',
      items: [
        { title: 'First notice', href: href('one') },
        { title: 'Second notice', href: href('two') },
        { date: '3 March', title: 'A dated notice', href: href('three') },
        {
          title: 'A notice with words',
          text: [
            { text: 'Read ' },
            { text: 'the full minutes', href: href('minutes') },
            { text: ' before the meeting.' },
            { text: ` ${'Every member is welcome to add a point of their own. '.repeat(4)}` },
          ],
          href: href('four'),
        },
        { title: 'Nothing to open' },
        { title: 'Last notice', href: href('five') },
      ],
    },
  ],
};

async function open(page: Page, width: number): Promise<void> {
  const target = workspace.write('digest', compile(SPEC as never).html);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
}

/**
 * How much height answers for each headline link, in the best of three columns
 * under its words; a link inside the item's text keeps its own points.
 */
const targets = (page: Page) =>
  page.$$eval('.ak-digest-title-line a', (links) =>
    links.map((link) => {
      link.scrollIntoView({ block: 'center' });
      const box = link.getBoundingClientRect();
      const heights = [box.left + 2, box.left + box.width / 2, box.right - 2].map((x) => {
        let height = 0;
        for (let y = box.top - 60; y <= box.bottom + 60; y += 1) {
          if (document.elementFromPoint(x, y + 0.5) === link) height += 1;
        }
        return height;
      });
      return { text: link.textContent, height: Math.max(...heights) };
    }),
  );

/** Each item's height, and where its headline sits inside it. */
const layout = (page: Page) =>
  page.$$eval('.ak-digest-item', (items) =>
    items.map((item) => {
      const title = item.querySelector('.ak-digest-title-line')?.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      return {
        height: box.height,
        top: (title?.top ?? 0) - box.top,
        left: (title?.left ?? 0) - box.left,
        width: title?.width ?? 0,
      };
    }),
  );

for (const width of [320, 390, 768]) {
  test(`every headline link takes a 44px tap at ${width}px`, async ({ page }) => {
    await open(page, width);
    const found = await targets(page);
    expect(found).toHaveLength(5);
    for (const link of found) expect(link.height, link.text ?? '').toBeGreaterThanOrEqual(44);

    // A link inside an item's words still answers for itself.
    const inner = page.locator('.ak-digest-text a');
    await inner.scrollIntoViewIfNeeded();
    const hit = await inner.evaluate((link) => {
      const box = link.getClientRects()[0] as DOMRect;
      return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === link;
    });
    expect(hit).toBe(true);
  });

  test(`an item's words past its target stay its own at ${width}px`, async ({ page }) => {
    await open(page, width);
    const hit = await page.$eval('.ak-digest-text', (text) => {
      text.scrollIntoView({ block: 'center' });
      const box = text.getBoundingClientRect();
      const under = document.elementFromPoint(box.left + 4, box.bottom - 4);
      return under === text;
    });
    expect(hit).toBe(true);
  });

  test(`the larger targets leave the words in place at ${width}px`, async ({ page }) => {
    await open(page, width);
    const now = await layout(page);
    // The same list with its targets taken off.
    await page.$eval('.ak-digest', (list) => list.removeAttribute('data-ak-linked'));
    const plain = await layout(page);
    // Items 0, 1 and 5 are a linked headline alone, shorter than a target.
    const alone = new Set([0, 1, 5]);
    now.forEach((item, index) => {
      const before = plain[index] as (typeof plain)[number];
      expect([item.top, item.left, item.width]).toEqual([before.top, before.left, before.width]);
      if (alone.has(index)) {
        expect(item.height).toBeGreaterThanOrEqual(before.height);
        expect(item.height).toBeLessThanOrEqual(45.5);
      } else {
        expect(item.height).toBeCloseTo(before.height, 1);
      }
    });
  });
}

test('on paper the rows of an issue box stand as high as their words ask', async ({ page }) => {
  const annotated = parse(
    readFileSync(new URL('../../fixtures/pages/news-annotated.yaml', import.meta.url), 'utf8'),
  );
  const target = workspace.write('issue-box', compile(annotated as never).html);
  // The width of an A4 sheet inside the exporter's margins.
  await page.setViewportSize({ width: 672, height: 900 });
  await page.emulateMedia({ media: 'print' });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
  const rows = await page.$$eval('.ak-digest[data-ak-linked] .ak-digest-item', (items) =>
    items.map((item) => {
      const box = item.getBoundingClientRect();
      const title = item.querySelector('.ak-digest-title-line') as Element;
      const words = title.getBoundingClientRect();
      return { height: box.height, above: words.top - box.top, below: box.bottom - words.bottom };
    }),
  );
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expect(row.height).toBeGreaterThanOrEqual(36.5);
    expect(row.height).toBeLessThanOrEqual(39.5);
    expect(Math.abs(row.above - row.below)).toBeLessThanOrEqual(2);
  }

  // A phone still has its 44px.
  await page.emulateMedia({ media: 'screen' });
  await page.setViewportSize({ width: 375, height: 800 });
  const found = await targets(page);
  expect(found).toHaveLength(3);
  for (const link of found) expect(link.height, link.text ?? '').toBeGreaterThanOrEqual(44);
});
