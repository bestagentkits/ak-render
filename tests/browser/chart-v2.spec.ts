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

/** Bars, plots and treemaps, two to a row so a desktop card is about 470px. */
const PLOTS = `version: 1
meta: { title: Narrow plots }
blocks:
  - type: grid
    columns: 2
    blocks:
      - { type: chart, kind: bar, title: Bar, labels: [Legacy renderer, AK Render, Manual HTML], series: [{ label: Tokens, values: [22000, 6500, 41000] }, { label: Repairs, values: [3000, 500, 9000] }] }
      - { type: chart, kind: line, title: Line, labels: [January, February, March, April, May, June, July, August], series: [{ label: Revenue, values: [12400, 13800, 15100, 14100, 17950, 19000, 22500, 24100] }] }
      - { type: chart, kind: area, title: Area, labels: [W1, W2, W3, W4, W5], series: [{ label: Tests, values: [12, 64, 148, 210, 230] }, { label: Bugs, values: [30, 24, 20, 9, 4] }] }
      - { type: chart, kind: stacked-bar, title: Stacked, labels: [North, South], series: [{ label: Cloud, values: [1200000, 800000] }, { label: Support, values: [300000, 260000] }, { label: Other, values: [80000, 0] }] }
      - { type: chart, kind: stacked-bar-100, title: Share, labels: [North, South], series: [{ label: Cloud, values: [1200, 800] }, { label: Support, values: [300, 260] }] }
      - { type: chart, kind: histogram, title: Latency, dataRef: lat, x: { field: ms, label: Latency ms } }
      - { type: chart, kind: scatter, title: Scatter, dataRef: spend, x: { field: a, label: Spend }, y: { field: b, label: Signups } }
      - { type: chart, kind: treemap, title: Treemap, labels: [Infrastructure, Salaries, Marketing and growth, Tools, Travel, Legal, Misc], series: [{ label: Cost, values: [42000, 88000, 23000, 9000, 4000, 2000, 800] }] }
      - { type: chart, kind: donut, title: Donut, labels: [Direct, Search, Social], series: [{ label: Sessions, values: [1240000, 830000, 410000] }] }
      - { type: chart, kind: progress, title: Progress, labels: [Documentation, Tests, Migration], series: [{ label: Done, values: [80, 55, 20] }] }
datasets:
  lat: [{ms: 12}, {ms: 18}, {ms: 22}, {ms: 25}, {ms: 31}, {ms: 33}, {ms: 34}, {ms: 41}, {ms: 48}, {ms: 90}]
  spend: [{a: 10, b: 120}, {a: 20, b: 180}, {a: 22, b: 185}, {a: 35, b: 300}, {a: 60, b: 470}, {a: 75, b: 520}]
`;

/** Pairs of texts a reader sees on top of each other in the drawings shown. */
function collisions(page: Page) {
  return page.$$eval('figure.ak-chart .ak-chart-canvas > svg', (drawn) =>
    drawn
      .filter((svg) => getComputedStyle(svg).display !== 'none')
      .flatMap((svg) => {
        const texts = [...svg.querySelectorAll('text')]
          .filter((text) => getComputedStyle(text).opacity !== '0')
          .map((text) => ({ name: text.textContent, box: text.getBoundingClientRect() }));
        return texts.flatMap((a, index) =>
          texts
            .slice(index + 1)
            .filter(
              (b) =>
                a.box.left < b.box.right - 1 &&
                b.box.left < a.box.right - 1 &&
                a.box.top < b.box.bottom - 2 &&
                b.box.top < a.box.bottom - 2,
            )
            .map((b) => `${a.name} × ${b.name}`),
        );
      }),
  );
}

for (const width of [320, 375, 1024]) {
  test(`bars, plots and treemaps read without scrolling at ${width}px`, async ({ page }) => {
    await open(page, `plots-${width}`, PLOTS, width);
    for (const chart of await drawings(page)) {
      expect(chart.narrow, `${chart.kind} drawing`).toEqual([true]);
      expect(chart.overflow, `${chart.kind} overflow`).toBeLessThanOrEqual(0);
      expect(chart.cut, `${chart.kind} cut labels`).toBe(0);
      expect(chart.smallest, `${chart.kind} label size`).toBeGreaterThanOrEqual(9);
    }
    expect(await collisions(page)).toEqual([]);
  });
}

test('a donut keeps its total large in a phone card', async ({ page }) => {
  await open(page, 'donut-phone', PLOTS, 320);
  // A donut beside another chart has two narrow drawings; the reader sees one.
  const size = await page
    .locator('[data-ak-kind="donut"] .ak-chart-compact:visible .ak-chart-total')
    .evaluate(
      (text) =>
        Number.parseFloat(getComputedStyle(text).fontSize) *
        ((text as SVGTextElement).getScreenCTM()?.a ?? 1),
    );
  expect(size).toBeGreaterThanOrEqual(20);
});

/** Long axis titles, marker labels and category names, in the languages that need the most room. */
const LONG_WORDS = `version: 1
meta: { title: Long words, locale: vi }
blocks:
  - type: chart
    kind: scatter
    title: Độ trễ và chi phí
    data:
      - { latency: 100, cost: 2 }
      - { latency: 400, cost: 5 }
      - { latency: 900, cost: 9 }
      - { latency: 1200, cost: 12 }
    x: { field: latency, label: "Thời gian phản hồi trung bình của yêu cầu (mili giây)" }
    y: { field: cost, label: "Chi phí trung bình trên mỗi nghìn yêu cầu (đô la)" }
    markers: [{ x: 120, label: "Ngưỡng cam kết dịch vụ hằng tháng" }]
  - type: chart
    kind: stacked-bar
    title: Doanh thu theo kênh
    labels: [Quý một năm nay, Quý hai năm nay]
    series:
      - { label: Trực tuyến, values: [20, 34] }
      - { label: Đại lý, values: [12, 18] }
    markers: [{ x: Quý một năm nay, label: "Ra mắt sản phẩm mới cho doanh nghiệp" }]
  - type: chart
    kind: bar
    title: Phòng ban
    labels: [Phòng Kinh doanh khu vực miền Bắc, Phòng Chăm sóc khách hàng doanh nghiệp, Phòng Nghiên cứu và Phát triển sản phẩm, Phòng Hành chính Nhân sự tổng hợp, Ban Kiểm soát chất lượng dịch vụ]
    series: [{ label: Net, values: [6, 9, 3, 4, 5] }]
`;

for (const width of [320, 375, 470, 1024]) {
  test(`long titles, markers and labels stay whole and apart at ${width}px`, async ({ page }) => {
    await open(page, `long-words-${width}`, LONG_WORDS, width);
    for (const chart of await drawings(page)) expect(chart.cut, `${chart.kind} cut`).toBe(0);
    expect(await collisions(page)).toEqual([]);
    if (width >= 1024) return;
    // A narrow drawing wraps the long names over lines rather than clipping them.
    const said = await page.$$eval('.ak-chart-compact', (drawn) =>
      drawn.map((svg) =>
        [...svg.querySelectorAll('.ak-chart-axis-title, .ak-chart-marker-label')]
          .map((text) => text.textContent)
          .join(' '),
      ),
    );
    expect(said[0]).toContain('Ngưỡng cam kết dịch vụ hằng tháng');
    expect(said[0]).toContain('Chi phí trung bình trên mỗi nghìn yêu cầu (đô la)');
    expect(said[0]).toContain('Thời gian phản hồi trung bình của yêu cầu (mili giây)');
    expect(said[1]).toContain('Ra mắt sản phẩm mới cho doanh nghiệp');
  });
}

test('markers that stand close keep their labels apart on a wide chart', async ({ page }) => {
  const spec = `version: 1
meta: { title: Close markers }
blocks:
  - type: chart
    kind: line
    title: Net
    labels: [Jan, Feb, Mar, Apr, May, Jun]
    series: [{ label: Net, values: [1, 2, 3, 4, 5, 6] }]
    markers:
      - { x: Feb, label: Public launch of the new plan }
      - { x: Mar, label: Price change for teams }
      - { x: Apr, label: Second region opens }
`;
  await open(page, 'close-markers', spec, 1440);
  expect(await collisions(page)).toEqual([]);
});
