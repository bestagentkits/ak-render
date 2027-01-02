import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { withStillMark } from '../../src/export/export-ready.js';
import { exportPage } from '../../src/export/page-export.js';
import { stillFitScript } from '../../src/export/still-fit.js';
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
  {
    type: 'table',
    columns: ['Component', 'Previous release', 'This release', 'Difference'],
    rows: [
      ['Snapshot runtime', '412 ms', '181 ms', '-56%'],
      ['Pool prewarming', '38,000 requests', '61,500 requests', '+62%'],
    ],
  },
  {
    type: 'data-table',
    title: 'Rollout',
    data: [
      { step: 'Snapshot runtime', owner: 'platform-runtime', hours: 12, state: 'In review' },
      { step: 'Pool prewarming', owner: 'capacity-planning', hours: 30, state: 'Blocked' },
    ],
    columns: [
      { key: 'step', label: 'Step' },
      { key: 'owner', label: 'Accountable team' },
      { key: 'hours', label: 'Estimated hours', type: 'number' },
      { key: 'state', label: 'Current state' },
    ],
  },
];
const LONG_NOTE =
  'The run was repeated after the pool was warmed, and the second pass is the one recorded here because the first included the time the region took to start its workers, which no reader should count.';

/** The tables one copy of the figures holds. */
const TABLES = 2;

const lead = [{ type: 'story', title: 'A release changes how short functions start' }];

/** Narrow columns of each kind, and the figures the page holds in them. */
const COLUMNS = {
  'in the main column': { figures: 1, blocks: FIGURES },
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
  // A title is whole when it lies inside the window and the rail that holds it.
  const outside = [...document.querySelectorAll<HTMLElement>('.ak-roadmap-item-title')]
    .filter((title) => title.getClientRects().length > 0)
    .filter((title) => {
      const box = title.getBoundingClientRect();
      const rail = title.closest('.ak-rail')?.getBoundingClientRect();
      const left = Math.max(0, rail?.left ?? 0);
      const right = Math.min(document.documentElement.clientWidth, rail?.right ?? Infinity);
      return box.left < left - 0.5 || box.right > right + 0.5;
    })
    .map((title) => title.textContent);
  return {
    held,
    outside,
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
    tables: document.querySelectorAll('.ak-table-wrap table').length,
    contents: document.querySelectorAll('.ak-toc a').length,
  };
};

/** The state of the page the exporter's picture is taken from. */
async function shot(page: Page, name: string, html: string, baseDir?: string, width?: number) {
  const out = join(workspace.dir(), `${name}.png`);
  const shots = await atEveryShot(page, heldAtShot, () =>
    exportPage({
      html,
      format: 'png',
      out,
      scale: 1,
      ...(baseDir === undefined ? {} : { baseDir }),
      ...(width === undefined ? {} : { viewport: { width, height: 900 } }),
    }),
  );
  const [first] = shots;
  if (first === undefined) throw new Error('the export took no screenshot');
  return first;
}

for (const preset of ['newspaper', 'executive-report']) {
  for (const [where, { figures, blocks }] of Object.entries(COLUMNS)) {
    // A phone, a tablet and the width an export takes when none is asked for.
    for (const width of [390, 768, 1440]) {
      test(`a PNG export holds all of each figure ${where} at ${width}px (${preset})`, async ({
        page,
      }) => {
        test.setTimeout(90_000);
        const spec = { version: 1, meta: { title: 'Narrow' }, theme: { preset }, blocks };
        const seen = await shot(
          page,
          `${preset}-${blocks.length}-${where.length}-${width}`,
          compile(spec as never).html,
          undefined,
          width,
        );
        expect(seen.held).toEqual([]);
        expect(seen.outside).toEqual([]);
        expect(seen.page).toBe(0);
        expect(seen.code).toBe(figures);
        expect(seen.tables).toBe(figures * TABLES);
        expect(seen.roadmaps).toHaveLength(figures);
        for (const titles of seen.roadmaps) expect(titles).toEqual(ITEMS);
      });
    }
  }
}

test('while the page is read, a rail strip and a wide table still scroll', async ({ page }) => {
  const spec = {
    version: 1,
    meta: { title: 'Read' },
    blocks: [
      { type: 'rail-layout', rail: FIGURES, blocks: [{ type: 'text', text: 'Main.' }] },
      FIGURES[2],
    ],
  };
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`file://${workspace.write('read', compile(spec as never).html)}`, {
    waitUntil: 'load',
  });
  for (const selector of ['.ak-rail', '.ak-main > .ak-block > .ak-table-wrap']) {
    const box = await page.$eval(selector, (node) => ({
      overflow: getComputedStyle(node).overflowX,
      hidden: node.scrollWidth - node.clientWidth,
    }));
    expect(box.overflow, selector).toBe('auto');
    expect(box.hidden, selector).toBeGreaterThan(1);
  }
});

// Paper cannot be scrolled either, whether the exporter prints it or a reader does.
for (const preset of ['newspaper', 'editorial', 'product-studio']) {
  test(`on paper long code lines and tables stay in their columns (${preset})`, async ({
    page,
  }) => {
    const spec = {
      version: 1,
      meta: { title: 'Paper' },
      theme: { preset },
      blocks: [] as unknown[],
    };
    for (const { blocks } of Object.values(COLUMNS)) spec.blocks.push(...blocks);
    const figures = Object.values(COLUMNS).reduce((sum, column) => sum + column.figures, 0);
    await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    // The width of an A4 sheet inside the exporter's margins.
    await page.setViewportSize({ width: 680, height: 900 });
    const target = workspace.write(`paper-${preset}`, compile(spec as never).html);
    await page.goto(`file://${target}`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const seen = await page.evaluate(heldAtShot);
    expect(seen.code).toBe(figures);
    expect(seen.tables).toBe(figures * TABLES);
    expect(seen.held).toEqual([]);
    expect(seen.page).toBe(0);
  });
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

const BOARD = {
  type: 'kanban',
  columns: [
    { id: 'todo', title: 'To do' },
    { id: 'doing', title: 'In progress' },
    { id: 'review', title: 'In review' },
    { id: 'done', title: 'Done' },
  ],
  cards: [
    { title: 'Guard pool.max in production config', column: 'todo', owner: 'Platform' },
    { title: 'Alert on the pool wait queue', column: 'doing', owner: 'SRE' },
    { title: 'Peak-load stage in canary', column: 'review', owner: 'Release' },
    { title: 'Restore pool.max to 64', column: 'done', owner: 'Payments' },
  ],
};

/** For each board, how far it and its columns reach past what is in the picture. */
const boardsHidden = () =>
  [...document.querySelectorAll<HTMLElement>('.ak-kanban')].map((board) => {
    const edge = board.getBoundingClientRect().right;
    return Math.max(
      board.scrollWidth - board.clientWidth,
      ...[...board.querySelectorAll('.ak-kanban-col')].map((column) =>
        Math.round(column.getBoundingClientRect().right - edge),
      ),
    );
  });

test('a PNG export holds every column of a kanban board', async ({ page }) => {
  test.setTimeout(90_000);
  const report = compile(readFileSync(`${pagesDir}/incident-report.yaml`, 'utf8')).html;
  const beside = compile({
    version: 1,
    meta: { title: 'Board' },
    blocks: [{ type: 'main-aside', aside: [BOARD], blocks: [{ type: 'text', text: 'Main.' }] }],
  } as never).html;
  for (const [name, html, width] of [
    ['report-phone', report, 390],
    ['report-tablet', report, 768],
    ['beside', beside, 1440],
  ] as const) {
    const out = join(workspace.dir(), `${name}.png`);
    const [hidden] = await atEveryShot(page, boardsHidden, () =>
      exportPage({
        html,
        format: 'png',
        out,
        scale: 1,
        viewport: { width, height: 900 },
        baseDir: pagesDir,
      }),
    );
    expect(hidden?.length, name).toBeGreaterThan(0);
    expect(Math.max(...(hidden ?? [])), name).toBeLessThanOrEqual(1);
  }
});

// Motion adds attributes to the panel's own tag; its wrap rules may not hang on it.
test('code that moves in wraps in a PNG export and on paper', async ({ page }) => {
  test.setTimeout(90_000);
  const block = { ...FIGURES[0], motion: { preset: 'reveal-soft' } };
  const html = compile({ version: 1, meta: { title: 'Moving' }, blocks: [block] } as never).html;
  const seen = await shot(page, 'moving-code', html, undefined, 390);
  expect(seen.code).toBe(1);
  expect(seen.held).toEqual([]);
  await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 680, height: 900 });
  await page.goto(`file://${workspace.write('moving-code-paper', html)}`, { waitUntil: 'load' });
  expect((await page.evaluate(heldAtShot)).held).toEqual([]);
});

test('figures that already fit are captured as they read', async ({ page }) => {
  const spec = {
    version: 1,
    meta: { title: 'Fits' },
    blocks: [
      { type: 'code', language: 'ts', text: 'const a = 1;\n\nreturn a;' },
      ...FIGURES.slice(1),
      BOARD,
      // Short columns beside one of long text, which fits at its own widths.
      {
        type: 'data-table',
        title: 'Runs',
        data: [{ day: '2026-01-12', cost: '1 250 000 USD', hours: 12, note: LONG_NOTE }],
        columns: [
          { key: 'day', label: 'Date recorded', type: 'date' },
          { key: 'cost', label: 'Yearly cost' },
          { key: 'hours', label: 'Estimated hours', type: 'number' },
          { key: 'note', label: 'Note' },
        ],
      },
    ],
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
    // The exporter measures the marked page before it takes the picture.
    if (name === 'still') await page.evaluate(stillFitScript());
    shots.push(await page.screenshot({ fullPage: true }));
  }
  const [read, captured] = shots as [Buffer, Buffer];
  expect(captured.equals(read)).toBe(true);
});
