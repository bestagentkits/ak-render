import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { CHART_KINDS } from '../../src/blocks/chart/chart-kinds.js';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('chart-v2');
const fixture = readFileSync(
  fileURLToPath(new URL('../../fixtures/pages/charts-v2.yaml', import.meta.url)),
  'utf8',
);

/** A legend with many long series names, which must wrap rather than widen the page. */
const LONG_LEGEND = `version: 1
meta: { title: Legend wrap }
blocks:
  - type: chart
    kind: stacked-bar
    title: Many series
    labels: [Q1, Q2]
    series:
${Array.from(
  { length: 6 },
  (_, index) =>
    `      - { label: "Series with a deliberately long descriptive name ${index}", values: [${index + 1}, ${index + 2}] }`,
).join('\n')}
`;

async function open(page: Page, name: string, source: string, width: number): Promise<void> {
  const target = workspace.write(name, compile(source).html);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
}

test('every chart kind fits a 320px viewport without page overflow', async ({ page }) => {
  await open(page, 'charts-v2', fixture, 320);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  const kinds = await page.$$eval('figure.ak-chart', (figures) =>
    figures.map((figure) => figure.getAttribute('data-ak-kind')),
  );
  const v2Kinds = CHART_KINDS.filter(
    (kind) => !['line', 'area', 'pie', 'donut', 'sparkline', 'progress'].includes(kind),
  );
  for (const kind of v2Kinds) expect(kinds).toContain(kind);
  // Each figure stays inside the viewport; wide plots scroll inside their canvas.
  const widest = await page.$$eval('figure.ak-chart', (figures) =>
    Math.max(...figures.map((figure) => figure.getBoundingClientRect().right)),
  );
  expect(widest).toBeLessThanOrEqual(320);
});

test('a long legend wraps inside its figure', async ({ page }) => {
  await open(page, 'legend-wrap', LONG_LEGEND, 320);
  const layout = await page.$eval('.ak-chart-legend', (legend) => {
    const box = legend.getBoundingClientRect();
    const items = [...legend.querySelectorAll('li')].map((item) => item.getBoundingClientRect());
    return {
      right: box.right,
      figureRight: (legend.closest('figure') as HTMLElement).getBoundingClientRect().right,
      rows: new Set(items.map((item) => Math.round(item.top))).size,
    };
  });
  expect(layout.right).toBeLessThanOrEqual(layout.figureRight);
  expect(layout.rows).toBeGreaterThan(1);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

/** The kinds that swap to a narrow drawing instead of scrolling. */
const NARROW = `version: 1
meta: { title: Narrow charts }
blocks:
  - type: chart
    kind: funnel
    title: Funnel
    labels: [Visit, Signup, Activated, Paid]
    series: [{ label: Users, values: [12000, 2005, 760, 190] }]
  - type: chart
    kind: waterfall
    title: Bridge
    labels: [Start, New, Churn, End]
    series: [{ label: MRR, values: [100, 30, -12, 118] }]
  - type: chart
    kind: heatmap
    title: Activity
    dataRef: load
    x: { field: day }
    y: { field: half }
    value: { field: load }
  - type: chart
    kind: gauge
    title: Activation
    labels: [Activation]
    series: [{ label: Activation, values: [38] }]
    target: 45
datasets:
  load:
    - { day: Mon, half: AM, load: 3 }
    - { day: Tue, half: AM, load: 9 }
    - { day: Mon, half: PM, load: 8 }
    - { day: Tue, half: PM, load: 4 }
`;

function drawings(page: Page) {
  return page.$$eval('figure.ak-chart', (figures) =>
    figures.map((figure) => {
      const canvas = figure.querySelector('.ak-chart-canvas') as HTMLElement;
      const shown = [...canvas.querySelectorAll(':scope > svg')].filter(
        (svg) => getComputedStyle(svg).display !== 'none',
      );
      const box = canvas.getBoundingClientRect();
      const texts = shown
        .flatMap((svg) => [...svg.querySelectorAll('text')])
        .filter((text) => getComputedStyle(text).opacity !== '0');
      return {
        kind: figure.getAttribute('data-ak-kind'),
        narrow: shown.map((svg) => svg.classList.contains('ak-chart-compact')),
        overflow: canvas.scrollWidth - canvas.clientWidth,
        smallest: Math.min(
          ...texts.map(
            (text) =>
              Number.parseFloat(getComputedStyle(text).fontSize) *
              ((text as SVGTextElement).getScreenCTM()?.a ?? 1),
          ),
        ),
        cut: texts.filter((text) => {
          const own = text.getBoundingClientRect();
          return own.left < box.left - 1 || own.right > box.right + 1;
        }).length,
      };
    }),
  );
}

test('funnel, waterfall, heatmap and gauge fit a phone with legible labels', async ({ page }) => {
  await open(page, 'narrow-phone', NARROW, 375);
  const charts = await drawings(page);
  expect(charts.map((chart) => chart.kind)).toEqual(['funnel', 'waterfall', 'heatmap', 'gauge']);
  for (const chart of charts) {
    expect(chart.narrow, `${chart.kind} drawing`).toEqual([true]);
    expect(chart.overflow, `${chart.kind} overflow`).toBeLessThanOrEqual(0);
    expect(chart.cut, `${chart.kind} cut labels`).toBe(0);
    expect(chart.smallest, `${chart.kind} label size`).toBeGreaterThanOrEqual(10);
  }
  // The narrow drawing keeps the name the wide one carries.
  await expect(page.getByRole('img', { name: /Visit 12,000/u })).toBeVisible();
});

test('a wide figure keeps the wide drawing', async ({ page }) => {
  await open(page, 'narrow-desktop', NARROW, 1440);
  for (const chart of await drawings(page)) {
    expect(chart.narrow, `${chart.kind} drawing`).toEqual([false]);
    expect(chart.overflow, `${chart.kind} overflow`).toBeLessThanOrEqual(0);
  }
});
