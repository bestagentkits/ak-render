import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { parse } from 'yaml';
import { exportPage } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { atEveryPrint } from './at-every-shot.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * A sheet of paper ends where it ends. A chart goes to the next one whole, so
 * its title never stays behind, and the title of a printed tab panel or
 * accordion item goes with what it holds.
 */

const workspace = browserWorkspace('paper-page-breaks');
const root = fileURLToPath(new URL('../..', import.meta.url));
const pagesDir = join(root, 'fixtures/pages');
const hasPoppler = spawnSync('pdftotext', ['-v']).error === undefined;

/** Width and height of an A4 sheet inside the exporter's margins, in CSS pixels. */
const PAPER = 673;
const SHEET = 986;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const bars = (title: string) => ({
  type: 'chart',
  kind: 'bar',
  title,
  labels: [
    'Snapshot runtime',
    'Pool prewarming',
    'Region rollout',
    'Edge cache',
    'Build queue',
    'Cold starts',
  ],
  series: [
    { label: 'Before', values: [412, 380, 295, 210, 540, 620] },
    { label: 'After', values: [181, 240, 190, 130, 310, 205] },
  ],
});
const line = (title: string) => ({
  type: 'chart',
  kind: 'line',
  title,
  labels: MONTHS,
  series: [
    { label: 'Requests', values: [120, 132, 101, 134, 190, 230, 210, 240, 260, 300, 330, 360] },
  ],
});
const flow = (title: string) => ({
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

/** Charts in every column of a front page and of two layouts. */
const front = (preset: string) => ({
  version: 1,
  meta: { title: 'Charts in narrow columns' },
  theme: { preset },
  blocks: [
    {
      type: 'editorial-layout',
      rail: [bars('Rail bars'), flow('Rail flow')],
      lead: [{ type: 'story', title: 'Lead story' }, line('Lead line')],
      aside: [
        line('Aside line'),
        {
          type: 'chart',
          kind: 'pie',
          title: 'Aside share',
          labels: ['Web client', 'Mobile apps', 'Partner API'],
          series: [{ label: 'Share', values: [54, 31, 15] }],
        },
        flow('Aside flow'),
      ],
    },
    {
      type: 'rail-layout',
      rail: [bars('Side bars'), flow('Side flow')],
      blocks: [{ type: 'text', text: 'Main text beside the rail.' }, flow('Main flow')],
    },
    {
      type: 'main-aside',
      aside: [line('Aside two'), flow('Aside two flow')],
      blocks: [{ type: 'text', text: 'Main text.' }],
    },
  ],
});

const SPECS: readonly (readonly [string, () => unknown])[] = [
  ...[
    'fixtures/pages/charts-v2.yaml',
    'fixtures/pages/dashboard.yaml',
    'fixtures/pages/benchmark-report.yaml',
    'fixtures/pages/all-components.yaml',
    'src/recipes/page-recipes/benchmark-report.yaml',
    'src/recipes/page-recipes/research-report.yaml',
  ].map((file) => [file, () => parse(readFileSync(join(root, file), 'utf8'))] as const),
  ['a newspaper front page', () => front('newspaper')],
  ['a swiss-clean front page', () => front('swiss-clean')],
];

const titles = () => ({
  charts: [...document.querySelectorAll('.ak-main .ak-chart > figcaption')].map(
    (node) => node.textContent ?? '',
  ),
  panels: [
    ...document.querySelectorAll(
      '.ak-main :is(.ak-tab-panel-title, .ak-accordion > details > summary)',
    ),
  ].map((node) => node.textContent ?? ''),
});

// Spacing and case differ between the page and the text read back from a sheet.
const key = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();

/** The lines of each sheet, in the order the page draws them. */
function sheets(file: string): string[][] {
  const text = execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8' });
  return text
    .split('\f')
    .map((sheet) => sheet.split('\n').map(key).filter(Boolean))
    .filter((lines) => lines.length > 0);
}

for (const [at, [name, spec]] of SPECS.entries()) {
  test(`no title is left at the foot of a sheet in ${name}`, async ({ page }) => {
    test.skip(!hasPoppler, 'needs pdftotext');
    test.setTimeout(90_000);
    const html = compile(spec() as never).html;
    const out = join(workspace.dir(), `sheets-${at}.pdf`);
    const [on] = await atEveryPrint(page, titles, () =>
      exportPage({ html, format: 'pdf', out, baseDir: pagesDir }),
    );
    const pages = sheets(out);
    const lines = pages.flatMap((sheet, index) =>
      sheet.map((text) => ({ text, sheet: index + 1 })),
    );
    const split: string[] = [];
    let cursor = 0;
    for (const title of on?.charts ?? []) {
      const start = lines.findIndex((l, i) => i >= cursor && l.text.includes(key(title)));
      // A chart's card ends at its data table's summary.
      const end = lines.findIndex((l, i) => i > start && l.text.includes('chartdatatable'));
      expect(start, title).toBeGreaterThanOrEqual(0);
      expect(end, title).toBeGreaterThan(start);
      if (lines[start]?.sheet !== lines[end]?.sheet) {
        split.push(`${title}: sheets ${lines[start]?.sheet} to ${lines[end]?.sheet}`);
      }
      cursor = end + 1;
    }
    for (const [index, sheet] of pages.entries()) {
      const last = sheet.at(-1);
      const panel = on?.panels.find((title) => key(title) === last);
      if (panel !== undefined) split.push(`"${panel}" ends sheet ${index + 1}`);
    }
    // Charts held whole move what follows them; the colophon still ends a sheet
    // of content and is never left one to itself.
    if (pages.at(-1)?.[0]?.includes('generatedby')) split.push('the last sheet is the colophon');
    expect(on?.charts.length).toBeGreaterThan(0);
    expect(split).toEqual([]);

    // No sheet ends on an empty part of a card: each chart is held whole, and
    // is short enough that a sheet can hold it.
    await page.setViewportSize({ width: PAPER, height: 900 });
    await page.emulateMedia({ media: 'print' });
    await page.goto(`file://${workspace.write(`sheets-${at}`, html)}`, { waitUntil: 'load' });
    const cards = await page.evaluate(() =>
      [...document.querySelectorAll('.ak-main .ak-chart')].map((chart) => ({
        inside: getComputedStyle(chart).breakInside,
        height: chart.getBoundingClientRect().height,
      })),
    );
    expect(cards.filter((card) => card.inside !== 'avoid' || card.height > SHEET)).toEqual([]);
  });
}
