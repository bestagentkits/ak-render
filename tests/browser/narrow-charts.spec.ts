import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { exportPage } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { atEveryPrint, atEveryShot } from './at-every-shot.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * A chart in a narrow column of a layout is drawn for that column: its labels
 * stay large enough to read, none is cut and none is laid over another.
 */

const workspace = browserWorkspace('narrow-charts');

const SHOWCASE = parse(readFileSync('fixtures/pages/charts-v2.yaml', 'utf8'));

type Block = Record<string, unknown>;
const charts = (block: Block): Block[] =>
  block.type === 'chart' ? [block] : ((block.blocks as Block[] | undefined) ?? []).flatMap(charts);

const CHARTS: Block[] = [
  ...(SHOWCASE.blocks as Block[]).flatMap(charts),
  {
    type: 'chart',
    kind: 'bar',
    title: 'Cold start by step',
    labels: ['Snapshot runtime', 'Pool prewarming', 'Region rollout', 'Edge cache'],
    series: [
      { label: 'Before', values: [412, 380, 295, 210] },
      { label: 'After', values: [181, 240, 190, 130] },
    ],
  },
  {
    type: 'chart',
    kind: 'line',
    title: 'Requests by month',
    labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    series: [
      { label: 'Requests', values: [120, 132, 101, 134, 190, 230, 210, 240, 260, 300, 330, 360] },
    ],
  },
  {
    type: 'chart',
    kind: 'donut',
    title: 'Spend by team',
    labels: ['Platform', 'Product', 'Research'],
    series: [{ label: 'Spend', values: [12400, 8100, 3300] }],
  },
  {
    type: 'chart',
    kind: 'pie',
    title: 'Traffic by source',
    labels: ['Search', 'Direct', 'Referral'],
    series: [{ label: 'Visits', values: [61, 27, 12] }],
  },
  {
    type: 'chart',
    kind: 'progress',
    title: 'Migration progress',
    labels: ['Accounts', 'Invoices', 'Attachments'],
    series: [{ label: 'Done', values: [92, 64, 18] }],
  },
];

const TEXT = { type: 'text', text: 'Main text beside the column, long enough to hold its width.' };

/** Every layout column that can be narrower than a chart's usual narrow drawing. */
const LAYOUTS: Record<string, (blocks: Block[]) => Block> = {
  'rail-layout rail': (rail) => ({ type: 'rail-layout', rail, blocks: [TEXT] }),
  'editorial-layout rail': (rail) => ({
    type: 'editorial-layout',
    rail,
    lead: [TEXT],
    aside: [TEXT],
  }),
  'editorial-layout aside': (aside) => ({
    type: 'editorial-layout',
    lead: [TEXT],
    secondary: [TEXT],
    aside,
  }),
  'main-aside aside': (aside) => ({ type: 'main-aside', aside, blocks: [TEXT] }),
  'sidebar-layout sidebar': (sidebar) => ({ type: 'sidebar-layout', sidebar, blocks: [TEXT] }),
};

/** As many blocks as every side region takes. */
const groups = (size: number): Block[][] =>
  Array.from({ length: Math.ceil(CHARTS.length / size) }, (_, at) =>
    CHARTS.slice(at * size, (at + 1) * size),
  );

/** What is wrong with the chart lettering on the page, in CSS pixels. */
const lettering = () => {
  const found: string[] = [];
  for (const chart of document.querySelectorAll<HTMLElement>('.ak-chart')) {
    const canvas = chart.querySelector<HTMLElement>('.ak-chart-canvas');
    if (canvas === null) continue;
    const width = Math.round(canvas.getBoundingClientRect().width);
    const name = `${chart.querySelector('figcaption')?.textContent} in ${width}px`;
    if (canvas.scrollWidth - canvas.clientWidth > 1) {
      found.push(`${name}: ${canvas.scrollWidth - canvas.clientWidth}px out of view`);
    }
    const edge = chart.getBoundingClientRect();
    const words = [...canvas.querySelectorAll<SVGTextElement>('svg text')].flatMap((text) => {
      const svg = text.ownerSVGElement;
      if (svg === null || getComputedStyle(svg).display === 'none') return [];
      if (Number(getComputedStyle(text).opacity) < 0.5) return [];
      const box = text.getBoundingClientRect();
      if (box.width === 0) return [];
      const size =
        Number.parseFloat(getComputedStyle(text).fontSize) * (text.getScreenCTM()?.a ?? 0);
      return [{ box, size, said: text.textContent ?? '' }];
    });
    for (const { box, size, said } of words) {
      if (size < 9) found.push(`${name}: "${said}" at ${size.toFixed(1)}px`);
      if (box.left < edge.left - 1 || box.right > edge.right + 1)
        found.push(`${name}: "${said}" cut`);
    }
    words.forEach((first, at) => {
      for (const second of words.slice(at + 1)) {
        const across =
          Math.min(first.box.right, second.box.right) - Math.max(first.box.left, second.box.left);
        const down =
          Math.min(first.box.bottom, second.box.bottom) - Math.max(first.box.top, second.box.top);
        if (across > 1 && down > first.box.height * 0.3) {
          found.push(`${name}: "${first.said}" over "${second.said}"`);
        }
      }
    });
  }
  return found;
};
const faults = (page: Page) => page.evaluate(lettering);

for (const [column, layout] of Object.entries(LAYOUTS)) {
  test(`chart lettering is readable in a ${column}`, async ({ browser }) => {
    const found: string[] = [];
    for (const [at, group] of groups(4).entries()) {
      const html = compile({
        ...SHOWCASE,
        meta: { title: 'Narrow charts' },
        theme: { preset: at % 2 === 0 ? 'newspaper' : 'executive-report' },
        blocks: [layout(group)],
      }).html;
      const page = await browser.newPage();
      await page.setContent(html);
      for (const width of [320, 390, 768, 900, 1100, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        found.push(...(await faults(page)).map((fault) => `${width}: ${fault}`));
      }
      await page.close();
    }
    expect(found).toEqual([]);
  });
}

test('chart lettering is readable in a grid of four', async ({ browser }) => {
  const found: string[] = [];
  for (const group of groups(4)) {
    const page = await browser.newPage();
    await page.setContent(
      compile({
        ...SHOWCASE,
        meta: { title: 'Narrow charts' },
        blocks: [{ type: 'grid', columns: 4, blocks: group }],
      }).html,
    );
    for (const width of [900, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      found.push(...(await faults(page)).map((fault) => `${width}: ${fault}`));
    }
    await page.close();
  }
  expect(found).toEqual([]);
});

test('a strip of charts scrolls by itself, never the page', async ({ browser }) => {
  const over: string[] = [];
  for (const count of [3, 4, 5]) {
    const page = await browser.newPage();
    await page.setContent(
      compile({
        ...SHOWCASE,
        meta: { title: 'Chart strip' },
        blocks: [{ type: 'rail-layout', rail: CHARTS.slice(0, count), blocks: [TEXT] }],
      }).html,
    );
    for (const width of [390, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (extra > 0) over.push(`${count} charts at ${width}px: ${extra}px`);
    }
    await page.close();
  }
  expect(over).toEqual([]);
});

const MONTHLY = CHARTS.find((chart) => chart.title === 'Requests by month') as Block;
const BY_STEP = CHARTS.find((chart) => chart.title === 'Cold start by step') as Block;

// Bar and line charts in every kind of column, and one in the lead of a front page.
const FRONT = (preset: string) => ({
  version: 1,
  meta: { title: 'Charts in narrow columns' },
  theme: { preset },
  blocks: [
    {
      type: 'editorial-layout',
      rail: [{ ...BY_STEP, title: 'Rail bars' }],
      lead: [
        { type: 'story', title: 'Lead story' },
        { ...MONTHLY, title: 'Lead line' },
      ],
      aside: [{ ...MONTHLY, title: 'Aside line' }],
    },
    {
      type: 'rail-layout',
      rail: [{ ...BY_STEP, title: 'Side bars' }],
      blocks: [TEXT, { ...MONTHLY, title: 'Main line' }],
    },
    { type: 'main-aside', aside: [{ ...MONTHLY, title: 'Aside two' }], blocks: [TEXT] },
  ],
});

/** Labels of the slim line drawing that sit as near to another point as to their own. */
const misplaced = () => {
  const centre = (node: Element) => {
    const box = node.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  let seen = 0;
  const found = [...document.querySelectorAll('.ak-chart svg.ak-chart-slim')]
    .filter((svg) => getComputedStyle(svg).display !== 'none')
    .flatMap((svg) => {
      const points = [...svg.querySelectorAll('.ak-chart-point')];
      return [...svg.querySelectorAll('.ak-chart-point + .ak-chart-value--shown')].flatMap(
        (label) => {
          seen += 1;
          const own = label.previousElementSibling as Element;
          const at = centre(label);
          const away = (point: Element) =>
            Math.hypot(centre(point).x - at.x, centre(point).y - at.y);
          const next = Math.min(...points.filter((point) => point !== own).map(away));
          return away(own) + 8 <= next
            ? []
            : [`${label.textContent}: ${away(own).toFixed(0)}px away, ${next.toFixed(0)}px`];
        },
      );
    });
  return { seen, found };
};

/** The state of the page the exporter's picture or sheet is taken from. */
async function captured<T>(
  page: Page,
  html: string,
  probe: () => T,
  format: 'png' | 'pdf',
  width: number,
): Promise<T> {
  const take = format === 'png' ? atEveryShot : atEveryPrint;
  const out = join(workspace.dir(), `front-${format}-${width}.${format}`);
  const [first] = await take(page, probe, () =>
    exportPage({ html, format, out, scale: 1, viewport: { width, height: 900 } }),
  );
  if (first === undefined) throw new Error('the export took nothing');
  return first;
}

for (const preset of ['newspaper', 'swiss-clean']) {
  test(`chart lettering is readable in pictures and on paper (${preset})`, async ({ page }) => {
    test.setTimeout(90_000);
    const html = compile(FRONT(preset) as never).html;
    const found: string[] = [];
    let labels = 0;
    for (const [format, width] of [
      ['png', 1024],
      ['png', 1440],
      ['pdf', 672],
    ] as const) {
      const wrong = await captured(page, html, lettering, format, width);
      found.push(...wrong.map((fault) => `${format} ${width}: ${fault}`));
      if (format === 'pdf') continue;
      const points = await captured(page, html, misplaced, format, width);
      labels += points.seen;
      found.push(...points.found.map((fault) => `${format} ${width}: ${fault}`));
    }
    expect(labels).toBeGreaterThan(0);
    expect(found).toEqual([]);
  });
}

// A sheet of paper is a little narrower than the wide drawing's own type needs.
const SHEET = 672;

/** How the sheet lays each chart out: what it draws, where, and what it says. */
const drawings = () =>
  [...document.querySelectorAll<HTMLElement>('.ak-chart')].map((chart) => {
    const canvas = chart.querySelector('.ak-chart-canvas') as HTMLElement;
    const drawing = [...canvas.querySelectorAll<SVGSVGElement>(':scope > svg')].find(
      (svg) => getComputedStyle(svg).display !== 'none',
    ) as SVGSVGElement;
    const box = drawing.getBoundingClientRect();
    const title = (chart.querySelector('figcaption') as HTMLElement).getBoundingClientRect();
    return {
      title: chart.querySelector('figcaption')?.textContent ?? '',
      kind: chart.dataset.akKind ?? '',
      wide: !drawing.classList.contains('ak-chart-compact'),
      indent: Math.round(box.left - title.left),
      fill: box.width / canvas.getBoundingClientRect().width,
      said: [...drawing.querySelectorAll('text')]
        .filter((text) => Number(getComputedStyle(text).opacity) >= 0.5)
        .map((text) => text.textContent ?? ''),
    };
  });

/** The same chart page as a sheet draws it, with what is wrong in its lettering. */
async function onSheet(page: Page, spec: unknown) {
  await page.setViewportSize({ width: SHEET, height: 900 });
  await page.emulateMedia({ media: 'print' });
  // A second page written over the first would keep the first one's policy.
  await page.goto('about:blank');
  await page.setContent(compile(spec as never).html);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return { charts: await page.evaluate(drawings), faults: await faults(page) };
}

const values = (chart: Block): string[] =>
  (chart.series as { values: number[] }[]).flatMap((series) =>
    series.values.map((value) => String(value)),
  );

for (const preset of ['newspaper', 'swiss-clean', 'executive-report']) {
  test(`axis charts are drawn across the sheet with their figures (${preset})`, async ({
    page,
  }) => {
    const { charts, faults } = await onSheet(page, FRONT(preset));
    expect(faults).toEqual([]);
    expect(charts.length).toBeGreaterThan(0);
    for (const chart of charts) {
      expect(chart.wide, chart.title).toBe(true);
      expect(chart.fill, chart.title).toBeGreaterThanOrEqual(0.85);
      const source = chart.kind === 'bar' ? BY_STEP : MONTHLY;
      expect(
        values(source).filter((value) => !chart.said.includes(value)),
        chart.title,
      ).toEqual([]);
    }
  });
}

// Thirty-two bars stand too close for a figure over each.
const CROWDED = {
  type: 'chart',
  kind: 'bar',
  title: 'Crowded bars',
  labels: Array.from({ length: 8 }, (_, at) => `Snapshot runtime ${at + 1}`),
  series: ['North', 'South', 'East', 'West'].map((label, series) => ({
    label,
    values: Array.from({ length: 8 }, (_, at) => 412 + at * 37 + series * 11),
  })),
};

test('a chart too crowded for the sheet keeps its narrow drawing, in line with its title', async ({
  page,
}) => {
  const { charts, faults } = await onSheet(page, {
    version: 1,
    meta: { title: 'Crowded' },
    blocks: [CROWDED],
  });
  expect(faults).toEqual([]);
  const [chart] = charts;
  expect(chart?.wide).toBe(false);
  expect(Math.abs(chart?.indent ?? 99)).toBeLessThanOrEqual(8);
  expect(values(CROWDED).filter((value) => !chart?.said.includes(value))).toEqual([]);
});

test('every kind of chart is lettered to be read on a sheet, and none is set adrift', async ({
  page,
}) => {
  for (const preset of ['newspaper', 'swiss-clean', 'terminal-mono']) {
    const { charts, faults } = await onSheet(page, { ...SHOWCASE, theme: { preset } });
    expect(faults, preset).toEqual([]);
    const adrift = charts.filter(
      (chart) =>
        !['donut', 'gauge', 'pie'].includes(chart.kind) &&
        Math.abs(chart.indent) > 8 &&
        chart.fill < 0.85,
    );
    expect(
      adrift.map((chart) => chart.title),
      preset,
    ).toEqual([]);
    const across = charts.filter((chart) =>
      ['bar', 'line', 'area', 'stacked-bar', 'stacked-bar-100', 'histogram', 'waterfall'].includes(
        chart.kind,
      ),
    );
    expect(
      across.filter((chart) => !chart.wide).map((chart) => chart.title),
      preset,
    ).toEqual([]);
  }
});

// A figure set under the axis line reads as one of the axis's own ticks.
const sunk = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '.ak-chart:is([data-ak-kind="line"],[data-ak-kind="area"],[data-ak-kind="scatter"])',
    ),
  ].flatMap((chart) => {
    const drawing = [...chart.querySelectorAll<SVGSVGElement>('.ak-chart-canvas>svg')].find(
      (svg) => getComputedStyle(svg).display !== 'none',
    ) as SVGSVGElement;
    const floor = Math.max(
      ...[...drawing.querySelectorAll('.ak-chart-axis, .ak-chart-grid')].map(
        (line) => line.getBoundingClientRect().bottom,
      ),
    );
    return (
      [...drawing.querySelectorAll('.ak-chart-value')]
        .filter((text) => Number(getComputedStyle(text).opacity) >= 0.5)
        // The glyph box reaches under the baseline by its descent, about a fifth of it.
        .filter((text) => {
          const box = text.getBoundingClientRect();
          return box.bottom - box.height * 0.2 > floor;
        })
        .map((text) => `${chart.querySelector('figcaption')?.textContent}: ${text.textContent}`)
    );
  });

test('no figure on a sheet is set under the axis line', async ({ page }) => {
  await onSheet(page, SHOWCASE);
  expect(await page.evaluate(sunk)).toEqual([]);
});

// A Han, kana or Hangul character takes about its type size, twice a Latin letter's.
const REGIONS = [
  '東京都心部の総売上高額',
  '大阪府北部の総売上高額',
  '名古屋市内の総売上高額',
  '福岡県全域の総売上高額',
  '札幌市近郊の総売上高額',
  '仙台市周辺の総売上高額',
];
const byRegion = (kind: string) => ({
  type: 'chart',
  kind,
  title: `Sales by region, ${kind}`,
  labels: REGIONS,
  series: [
    { label: '前年', values: [412, 380, 295, 210, 540, 620] },
    { label: '今年', values: [212, 180, 195, 110, 240, 320] },
  ],
});
const BY_QUARTER = {
  type: 'chart',
  kind: 'line',
  title: 'Revenue by quarter',
  labels: [
    '第一季度营业收入总额',
    '第二季度营业收入总额',
    '第三季度营业收入总额',
    '第四季度营业收入总额',
    '下一年度营业收入预测',
  ],
  series: [{ label: '收入', values: [412, 380, 295, 210, 540] }],
};

/** Lettering that reaches past its own canvas. */
const spilt = () =>
  [...document.querySelectorAll<HTMLElement>('.ak-chart')].flatMap((chart) => {
    const canvas = chart.querySelector('.ak-chart-canvas') as HTMLElement;
    const edge = canvas.getBoundingClientRect();
    return [...canvas.querySelectorAll<SVGTextElement>(':scope > svg text')]
      .filter((text) => Number(getComputedStyle(text).opacity) >= 0.5)
      .filter((text) => {
        const box = text.getBoundingClientRect();
        return box.width > 0 && (box.left < edge.left - 1 || box.right > edge.right + 1);
      })
      .map((text) => `${chart.querySelector('figcaption')?.textContent}: ${text.textContent}`);
  });

test('names in Japanese and Chinese get the room their wide characters take', async ({ page }) => {
  const { faults } = await onSheet(page, {
    version: 1,
    meta: { title: 'Regions', locale: 'ja' },
    blocks: [byRegion('bar'), byRegion('stacked-bar'), BY_QUARTER],
  });
  expect(faults).toEqual([]);
  expect(await page.evaluate(spilt)).toEqual([]);
});

// Longer than a phone's row holds, though not by count of characters.
const LONG_NAMES = {
  type: 'chart',
  kind: 'bar',
  title: 'Work done',
  labels: [
    'バックエンド基盤の移行作業と負荷試験および性能検証の完了報告',
    'フロントエンド画面の刷新作業と利用者向け説明資料の作成完了',
  ],
  series: [
    { label: '前年', values: [82, 40] },
    { label: '今年', values: [92, 64] },
  ],
};

test('a long Japanese name is shortened to the room of a phone row', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await page.setContent(
    compile({ version: 1, meta: { title: 'Work', locale: 'ja' }, blocks: [LONG_NAMES] } as never)
      .html,
  );
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(await faults(page)).toEqual([]);
  expect(await page.evaluate(spilt)).toEqual([]);
});

// Three lines that run close: a figure over one point stands by another's.
const CLOSE = {
  version: 1,
  meta: { title: 'Close lines' },
  blocks: [
    {
      type: 'chart',
      kind: 'line',
      title: 'Forecasts that run together',
      labels: ['2024', '2025', '2026', '2027', '2028'],
      series: [
        { label: 'Bear', values: [61, 63, 68, 66, 70] },
        { label: 'Base', values: [58, 66, 65, 72, 69] },
        { label: 'Bull', values: [64, 60, 72, 70, 77] },
      ],
    },
  ],
};

// Figures as long as these are wider than the room between their points.
const LONG_FIGURES = {
  version: 1,
  meta: { title: 'Long figures' },
  datasets: {
    requests: [
      [908, 80],
      [12, 99],
      [205, 64],
      [428, 3],
      [173, 76],
      [754, 25],
      [858, 81],
    ].map(([latency, cost]) => ({ model: 'Sonnet', latency, cost })),
  },
  blocks: [
    {
      type: 'chart',
      kind: 'scatter',
      title: 'Latency against cost',
      dataRef: 'requests',
      x: { field: 'latency', label: 'Latency', format: 'duration' },
      y: { field: 'cost', label: 'Cost', format: 'currency', currency: 'USD' },
      series: { field: 'model' },
    },
  ],
};

const POINT_PAGES: readonly (readonly [string, unknown])[] = [
  ...[
    'fixtures/compose/investment-report.spec.yaml',
    'fixtures/pages/charts-v2.yaml',
    'fixtures/pages/complex-dashboard.yaml',
    'src/recipes/page-recipes/research-report.yaml',
  ].map((file) => [file, parse(readFileSync(file, 'utf8'))] as const),
  ['three close lines', CLOSE],
  ['a scatter of long figures', LONG_FIGURES],
];

/**
 * Figures of a point chart that stand no clearer to their own point than to
 * another one somewhere else, on canvases `min` to `max` wide, by `lead` pixels.
 * The figure is measured from its middle, and from the nearest edge of its box:
 * a wide one can have its middle by one point and an end over another.
 */
const strayed = ({ min, max, lead }: { min: number; max: number; lead: number }) => {
  const centre = (node: Element) => {
    const box = node.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const apart = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot(a.x - b.x, a.y - b.y);
  let seen = 0;
  const found = [
    ...document.querySelectorAll<HTMLElement>(
      '.ak-chart:is([data-ak-kind="line"],[data-ak-kind="area"],[data-ak-kind="scatter"])',
    ),
  ].flatMap((chart) => {
    const canvas = chart.querySelector('.ak-chart-canvas') as HTMLElement;
    const width = canvas.getBoundingClientRect().width;
    if (width < min || width > max) return [];
    const drawing = [...canvas.querySelectorAll<SVGSVGElement>(':scope > svg')].find(
      (svg) => getComputedStyle(svg).display !== 'none',
    ) as SVGSVGElement;
    const points = [...drawing.querySelectorAll('.ak-chart-point')].map(centre);
    return [...drawing.querySelectorAll('.ak-chart-point + .ak-chart-value')]
      .filter((label) => Number(getComputedStyle(label).opacity) >= 0.5)
      .flatMap((label) => {
        seen += 1;
        const own = centre(label.previousElementSibling as Element);
        const at = centre(label);
        const elsewhere = points.filter((point) => apart(point, own) > 1);
        const next = Math.min(...elsewhere.map((point) => apart(point, at)));
        const box = label.getBoundingClientRect();
        const toBox = (point: { x: number; y: number }) =>
          Math.hypot(
            Math.max(box.left - point.x, 0, point.x - box.right),
            Math.max(box.top - point.y, 0, point.y - box.bottom),
          );
        const beside = Math.min(...elsewhere.map(toBox));
        const name = `${chart.querySelector('figcaption')?.textContent} ${Math.round(width)}px: "${label.textContent}"`;
        return [
          ...(apart(own, at) + lead <= next
            ? []
            : [
                `${name} ${apart(own, at).toFixed(0)}px from its point, ${next.toFixed(0)}px from another`,
              ]),
          ...(toBox(own) + 1 <= beside
            ? []
            : [
                `${name} has its box ${toBox(own).toFixed(1)}px from its point, ${beside.toFixed(1)}px from another`,
              ]),
        ];
      });
  });
  return { seen, found };
};

for (const [name, spec] of POINT_PAGES) {
  test(`every figure on a sheet stands by its own point in ${name}`, async ({ page }) => {
    const found: string[] = [];
    let seen = 0;
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize({ width: SHEET, height: 900 });
    await page.setContent(compile(spec as never).html);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    for (const [media, width] of [
      ['print', SHEET],
      ['screen', 690],
      ['screen', 720],
      ['screen', 750],
    ] as const) {
      await page.emulateMedia({ media });
      await page.setViewportSize({ width, height: 900 });
      const at = await page.evaluate(strayed, { min: 620, max: 685, lead: 5 });
      seen += at.seen;
      found.push(...at.found.map((fault) => `${media} ${width}: ${fault}`));
    }
    expect(seen).toBeGreaterThan(0);
    expect(found).toEqual([]);
  });
}

for (const [name, spec] of POINT_PAGES) {
  test(`every figure on a phone stands by its own point in ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 900 });
    await page.setContent(compile(spec as never).html);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const at = await page.evaluate(strayed, { min: 0, max: 560, lead: 3 });
    expect(at.seen).toBeGreaterThan(0);
    expect(at.found).toEqual([]);
  });
}

test('on a phone points on one spot share one figure', async ({ page }) => {
  const spec = parse(readFileSync('fixtures/compose/investment-report.spec.yaml', 'utf8'));
  await page.setViewportSize({ width: 375, height: 900 });
  await page.setContent(compile(spec).html);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const written = await page.evaluate(() =>
    [...document.querySelectorAll<SVGTextElement>('.ak-chart-point + .ak-chart-value')]
      .filter((label) => Number(getComputedStyle(label).opacity) >= 0.5)
      .filter((label) => label.getBoundingClientRect().width > 0)
      .map((label) => {
        const point = label.previousElementSibling as Element;
        const drawing = label.closest('.ak-chart')?.querySelector('figcaption')?.textContent;
        return `${drawing}: "${label.textContent}" at ${point.getAttribute('cx')},${point.getAttribute('cy')}`;
      }),
  );
  // The three scenarios start from one figure.
  expect(written.filter((entry) => entry.includes('"18M"'))).toHaveLength(1);
  expect(written.filter((entry, at) => written.indexOf(entry) !== at)).toEqual([]);
});

const DISTRICTS = [
  '東京都心部の総売上高額',
  '大阪府北部の総売上高額',
  '名古屋市内の総売上高額',
  '福岡県全域の総売上高額',
  '札幌市近郊の総売上高額',
  '仙台市周辺の総売上高額',
  '広島市中央の総売上高額',
  '京都市東部の総売上高額',
];
const STAGES = [
  '無料トライアル登録者の総数',
  'ウェブサイト訪問者の総数',
  '有料プラン契約者数',
  '年間契約への更新と継続利用者の合計の人数',
];
const districts = (count: number, length = 11) => ({
  type: 'chart',
  kind: 'bar',
  title: `${count} names of ${length}`,
  labels: DISTRICTS.slice(0, count).map((name) => name.slice(0, length)),
  series: [{ label: '売上', values: DISTRICTS.slice(0, count).map((_, at) => 412 - at * 20) }],
});

test('long Japanese names keep apart on a wide screen, and are whole where they fit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setContent(
    compile({
      version: 1,
      meta: { title: 'Districts', locale: 'ja' },
      theme: { preset: 'swiss-clean' },
      blocks: [
        districts(6),
        districts(7),
        districts(8),
        districts(8, 9),
        {
          type: 'chart',
          kind: 'funnel',
          title: 'Stages',
          labels: STAGES,
          series: [{ label: '人数', values: [412, 392, 372, 352] }],
        },
      ],
    } as never).html,
  );
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const drawn = await page.evaluate(() =>
    [...document.querySelectorAll('.ak-chart')].map((chart) => {
      const drawing = [...chart.querySelectorAll<SVGSVGElement>('.ak-chart-canvas > svg')].find(
        (svg) => getComputedStyle(svg).display !== 'none',
      ) as SVGSVGElement;
      const words = [...drawing.querySelectorAll('text')]
        .filter((text) => Number(getComputedStyle(text).opacity) >= 0.5)
        .map((text) => ({ said: text.textContent ?? '', box: text.getBoundingClientRect() }));
      const over = words.flatMap((a, at) =>
        words
          .slice(at + 1)
          .filter(
            (b) =>
              Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 1 &&
              Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 1,
          )
          .map((b) => `${a.said} over ${b.said}`),
      );
      const rows = [...drawing.querySelectorAll('.ak-chart-label--row')].map((label, at) => ({
        said: label.textContent ?? '',
        // A name keeps a little air before its own bar.
        onBar:
          label.getBoundingClientRect().right + 4 >
          (drawing.querySelectorAll('.ak-chart-bar')[at]?.getBoundingClientRect().left ?? 0),
      }));
      return {
        over,
        names: words.map((word) => word.said).filter((said) => said.includes('の')),
        rows,
      };
    }),
  );
  expect(drawn.flatMap((chart) => chart.over)).toEqual([]);
  // Six have the room to be written out.
  expect(drawn[0]?.names).toEqual(DISTRICTS.slice(0, 6));
  const rows = drawn[4]?.rows ?? [];
  expect(rows.map((row) => row.onBar)).toEqual([false, false, false, false]);
  expect(rows.slice(0, 3).map((row) => row.said)).toEqual(STAGES.slice(0, 3));
  expect(rows[3]?.said.endsWith('…')).toBe(true);
});

// The last parts are too small to hold their own names.
const MODULES = [
  'Fonts',
  'Render',
  'Charts',
  'Runtime',
  'Themes',
  'Data',
  'Registry',
  'Diagnostics',
];
const treemap = (labels: readonly string[]) => ({
  version: 1,
  meta: { title: 'Bytes', locale: 'ja' },
  blocks: [
    {
      type: 'chart',
      kind: 'treemap',
      title: 'Bytes by module',
      labels,
      series: [{ label: 'kB', values: [64, 48.2, 31.4, 22.8, 17.6, 12.1, 9.8, 4.3] }],
    },
  ],
});

/** Words written in a treemap part that do not stay inside it. */
const overflowing = () =>
  [...document.querySelectorAll<SVGSVGElement>('.ak-chart-canvas>svg')]
    .filter((svg) => getComputedStyle(svg).display !== 'none')
    .flatMap((svg) => {
      const cells = [...svg.querySelectorAll('.ak-chart-cell')].map((cell) =>
        cell.getBoundingClientRect(),
      );
      return [...svg.querySelectorAll('.ak-chart-cell-label,.ak-chart-cell-value')]
        .filter((text) => {
          const box = text.getBoundingClientRect();
          return !cells.some(
            (cell) =>
              box.left >= cell.left - 1 &&
              box.right <= cell.right + 1 &&
              box.top >= cell.top - 1 &&
              box.bottom <= cell.bottom + 1,
          );
        })
        .map((text) => text.textContent ?? '');
    });

for (const preset of ['newspaper', 'swiss-clean']) {
  test(`a treemap is drawn across the sheet with every part named (${preset})`, async ({
    page,
  }) => {
    const { charts, faults } = await onSheet(page, { ...treemap(MODULES), theme: { preset } });
    expect(faults).toEqual([]);
    expect(await page.evaluate(overflowing)).toEqual([]);
    const [chart] = charts;
    expect(chart?.fill).toBeGreaterThanOrEqual(0.85);
    expect(MODULES.filter((name) => !chart?.said.includes(name))).toEqual([]);
  });
}

// Wide characters take more of a part than their count says.
const AREAS = [
  '東京都心部の総売上高の推移',
  '大阪府北部の総売上高の推移',
  '名古屋市内の総売上高の推移',
  '福岡県全域の総売上高の推移',
  '札幌市近郊の総売上高の推移',
  '仙台市周辺の総売上高の推移',
  '広島市中央の総売上高の推移',
  '京都市東部の総売上高の推移',
];

test('Japanese names in a treemap stay inside their parts on a phone and on a sheet', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await page.setContent(compile(treemap(AREAS) as never).html);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(await faults(page)).toEqual([]);
  expect(await page.evaluate(overflowing)).toEqual([]);
  await onSheet(page, treemap(AREAS));
  expect(await page.evaluate(overflowing)).toEqual([]);
});
