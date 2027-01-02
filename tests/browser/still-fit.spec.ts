import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { browserRunBody } from '../../src/export/cloud-export.js';
import { exportPage } from '../../src/export/page-export.js';
import { STILL_FIT_CSS } from '../../src/export/still-fit.js';
import { compile } from '../../src/render/render.js';
import { STILL_FIT, STILL_MARK } from '../../src/render/style-units.js';
import { atEveryPrint, atEveryShot } from './at-every-shot.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * A picture or a sheet of paper cannot be scrolled, so the exporter fits each
 * table and flow to its column, and changes nothing that already fits.
 */

const workspace = browserWorkspace('still-fit');
const pagesDir = fileURLToPath(new URL('../../fixtures/pages', import.meta.url));

/** Paper inside the exporter's A4 margins. */
const PAPER = 673;

const page_ = (blocks: unknown[], preset?: string) => ({
  version: 1,
  meta: { title: 'Fit' },
  ...(preset === undefined ? {} : { theme: { preset } }),
  blocks,
});

/** The state of the page the exporter's picture or sheet is taken from. */
async function captured<T>(
  page: Page,
  name: string,
  html: string,
  probe: () => T,
  width: number,
  format: 'png' | 'pdf' = 'png',
  baseDir?: string,
): Promise<T> {
  const out = join(workspace.dir(), `${name}.${format}`);
  const take = format === 'png' ? atEveryShot : atEveryPrint;
  const seen = await take(page, probe, () =>
    exportPage({
      html,
      format,
      out,
      scale: 1,
      viewport: { width, height: 900 },
      ...(baseDir === undefined ? {} : { baseDir }),
    }),
  );
  const [first] = seen;
  if (first === undefined) throw new Error('the export took nothing');
  return first;
}

/** The lines each heading, and each date, figure and row header, is set on. */
const lineCounts = () => {
  const lines = (node: Element) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()]
      .filter((rect) => rect.height > 2 && rect.width > 0)
      .sort((a, b) => a.top - b.top);
    let count = 0;
    let bottom = -Infinity;
    for (const rect of rects) {
      if (rect.top > bottom - rect.height / 2) count += 1;
      bottom = Math.max(bottom, rect.bottom);
    }
    return count;
  };
  return {
    hidden: Math.max(
      0,
      ...[...document.querySelectorAll('.ak-table-wrap')].map(
        (wrap) => wrap.scrollWidth - wrap.clientWidth,
      ),
    ),
    cells: [...document.querySelectorAll('.ak-main th, .ak-main td:not([data-note])')]
      .filter((cell) => (cell.textContent ?? '').length < 40)
      .map((cell) => `${cell.textContent} ${lines(cell)}`),
  };
};

const NOTE =
  'The run was repeated after the pool was warmed, and the second pass is the one recorded here because the first included the time the region took to start its workers, which no reader of this table should count against the release itself today.';

const LONG_NOTE = {
  type: 'data-table',
  title: 'Runs',
  data: [
    {
      day: '2026-01-12',
      step: 'Snapshot runtime',
      cost: '1 250 000 USD',
      hours: 12,
      note: NOTE,
    },
    {
      day: '2026-01-19',
      step: 'Pool prewarming',
      cost: '980 000 USD',
      hours: 30,
      note: 'Fine.',
    },
  ],
  columns: [
    { key: 'day', label: 'Date recorded', type: 'date' },
    { key: 'step', label: 'Release step' },
    { key: 'cost', label: 'Yearly cost' },
    { key: 'hours', label: 'Estimated hours', type: 'number' },
    { key: 'note', label: 'Note' },
  ],
};

for (const preset of ['executive-report', 'newspaper', 'editorial']) {
  test(`a table that fits is captured as it reads (${preset})`, async ({ page }) => {
    const html = compile(page_([LONG_NOTE], preset) as never).html;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`file://${workspace.write(`fits-${preset}`, html)}`, {
      waitUntil: 'load',
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const read = await page.evaluate(lineCounts);
    expect(read.hidden).toBe(0);
    const still = await captured(page, `fits-${preset}`, html, lineCounts, 1440);
    expect(still).toEqual(read);
  });
}

/** The widest amount by which any table keeps a side of itself out of sight. */
const tablesHidden = () =>
  [...document.querySelectorAll<HTMLElement>('.ak-table-wrap')].map((wrap) =>
    Math.max(
      wrap.scrollWidth - wrap.clientWidth,
      Math.round(wrap.getBoundingClientRect().right - document.documentElement.clientWidth),
    ),
  );

/** What `tablesHidden` measures, and the short figures set on more than one line. */
const wideTables = () => {
  const broken: string[] = [];
  for (const cell of document.querySelectorAll('.ak-table-wrap :is(th,td)')) {
    const text = cell.textContent?.trim() ?? '';
    if (text.length > 14 || !/\d/u.test(text)) continue;
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const tops = new Set<number>();
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? '').trim() === '') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) if (rect.width > 0) tops.add(Math.round(rect.top));
    }
    if (tops.size > 1) broken.push(text);
  }
  const hidden = [...document.querySelectorAll<HTMLElement>('.ak-table-wrap')].map((wrap) =>
    Math.max(
      wrap.scrollWidth - wrap.clientWidth,
      Math.round(wrap.getBoundingClientRect().right - document.documentElement.clientWidth),
    ),
  );
  return { broken, hidden };
};

test('a wide table stays whole in a tablet-wide picture and on paper', async ({ page }) => {
  test.setTimeout(90_000);
  const html = compile(readFileSync(`${pagesDir}/data-tables.yaml`, 'utf8')).html;
  for (const [format, width] of [
    ['png', 768],
    ['pdf', PAPER],
  ] as const) {
    const seen = await captured(page, `wide-${format}`, html, wideTables, width, format, pagesDir);
    expect(seen.hidden.length, format).toBeGreaterThan(0);
    expect(Math.max(...seen.hidden), format).toBeLessThanOrEqual(1);
    // A date or a number with its unit is not parted to make room.
    expect(seen.broken, format).toEqual([]);
  }
  // Printed by a reader, no exporter has fitted anything.
  await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: PAPER, height: 900 });
  await page.goto(`file://${workspace.write('wide-print', html)}`, {
    waitUntil: 'load',
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(Math.max(...(await page.evaluate(tablesHidden)))).toBeLessThanOrEqual(1);
});

const COMPARE = {
  type: 'table',
  columns: ['Component', 'Previous release', 'This release', 'Difference'],
  rows: [
    ['Snapshot runtime', '412 ms', '181 ms', '-56%'],
    ['Pool prewarming', '38,000 requests', '61,500 requests', '+62%'],
  ],
};
const IN_RAILS = [
  {
    type: 'editorial-layout',
    rail: [COMPARE],
    lead: [{ type: 'story', title: 'A release changes how short functions start' }],
    aside: [{ type: 'text', text: 'Aside.' }],
  },
  {
    type: 'rail-layout',
    rail: [COMPARE],
    blocks: [{ type: 'text', text: 'Main.' }],
  },
];

/** Every word and figure of the tables that is set on more than one line. */
const splitWords = () => {
  const split: string[] = [];
  for (const wrap of document.querySelectorAll('.ak-table-wrap')) {
    const walker = document.createTreeWalker(wrap, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      for (const match of (node.textContent ?? '').matchAll(/[^\t\n\f\r ]+/gu)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const tops = new Set(
          [...range.getClientRects()]
            .filter((rect) => rect.width > 0)
            .map((rect) => Math.round(rect.top)),
        );
        if (tops.size > 1) split.push(match[0]);
      }
    }
  }
  return {
    split,
    hidden: Math.max(
      0,
      ...[...document.querySelectorAll('.ak-table-wrap')].map(
        (wrap) => wrap.scrollWidth - wrap.clientWidth,
      ),
    ),
  };
};

for (const width of [320, 390, 700, 768, 900, 1024, 1100, 1280, 1440]) {
  test(`a table in a rail keeps its words and figures whole at ${width}px`, async ({ page }) => {
    const html = compile(page_(IN_RAILS, 'newspaper') as never).html;
    const seen = await captured(page, `rail-${width}`, html, splitWords, width);
    expect(seen.split).toEqual([]);
    expect(seen.hidden).toBeLessThanOrEqual(1);
  });
}

const TOKENS = {
  type: 'table',
  title: 'Token groups',
  columns: ['Group', 'Tokens', 'Example'],
  rows: [
    ['color', '12', '#1a5fa8'],
    ['typography', '6', 'ui-serif, Georgia, serif'],
    ['spacing', '2', 'comfortable'],
    ['radius and border', '4', '8px'],
  ],
};

/** The room after each count, the headings' size and what is out of sight. */
const columnsApart = () => {
  const text = (node: Element) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  };
  return {
    gaps: [...document.querySelectorAll('.ak-table-wrap tbody tr')].map((row) => {
      const [, count, example] = [...row.children] as [Element, Element, Element];
      return text(example).left - text(count).right;
    }),
    headings: [...document.querySelectorAll('.ak-table-wrap thead th')].map((heading) =>
      parseFloat(getComputedStyle(heading).fontSize),
    ),
    hidden: Math.max(
      ...[...document.querySelectorAll('.ak-table-wrap')].map(
        (wrap) => wrap.scrollWidth - wrap.clientWidth,
      ),
    ),
  };
};

for (const width of [375, 390]) {
  test(`a phone table that fits keeps its columns apart at ${width}px`, async ({ page }) => {
    const html = compile(page_([TOKENS]) as never).html;
    const seen = await captured(page, `tokens-${width}`, html, columnsApart, width);
    expect(Math.min(...seen.gaps)).toBeGreaterThanOrEqual(16);
    expect(Math.min(...seen.headings)).toBeGreaterThanOrEqual(11);
    expect(seen.hidden).toBeLessThanOrEqual(1);
  });
}

const FLOW = (title: string) => ({
  type: 'diagram-panel',
  title,
  caption: 'From skill to artifact.',
  spec: {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: { title },
    components: [
      { id: 'spec', label: 'Untrusted Page Spec', role: 'frontend' },
      { id: 'compiler', label: 'Compiler', role: 'worker' },
      { id: 'check', label: 'Verification gate', role: 'worker' },
      { id: 'artifact', label: 'Trusted Artifact', role: 'database' },
    ],
    connections: [
      { from: 'spec', to: 'compiler', label: 'parses and validates' },
      { from: 'compiler', to: 'check', label: 'emits' },
      { from: 'check', to: 'artifact', label: 'signs' },
    ],
  },
});
const TEXT = { type: 'text', text: 'Main text beside the column.' };
const LEAD = [{ type: 'story', title: 'Lead story' }];
const FLOWS = [
  {
    type: 'rail-layout',
    rail: [FLOW('Rail layout')],
    blocks: [TEXT, FLOW('Main column')],
  },
  { type: 'main-aside', aside: [FLOW('Side column')], blocks: [TEXT] },
  {
    type: 'editorial-layout',
    rail: [FLOW('Front rail')],
    lead: LEAD,
    aside: [FLOW('Aside')],
  },
];

/** Flows with something out of sight, off the picture or under an edge's words. */
const brokenFlows = () => {
  const width = document.documentElement.clientWidth;
  const meet = (a: DOMRect, b: DOMRect) =>
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5;
  return {
    flows: document.querySelectorAll('.ak-flow').length,
    broken: [...document.querySelectorAll('.ak-flow')].flatMap((flow) => {
      const title = flow.closest('.ak-block')?.querySelector('.ak-diagram-title')?.textContent;
      const found: string[] = [];
      if (flow.scrollWidth - flow.clientWidth > 1) {
        found.push(`${title}: ${flow.scrollWidth - flow.clientWidth}px hidden`);
      }
      const nodes = [...flow.querySelectorAll('.ak-flow-node')].map((node) =>
        node.getBoundingClientRect(),
      );
      if (nodes.length !== 4 || nodes.some((box) => box.left < -0.5 || box.right > width + 0.5)) {
        found.push(`${title}: a node is outside the picture`);
      }
      for (const label of flow.querySelectorAll('.ak-flow-edge-label')) {
        const box = label.getBoundingClientRect();
        if (nodes.some((node) => meet(box, node))) {
          found.push(`${title}: "${label.textContent}" is over a node`);
        }
      }
      return found;
    }),
  };
};

for (const preset of ['newspaper', 'swiss-clean']) {
  for (const width of [390, 768, 1024, 1440]) {
    test(`every flow of a PNG export is whole at ${width}px (${preset})`, async ({ page }) => {
      const html = compile(page_(FLOWS, preset) as never).html;
      const seen = await captured(page, `flows-${preset}-${width}`, html, brokenFlows, width);
      expect(seen.flows).toBe(5);
      expect(seen.broken).toEqual([]);
    });
  }
}

test('a picture taken without the exporter in the loop is fitted by the page itself', async ({
  page,
}) => {
  // Browser Run takes a page and a picture; nothing can be evaluated in it.
  const html = compile(page_(IN_RAILS, 'newspaper') as never).html;
  const sent = String(browserRunBody(html, 'png')['html']);
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto(`file://${workspace.write('cloud', sent)}`, {
    waitUntil: 'load',
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const seen = await page.evaluate(splitWords);
  expect(seen.split.filter((word) => /\d/u.test(word))).toEqual([]);
  expect(seen.hidden).toBeLessThanOrEqual(1);
});

const TOTALS = {
  type: 'table',
  title: 'Yearly totals',
  columns: ['Service', 'Region', 'Requests', 'Cost', 'Revenue', 'Margin', 'Owner'],
  rows: [
    [
      'Snapshot runtime',
      'Europe west',
      '1 250 000',
      '2 480 000',
      '3 905 000',
      '1 425 000',
      'Platform team',
    ],
    ['Pool prewarming', 'Asia south', '980 000', '1 060 000', '2 210 000', '1 150 000', 'Delivery'],
  ],
};

for (const preset of ['editorial', 'newspaper', 'executive-report', 'swiss-clean']) {
  test(`spaced figures stay on one line in a fitted table (${preset})`, async ({ page }) => {
    test.setTimeout(90_000);
    const html = compile(page_([TOTALS], preset) as never).html;
    for (const [format, width] of [
      ['png', 768],
      ['pdf', PAPER],
    ] as const) {
      const seen = await captured(page, `totals-${preset}`, html, wideTables, width, format);
      expect(seen.broken, format).toEqual([]);
      expect(Math.max(...seen.hidden), format).toBeLessThanOrEqual(1);
    }
    // The page as it is read parts no figure either.
    await page.setViewportSize({ width: PAPER, height: 900 });
    await page.emulateMedia({ media: 'screen', reducedMotion: 'reduce' });
    await page.goto(`file://${workspace.write(`totals-read-${preset}`, html)}`, {
      waitUntil: 'load',
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect((await page.evaluate(wideTables)).broken).toEqual([]);
  });
}

const REASON =
  'The pool was warmed before the second pass, so the first pass is left out of this count and only the settled runs are compared.';
const CHANGES = {
  type: 'table',
  title: 'Changes',
  columns: ['Change', 'Reason', 'Recorded', 'Impact', 'Follow up', 'Owner'],
  rows: [
    ['Snapshot runtime rollout to every region', REASON, '2026-11-03', REASON, REASON, 'Platform'],
    ['Pool prewarming in the busiest region', REASON, '2026-11-17', REASON, REASON, 'Delivery'],
  ],
};

for (const preset of ['terminal-mono', 'blueprint']) {
  test(`a date stays whole in a table that fits its column (${preset})`, async ({ page }) => {
    const html = compile(page_([CHANGES], preset) as never).html;
    const seen = await captured(page, `changes-${preset}`, html, splitWords, 1440);
    expect(seen.split.filter((word) => /\d/u.test(word))).toEqual([]);
    expect(seen.hidden).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ media: 'screen', reducedMotion: 'reduce' });
    await page.goto(`file://${workspace.write(`changes-read-${preset}`, html)}`, {
      waitUntil: 'load',
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect((await page.evaluate(splitWords)).split.filter((word) => /\d/u.test(word))).toEqual([]);
  });
}

/** The shape of the first table, the size of its words and what it split. */
const firstTable = () => {
  const wrap = document.querySelector('.ak-table-wrap') as HTMLElement;
  const sized = (selector: string) =>
    Math.min(
      ...[...wrap.querySelectorAll(selector)]
        .filter((node) => [...node.childNodes].some((child) => child.textContent?.trim()))
        .map((node) => Number.parseFloat(getComputedStyle(node).fontSize)),
    );
  const split: string[] = [];
  for (const cell of wrap.querySelectorAll('th,td')) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      for (const match of (node.textContent ?? '').matchAll(/[^\t\n\f\r ]*\d[^\t\n\f\r ]*/gu)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const tops = new Set(
          [...range.getClientRects()]
            .filter((rect) => rect.width > 0)
            .map((rect) => Math.round(rect.top)),
        );
        if (tops.size > 1) split.push(match[0]);
      }
    }
  }
  return {
    row: getComputedStyle(wrap.querySelector('tbody tr') as Element).display,
    hidden: wrap.scrollWidth - wrap.clientWidth,
    body: sized('tbody :is(td,th), tbody :is(td,th) *'),
    head: sized('thead th'),
    split,
  };
};

test('a table a little wider than the sheet sits smaller rather than stacking', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const html = compile(readFileSync(`${pagesDir}/data-tables.yaml`, 'utf8')).html;
  const seen = await captured(page, 'runs', html, firstTable, PAPER, 'pdf', pagesDir);
  expect(seen.row).toBe('table-row');
  expect(seen.hidden).toBeLessThanOrEqual(1);
  expect(seen.body).toBeGreaterThanOrEqual(12);
  expect(seen.head).toBeGreaterThanOrEqual(11);
  expect(seen.split).toEqual([]);
  if (spawnSync('pdfinfo', ['-v']).error === undefined) {
    const info = execFileSync('pdfinfo', [join(workspace.dir(), 'runs.pdf')], {
      encoding: 'utf8',
    });
    expect(Number(/^Pages:\s+(\d+)/mu.exec(info)?.[1])).toBeLessThanOrEqual(5);
  }
});

test('a table far wider than the sheet still stacks', async ({ page }) => {
  const columns = Array.from({ length: 12 }, (_, at) => `Throughput ${at + 1}`);
  const rows = [columns.map(() => '61,500 requests')];
  const html = compile(page_([{ type: 'table', columns, rows }]) as never).html;
  const seen = await captured(page, 'far-wider', html, firstTable, PAPER, 'pdf');
  expect(seen.row).toBe('grid');
  expect(seen.hidden).toBeLessThanOrEqual(1);
});

const SERVICES = {
  type: 'table',
  title: 'Services',
  columns: ['Service', 'Region', 'Requests', 'Errors', 'Cost', 'Owner'],
  rows: [
    ['Snapshot runtime', 'Frankfurt', '1 250 000', '0.02%', '2 480 USD', 'Infrastructure'],
    ['Pool prewarming', 'Singapore', '980 000', '0.11%', '1 060 USD', 'Observability'],
  ],
};

/** How each stacked card sets its first cell and the pairs under it. */
const cards = () =>
  [...document.querySelectorAll('.ak-table-wrap tbody tr')].map((row) => {
    const [title, ...rest] = [...row.children] as HTMLElement[];
    const look = (cell: Element) => {
      const style = getComputedStyle(cell);
      return Number(style.fontWeight) + Number.parseFloat(style.fontSize) * 100;
    };
    const box = row.getBoundingClientRect();
    const inner =
      box.width -
      Number.parseFloat(getComputedStyle(row).paddingLeft) -
      Number.parseFloat(getComputedStyle(row).paddingRight);
    return {
      display: getComputedStyle(row).display,
      spans: (title as HTMLElement).getBoundingClientRect().width >= inner - 1,
      heavier: look(title as Element) > Math.max(...rest.map(look)),
      columns: new Set(rest.map((cell) => Math.round(cell.getBoundingClientRect().left))).size,
      values: rest.length,
    };
  });

test('a phone card is titled by its first cell and stands its pairs two across', async ({
  page,
}) => {
  const html = compile(page_([SERVICES]) as never).html;
  const seen = await captured(page, 'cards', html, cards, 390);
  expect(seen).toEqual(
    Array.from({ length: 2 }, () => ({
      display: 'grid',
      spans: true,
      heavier: true,
      columns: 2,
      values: 5,
    })),
  );
  const words = await captured(page, 'cards-words', html, splitWords, 390);
  expect(words.split).toEqual([]);
  expect(words.hidden).toBeLessThanOrEqual(1);
});

// Status pills of the first table: a column a reader scans, so a pill is never
// set smaller than it is read, and never smaller at a gentler step than at a
// tighter one.
const pills = () => {
  const wrap = document.querySelector('.ak-table-wrap') as HTMLElement;
  return {
    row: getComputedStyle(wrap.querySelector('tbody tr') as Element).display,
    hidden: wrap.scrollWidth - wrap.clientWidth,
    sizes: [...wrap.querySelectorAll('td .ak-badge')].map((pill) =>
      Number.parseFloat(getComputedStyle(pill).fontSize),
    ),
  };
};

const runs = (preset: string | undefined) => {
  const spec = parse(readFileSync(`${pagesDir}/data-tables.yaml`, 'utf8'));
  if (preset === undefined) delete spec.theme;
  else spec.theme = { preset };
  return compile(spec).html;
};

const SURFACES: readonly (readonly ['png' | 'pdf', number])[] = [
  ['png', 768],
  ['png', 1024],
  ['pdf', PAPER],
];

for (const preset of [undefined, 'newspaper', 'terminal-mono', 'swiss-clean', 'executive-report']) {
  test(`status pills stay at their read size in a fitted table (${preset ?? 'default'})`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const html = runs(preset);
    const surfaces =
      preset === 'terminal-mono' ? [...SURFACES, ['png', 700] as const] : [...SURFACES];
    for (const [format, width] of surfaces) {
      const name = `pills-${preset ?? 'default'}-${width}`;
      const seen = await captured(page, name, html, pills, width, format, pagesDir);
      expect(seen.sizes.length, `${format} ${width}`).toBeGreaterThan(0);
      expect(Math.min(...seen.sizes), `${format} ${width}`).toBeGreaterThanOrEqual(11.5);
      expect(seen.hidden, `${format} ${width}`).toBeLessThanOrEqual(1);
    }
  });
}

test('the runs table keeps its rows at 768px, with pills no smaller than beside it', async ({
  page,
}) => {
  const seen = await captured(page, 'pills-rows', runs('swiss-clean'), pills, 768, 'png', pagesDir);
  expect(seen.row).toBe('table-row');
  expect(seen.hidden).toBe(0);
  expect(Math.min(...seen.sizes)).toBeGreaterThanOrEqual(11);
});

test('no step of the fit sets a pill under its read size or the next tighter step', async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto(`file://${workspace.write('pill-steps', runs('swiss-clean'))}`, {
    waitUntil: 'load',
  });
  const smallest: number[] = [];
  for (const level of [0, 1, 2, 3, 4, 5]) {
    smallest.push(
      await page.evaluate(
        ([level, mark, still, css]) => {
          document.documentElement.setAttribute(still as string, '');
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(css as string);
          document.adoptedStyleSheets = [sheet];
          const wrap = document.querySelector('.ak-table-wrap') as HTMLElement;
          wrap.setAttribute(mark as string, String(level));
          return Math.min(
            ...[...wrap.querySelectorAll('td .ak-badge')].map((pill) =>
              Number.parseFloat(getComputedStyle(pill).fontSize),
            ),
          );
        },
        [level, STILL_FIT, STILL_MARK, STILL_FIT_CSS] as const,
      ),
    );
  }
  // Steps 0 to 2 leave the pill as it is read. The steps that give it a size
  // of their own never go under that, nor under the next tighter step.
  const [read, , , tight, compact, cards] = smallest as [number, number, number, ...number[]];
  expect(read).toBeGreaterThanOrEqual(11.5);
  expect(tight).toBeGreaterThanOrEqual(compact as number);
  expect(compact).toBeGreaterThanOrEqual(cards as number);
  expect(cards).toBeGreaterThanOrEqual(read);
});
