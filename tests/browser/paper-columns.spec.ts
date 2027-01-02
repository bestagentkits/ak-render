import { execFileSync, spawnSync } from 'node:child_process';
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
    const sheet = document.querySelector('.ak-main')?.clientWidth ?? 0;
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
