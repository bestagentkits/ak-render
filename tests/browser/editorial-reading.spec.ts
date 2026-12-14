import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * Reading quality of the editorial pages: meta lines never open with a
 * separator, dates never break at a hyphen, citation chips are thumb-sized on
 * a phone, takeaways keep their measure, and the front-page columns stay
 * balanced. Measured in a real browser at the three review widths.
 */

const workspace = browserWorkspace('editorial-reading', { assets: true });
const PAGES = {
  'compose-news-digest': 'fixtures/compose/news-digest.spec.yaml',
  'newspaper-frontpage': 'fixtures/pages/newspaper-frontpage.yaml',
} as const;
const WIDTHS = [375, 768, 1440] as const;

const files = new Map<string, string>();
function pageFile(name: keyof typeof PAGES): string {
  let file = files.get(name);
  if (file === undefined) {
    file = workspace.write(name, compile(readFileSync(PAGES[name], 'utf8')).html);
    files.set(name, file);
  }
  return file;
}

async function open(page: Page, name: keyof typeof PAGES, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${pageFile(name)}`);
  await page.evaluate(() => document.fonts.ready);
}

/** Lines of the meta and digest text runs that begin with a separator. */
function separatorLineStarts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    for (const run of document.querySelectorAll('.ak-story-meta, .ak-digest-text')) {
      const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
      let lastTop = Number.NEGATIVE_INFINITY;
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = node.textContent ?? '';
        for (let index = 0; index < text.length; index += 1) {
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          const rect = range.getClientRects()[0];
          if (rect === undefined || rect.width === 0) continue;
          if (rect.top > lastTop + rect.height / 2) {
            const char = text[index] ?? '';
            if (char.trim() !== '' && char === '·') bad.push(run.textContent ?? '');
            if (char.trim() !== '') lastTop = rect.top;
          }
        }
      }
    }
    return bad;
  });
}

/** Date tokens that wrap, or that sit outside an unbreakable span. */
function brokenDates(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    for (const token of document.querySelectorAll('.ak-nowrap, time')) {
      if (token.getClientRects().length > 1) bad.push(`wraps: ${token.textContent}`);
    }
    for (const run of document.querySelectorAll('.ak-story-meta, .ak-digest-text')) {
      const loose = run.cloneNode(true) as Element;
      for (const kept of loose.querySelectorAll('.ak-nowrap, time')) kept.remove();
      const date = (loose.textContent ?? '').match(/\d{4}-\d{2}-\d{2}/u);
      if (date !== null) bad.push(`unprotected: ${date[0]}`);
    }
    return bad;
  });
}

for (const name of Object.keys(PAGES) as (keyof typeof PAGES)[]) {
  for (const width of WIDTHS) {
    test(`${name} at ${width}: no line opens with a separator and no date breaks`, async ({
      page,
    }) => {
      await open(page, name, width);
      expect(await page.locator('.ak-story-meta').count()).toBeGreaterThan(0);
      expect(await separatorLineStarts(page)).toEqual([]);
      expect(await brokenDates(page)).toEqual([]);
    });
  }
}

test.describe('compose-news-digest', () => {
  test('citation chips are 44px touch targets at 375', async ({ page }) => {
    await open(page, 'compose-news-digest', 375);
    const sizes = await page.locator('a.ak-cite').evaluateAll((links) =>
      links.map((link) => {
        const rect = link.getBoundingClientRect();
        return [Math.round(rect.width), Math.round(rect.height)];
      }),
    );
    expect(sizes.length).toBeGreaterThan(20);
    for (const [width, height] of sizes) {
      expect(width).toBeGreaterThanOrEqual(44);
      expect(height).toBeGreaterThanOrEqual(44);
    }
  });

  test('every takeaway keeps the full measure at 375', async ({ page }) => {
    await open(page, 'compose-news-digest', 375);
    const ratios = await page.locator('[data-ak-id="insights"] li').evaluateAll((items) =>
      items.map((item) => {
        const text = item.firstElementChild as HTMLElement;
        const style = getComputedStyle(item);
        const inner =
          item.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight);
        return text.getBoundingClientRect().width / inner;
      }),
    );
    expect(ratios.length).toBeGreaterThan(0);
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(0.9);
  });

  test('the rail leaves no empty half beside In brief when it drops below, at 768', async ({
    page,
  }) => {
    await open(page, 'compose-news-digest', 768);
    const coverage = await page.evaluate(() => {
      const layout = document.querySelector('[data-ak-id="front-page"]') as HTMLElement;
      const blocks = [...layout.querySelectorAll('.ak-bs-aside > *')] as HTMLElement[];
      const spans = blocks
        .map((block) => block.getBoundingClientRect())
        .map((rect) => [rect.left, rect.right] as const)
        .sort((a, b) => a[0] - b[0]);
      let covered = 0;
      let reach = Number.NEGATIVE_INFINITY;
      for (const [left, right] of spans) {
        // Column gaps between blocks count as covered: they are the gutter.
        covered += Math.max(
          0,
          right - Math.max(left, reach === Number.NEGATIVE_INFINITY ? left : reach),
        );
        if (reach !== Number.NEGATIVE_INFINITY && left > reach) covered += left - reach;
        reach = Math.max(reach, right);
      }
      const heights = blocks.map((block) => block.getBoundingClientRect().height);
      return {
        width: covered / layout.getBoundingClientRect().width,
        balance: Math.min(...heights) / Math.max(...heights),
      };
    });
    expect(coverage.width).toBeGreaterThanOrEqual(0.95);
    expect(coverage.balance).toBeGreaterThanOrEqual(0.6);
  });

  /** Where each front-page column's content ends, measured from its top. */
  function columnEnds(page: Page): Promise<number[]> {
    return page.evaluate(() =>
      ['.ak-bs-lead', '.ak-bs-secondary', '.ak-bs-aside'].map((selector) => {
        const region = document.querySelector(
          `[data-ak-id="front-page"] ${selector}`,
        ) as HTMLElement;
        const children = [...region.children] as HTMLElement[];
        const top = region.getBoundingClientRect().top;
        return Math.max(...children.map((child) => child.getBoundingClientRect().bottom)) - top;
      }),
    );
  }

  for (const width of [1440, 1100]) {
    test(`all three front-page columns end within 25% of the longest at ${width}`, async ({
      page,
    }) => {
      await open(page, 'compose-news-digest', width);
      const ends = await columnEnds(page);
      const longest = Math.max(...ends);
      for (const end of ends) expect((longest - end) / longest).toBeLessThanOrEqual(0.25);
    });
  }

  test('lead and secondary end within 25% of each other at 768', async ({ page }) => {
    await open(page, 'compose-news-digest', 768);
    const [lead = 0, secondary = 0] = await columnEnds(page);
    const longest = Math.max(lead, secondary);
    expect((longest - Math.min(lead, secondary)) / longest).toBeLessThanOrEqual(0.25);
  });
});
