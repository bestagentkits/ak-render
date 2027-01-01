import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { withStillMark } from '../../src/export/export-ready.js';
import { exportPage } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { atEveryShot } from './at-every-shot.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * A picture of the whole page cannot be scrolled, so nothing in it may stay
 * behind a scroll position, however narrow the column it is in.
 */

const workspace = browserWorkspace('still-columns');
const pagesDir = fileURLToPath(new URL('../../fixtures/pages', import.meta.url));

const ITEMS = ['Snapshot runtime', 'Pool prewarming', 'Region rollout'];

const FIGURES = [
  {
    type: 'code',
    language: 'ts',
    text: 'const report = await renderer.compile(specification, { network: "deny", theme: "newspaper" });\nreturn report;',
  },
  {
    type: 'roadmap',
    title: 'Plan',
    periods: ['Q1', 'Q2', 'Q3', 'Q4'],
    items: [
      { title: ITEMS[0], start: 'Q1', end: 'Q2', status: 'active' },
      { title: ITEMS[1], start: 'Q3' },
      { title: ITEMS[2], start: 'Q4' },
    ],
  },
];

const lead = [{ type: 'story', title: 'A release changes how short functions start' }];

/** Narrow columns of each kind, and the figures the page holds in them. */
const COLUMNS = {
  'in and beside a rail': {
    figures: 2,
    blocks: [{ type: 'editorial-layout', rail: FIGURES, lead, aside: FIGURES }],
  },
  'in three columns': {
    figures: 2,
    blocks: [{ type: 'editorial-layout', lead, secondary: FIGURES, aside: FIGURES }],
  },
  'in a side column and a rail layout': {
    figures: 2,
    blocks: [
      { type: 'main-aside', aside: FIGURES, blocks: [{ type: 'text', text: 'Main.' }] },
      { type: 'rail-layout', rail: FIGURES, blocks: [{ type: 'text', text: 'Main.' }] },
    ],
  },
};

/** Every box that holds something out of sight, and the roadmap items that show. */
const heldAtShot = () => {
  const held: string[] = [];
  for (const box of document.querySelectorAll<HTMLElement>('body *')) {
    const style = getComputedStyle(box);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    if (box.closest('.ak-sr, svg') !== null || box.clientWidth <= 2) continue;
    const across = box.scrollWidth - box.clientWidth;
    const down = box.scrollHeight - box.clientHeight;
    if (across > 1 || down > 1) {
      held.push(`${box.tagName} ${box.className}: ${across} across, ${down} down`);
    }
  }
  return {
    held,
    page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    roadmaps: [...document.querySelectorAll('.ak-roadmap-block')].map((block) =>
      [
        ...block.querySelectorAll(
          '.ak-roadmap-item .ak-roadmap-item-title, .ak-roadmap-entry .ak-roadmap-item-title',
        ),
      ]
        .filter((title) => title.getClientRects().length > 0)
        .map((title) => title.textContent),
    ),
    code: document.querySelectorAll('.ak-code pre').length,
    contents: document.querySelectorAll('.ak-toc a').length,
  };
};

async function shot(page: Page, name: string, html: string, baseDir?: string) {
  const out = join(workspace.dir(), `${name}.png`);
  const shots = await atEveryShot(page, heldAtShot, () =>
    exportPage({
      html,
      format: 'png',
      out,
      scale: 1,
      ...(baseDir === undefined ? {} : { baseDir }),
    }),
  );
  const [first] = shots;
  if (first === undefined) throw new Error('the export took no screenshot');
  return first;
}

for (const preset of ['newspaper', 'executive-report']) {
  for (const [where, { figures, blocks }] of Object.entries(COLUMNS)) {
    test(`a PNG export holds all of a code block and a roadmap ${where} (${preset})`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      const spec = { version: 1, meta: { title: 'Narrow' }, theme: { preset }, blocks };
      const seen = await shot(
        page,
        `${preset}-${blocks.length}-${where.length}`,
        compile(spec as never).html,
      );
      expect(seen.held).toEqual([]);
      expect(seen.page).toBe(0);
      expect(seen.code).toBe(figures);
      expect(seen.roadmaps).toHaveLength(figures);
      for (const titles of seen.roadmaps) expect(titles).toEqual(ITEMS);
    });
  }
}

test('a PNG export holds the whole of a long table of contents', async ({ page }) => {
  test.setTimeout(90_000);
  const blocks = Array.from({ length: 40 }, (_, index) => ({
    type: 'section',
    title: `Part ${index + 1} of the quarterly operations review`,
    blocks: [{ type: 'text', text: 'Body.' }],
  }));
  const spec = { version: 1, meta: { title: 'Long contents' }, blocks };
  const seen = await shot(page, 'contents', compile(spec as never).html);
  expect(seen.contents).toBe(40);
  expect(seen.held).toEqual([]);
});

test('a PNG export holds the whole of the dashboard side column', async ({ page }) => {
  test.setTimeout(90_000);
  const source = readFileSync(`${pagesDir}/complex-dashboard.yaml`, 'utf8');
  const seen = await shot(page, 'dashboard', compile(source).html, pagesDir);
  expect(seen.held).toEqual([]);
});

test('code and a roadmap that already fit are captured as they read', async ({ page }) => {
  const spec = {
    version: 1,
    meta: { title: 'Fits' },
    blocks: [{ type: 'code', language: 'ts', text: 'const a = 1;\n\nreturn a;' }, FIGURES[1]],
  };
  const html = compile(spec as never).html;
  const still = withStillMark(html);
  expect(still).not.toBe(html);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const shots: Buffer[] = [];
  for (const [name, source] of [
    ['read', html],
    ['still', still],
  ] as const) {
    await page.goto(`file://${workspace.write(`fits-${name}`, source)}`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    shots.push(await page.screenshot({ fullPage: true }));
  }
  const [read, captured] = shots as [Buffer, Buffer];
  expect(captured.equals(read)).toBe(true);
});
