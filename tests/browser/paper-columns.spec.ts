import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { exportPage } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * On paper the columns of a layout follow one another: each block takes the
 * width of the sheet, and none is laid over the next where a page ends.
 */

const workspace = browserWorkspace('paper-columns');

/** Paper inside the exporter's A4 margins. */
const PAPER = 673;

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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Tall enough that a page ends inside the side column of the last layout.
const COLUMNS = {
  version: 1,
  meta: { title: 'Columns on paper' },
  theme: { preset: 'newspaper' },
  blocks: [
    {
      type: 'rail-layout',
      rail: [
        {
          type: 'chart',
          kind: 'bar',
          title: 'Side bars',
          labels: ['Snapshot runtime', 'Pool prewarming', 'Region rollout', 'Edge cache'],
          series: [
            { label: 'Before', values: [412, 380, 295, 210] },
            { label: 'After', values: [181, 240, 190, 130] },
          ],
        },
        FLOW('Side flow'),
      ],
      blocks: [{ type: 'text', text: 'Main text beside the rail.' }, FLOW('Main flow')],
    },
    {
      type: 'main-aside',
      aside: [
        {
          type: 'chart',
          kind: 'line',
          title: 'Aside two',
          labels: MONTHS,
          series: [
            {
              label: 'Requests',
              values: [120, 132, 101, 134, 190, 230, 210, 240, 260, 300, 330, 360],
            },
          ],
        },
        FLOW('Aside two flow'),
      ],
      blocks: [{ type: 'text', text: 'Main text.' }],
    },
  ],
};

const RAIL = {
  version: 1,
  meta: { title: 'Rail on paper' },
  theme: { preset: 'newspaper' },
  blocks: [
    {
      type: 'rail-layout',
      rail: [
        { type: 'code', language: 'ts', text: 'return report;' },
        {
          type: 'roadmap',
          title: 'Plan',
          periods: ['Q1', 'Q2'],
          items: [{ title: 'Snapshot runtime', start: 'Q1' }],
        },
        { type: 'callout', title: 'Note', text: 'A short note.' },
      ],
      blocks: [{ type: 'text', text: 'Main.' }],
    },
  ],
};

async function onPaper(page: Page, name: string, spec: unknown): Promise<void> {
  await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: PAPER, height: 900 });
  await page.goto(`file://${workspace.write(name, compile(spec as never).html)}`, {
    waitUntil: 'load',
  });
}

test('on paper the blocks of a rail take the width of the sheet', async ({ page }) => {
  await onPaper(page, 'rail', RAIL);
  const seen = await page.evaluate(() => {
    // The main column gives up its box on paper; the shell around it has no padding there.
    const sheet = document.querySelector('.ak-shell')?.clientWidth ?? 0;
    return {
      widths: [...document.querySelectorAll('.ak-rail > *')].map((block) =>
        Math.round(sheet - block.getBoundingClientRect().width),
      ),
      callout: getComputedStyle(document.querySelector('.ak-callout') as Element).breakInside,
    };
  });
  expect(seen.widths).toHaveLength(3);
  for (const short of seen.widths) expect(Math.abs(short)).toBeLessThanOrEqual(1);
  // A note is not cut in two by the end of a page.
  expect(seen.callout).toBe('avoid');
});

const hasPoppler = spawnSync('pdftotext', ['-v']).error === undefined;

/** Where a run of words first stands at or after `from`, as one number down the document. */
function place(pdf: string, phrase: string, from = 0): number {
  const wanted = phrase.toLowerCase().split(' ');
  const xml = execFileSync('pdftotext', ['-bbox', pdf, '-'], { encoding: 'utf8' });
  const words = xml.split('<page ').flatMap((sheet, number) =>
    [...sheet.matchAll(/yMin="([\d.]+)"[^>]*>([^<]*)<\/word>/gu)].map((match) => ({
      at: number * 10_000 + Number(match[1]),
      text: (match[2] ?? '').toLowerCase(),
    })),
  );
  const found = words.find(
    (word, index) =>
      word.at >= from && wanted.every((part, offset) => words[index + offset]?.text === part),
  );
  if (found === undefined) throw new Error(`"${phrase}" is not on the sheets`);
  return found.at;
}

test('on paper the blocks of a side column follow one another', async ({ page }, info) => {
  test.setTimeout(90_000);
  await onPaper(page, 'columns', COLUMNS);
  // A flex column that wraps is laid over itself where a page ends.
  const wraps = await page.evaluate(() =>
    [...document.querySelectorAll('.ak-layout-side, .ak-rail')].map((column) => {
      const style = getComputedStyle(column);
      return style.display === 'flex' && style.flexWrap !== 'nowrap';
    }),
  );
  expect(wraps).toEqual([false, false]);
  if (!hasPoppler) {
    info.annotations.push({ type: 'not-checked', description: 'PDF layout: no poppler' });
    return;
  }
  const pdf = join(workspace.dir(), 'columns.pdf');
  await exportPage({ html: compile(COLUMNS as never).html, format: 'pdf', out: pdf });
  // The chart ends, with its table's summary, above the title of the block after it.
  const chart = place(pdf, 'aside two');
  expect(place(pdf, 'data table', chart)).toBeLessThan(place(pdf, 'aside two flow'));
});

const QUARTERS = {
  type: 'roadmap',
  title: 'Plan',
  periods: ['Q1', 'Q2', 'Q3', 'Q4'],
  items: [
    { title: 'Snapshot runtime', start: 'Q1', end: 'Q2', status: 'active' },
    { title: 'Pool prewarming', start: 'Q3' },
    { title: 'Region rollout', start: 'Q4' },
  ],
};
const REPORT = "const report = await renderer.compile(specification, { network: 'deny' });";

// A side column long enough that a page ends where its roadmap starts.
const STRANDING = {
  version: 1,
  meta: { title: 'Titles on paper' },
  theme: { preset: 'newspaper' },
  blocks: [
    {
      type: 'hero',
      eyebrow: 'Donaudampfschifffahrtsgesellschaftskapitaensmuetze',
      title: 'Everything stays whole',
      description:
        'A description with https://example.com/a/very/long/path/without/any/break/point/at/all in it.',
    },
    {
      type: 'stats',
      items: [
        { label: 'Revenue', value: '$1,250,000,000' },
        { label: 'Cost', value: '12 500 000,00 €' },
        { label: 'Render', value: '47 min' },
        { label: 'Schemes', value: 'light + dark' },
      ],
    },
    {
      type: 'editorial-layout',
      rail: [
        { type: 'code', language: 'ts', text: `${REPORT}\nreturn report;` },
        {
          type: 'table',
          columns: ['Component', 'Previous release', 'This release', 'Difference'],
          rows: [
            ['Snapshot runtime', '412 ms', '181 ms', '-56%'],
            ['Pool prewarming', '38,000 requests', '61,500 requests', '+62%'],
          ],
        },
      ],
      lead: [{ type: 'story', title: 'A release changes how short functions start' }],
      aside: [QUARTERS],
    },
    {
      type: 'rail-layout',
      rail: [
        { type: 'code', language: 'ts', text: REPORT },
        QUARTERS,
        {
          type: 'callout',
          title: 'Note',
          text: 'Kapazitaetsplanungsverantwortlichkeitsbereich stays inside its box.',
        },
      ],
      blocks: [{ type: 'text', text: 'The rail beside this text holds code and a callout.' }],
    },
  ],
};

// A front page whose aside ends in a diagram, where a sheet ends too.
const SERIES = [120, 132, 101, 134, 190, 230, 210, 240, 260, 300, 330, 360];
const trend = (title: string) => ({
  type: 'chart',
  kind: 'line',
  title,
  labels: MONTHS,
  series: [{ label: 'Requests', values: SERIES }],
});
const FRONT = {
  version: 1,
  meta: { title: 'Front on paper' },
  theme: { preset: 'newspaper' },
  blocks: [
    {
      type: 'editorial-layout',
      rail: [
        {
          type: 'chart',
          kind: 'bar',
          title: 'Rail bars',
          labels: ['Snapshot runtime', 'Pool prewarming', 'Region rollout', 'Edge cache', 'Build'],
          series: [
            { label: 'Before', values: [412, 380, 295, 210, 540] },
            { label: 'After', values: [181, 240, 190, 130, 310] },
          ],
        },
        FLOW('Rail flow'),
      ],
      lead: [{ type: 'story', title: 'Lead story' }, trend('Lead line')],
      aside: [
        trend('Aside line'),
        {
          type: 'chart',
          kind: 'pie',
          title: 'Aside share',
          labels: ['Web client', 'Mobile apps', 'Partner API'],
          series: [{ label: 'Share', values: [54, 31, 15] }],
        },
        FLOW('Aside flow'),
      ],
    },
  ],
};

/** Where each word stands: its sheet, its top and its bottom. */
function sheetWords(pdf: string) {
  const xml = execFileSync('pdftotext', ['-bbox', pdf, '-'], { encoding: 'utf8' });
  return xml.split('<page ').flatMap((sheet, page) =>
    [...sheet.matchAll(/yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)">([^<]*)<\/word>/gu)].map(
      (match) => ({
        page,
        top: Number(match[1]),
        bottom: Number(match[2]),
        text: (match[3] ?? '').toLowerCase(),
      }),
    ),
  );
}

/** Section titles with nothing of their section under them on their own sheet. */
function stranded(pdf: string, titles: string[]): string[] {
  const words = sheetWords(pdf);
  return titles.flatMap((title) => {
    const wanted = title.toLowerCase().split(/\s+/u);
    return words.flatMap((_, at) => {
      if (!wanted.every((part, offset) => words[at + offset]?.text === part)) return [];
      const last = words[at + wanted.length - 1] as (typeof words)[number];
      const under = words.some((word) => word.page === last.page && word.top >= last.bottom - 1);
      return under ? [] : [`"${title}" ends sheet ${last.page}`];
    });
  });
}

const titlesOf = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.ak-main h2')].map((title) => title.textContent?.trim() ?? ''),
  );

for (const [name, source] of [
  ['stress', STRANDING],
  ['columns', COLUMNS],
  ['front', FRONT],
  ['showcase', readFileSync('fixtures/pages/theme-showcase.yaml', 'utf8')],
] as const) {
  test(`on paper no section title ends a sheet (${name})`, async ({ page }, info) => {
    test.setTimeout(90_000);
    if (!hasPoppler) {
      info.annotations.push({ type: 'not-checked', description: 'PDF layout: no poppler' });
      return;
    }
    const html = compile(source as never).html;
    await onPaper(page, `titles-${name}`, source);
    const titles = await titlesOf(page);
    expect(titles.length).toBeGreaterThan(0);
    const pdf = join(workspace.dir(), `titles-${name}.pdf`);
    await exportPage({
      html,
      format: 'pdf',
      out: pdf,
      baseDir: 'fixtures/pages',
    });
    expect(stranded(pdf, titles)).toEqual([]);
    if (name === 'stress') {
      // The roadmap's first quarter is on the sheet its title is on.
      const words = sheetWords(pdf);
      const split = words.flatMap((word, at) => {
        if (word.text !== 'plan') return [];
        const first = words.slice(at).find((next) => next.text === 'q1');
        return first?.page === word.page ? [] : [`"Plan" on sheet ${word.page}, Q1 after it`];
      });
      expect(split).toEqual([]);
    }
  });
}
