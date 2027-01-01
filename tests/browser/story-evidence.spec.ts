import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * The evidence a story holds, as a reader sees it: a long figure stays on one
 * line and under the headline, a linked figure carries no outbound arrow, and a
 * highlighted chart keeps every entry of its legend apart.
 */

const workspace = browserWorkspace('story-evidence');

const STATS = {
  type: 'stats',
  items: [
    { label: 'Monthly downloads', value: '$1,250,000', href: 'https://news.example.com/figures' },
    { label: 'Requests served', value: '42,000,000' },
  ],
};
const KPI = {
  type: 'kpi',
  items: [
    { label: 'Annual revenue', value: '€3,400,000' },
    { label: 'Active seats', value: '12,480,000' },
  ],
};

const story = (id: string, prominence: string, blocks: unknown[]) => ({
  type: 'story',
  id,
  prominence,
  title: `${id} story about a release`,
  summary: 'A short standfirst about what happened this week.',
  blocks,
});

// No masthead, so the lead headline takes its smaller size under the page title.
const figurePage = (preset: string | undefined) => ({
  version: 1,
  meta: { title: 'Figures inside stories' },
  ...(preset === undefined ? {} : { theme: { preset } }),
  blocks: [
    {
      type: 'editorial-layout',
      lead: [story('lead', 'lead', [STATS, KPI])],
      secondary: [story('feature', 'feature', [STATS, KPI]), story('brief', 'brief', [STATS, KPI])],
      aside: [story('side', 'feature', [STATS, KPI])],
    },
  ],
});

async function open(page: Page, name: string, spec: unknown, width: number): Promise<void> {
  const html = compile(spec as never).html;
  const target = workspace.write(name, html);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
}

const figures = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '.ak-story-exhibits .ak-stat dd, .ak-story-exhibits .ak-kpi-value',
      ),
    ].map((value) => {
      const size = Number.parseFloat(getComputedStyle(value).fontSize);
      const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
      const rects: DOMRect[] = [];
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        rects.push(...range.getClientRects());
      }
      const tops = rects.map((rect) => rect.top).sort((a, b) => a - b);
      const lines = tops.filter((top, at) => at === 0 || top - (tops[at - 1] ?? 0) > size / 2);
      const card = value.closest('.ak-stat, .ak-kpi-card')?.getBoundingClientRect();
      const title = value.closest('.ak-story')?.querySelector('.ak-story-title');
      return {
        text: value.textContent,
        story: value.closest('.ak-story')?.getAttribute('data-prominence'),
        lines: lines.length,
        inside: rects.every(
          (rect) => rect.left >= (card?.left ?? 0) - 1 && rect.right <= (card?.right ?? 0) + 1,
        ),
        size,
        headline: title ? Number.parseFloat(getComputedStyle(title).fontSize) : 0,
      };
    }),
  );

for (const preset of [undefined, 'newspaper', 'crimson-press']) {
  test(`a long figure in a story takes one line under the headline (${preset ?? 'default'})`, async ({
    page,
  }) => {
    await open(page, `figures-${preset ?? 'default'}`, figurePage(preset), 320);
    for (const width of [320, 390, 768, 1024, 1100, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const found = await figures(page);
      expect(found).toHaveLength(16);
      for (const figure of found) {
        const at = `${figure.text} in a ${figure.story} story at ${width}px`;
        expect(figure.lines, at).toBe(1);
        expect(figure.inside, `${at} stays in its card`).toBe(true);
        expect(figure.size, `${at} under the headline`).toBeLessThanOrEqual(figure.headline + 0.5);
      }
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

test('a long linked figure on a phone takes a row of its own', async ({ page }) => {
  const spec = {
    version: 1,
    meta: { title: 'Linked figures' },
    blocks: [
      {
        type: 'stats',
        items: [...STATS.items, { label: 'Score', value: '60', href: 'https://example.com/score' }],
      },
    ],
  };
  await open(page, 'phone-figures', spec, 320);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const cells = await page.$$eval('.ak-stat dd', (values) =>
      values.map((value) => {
        const range = document.createRange();
        range.selectNodeContents(value.querySelector('a') ?? value);
        const card = value.closest('.ak-stat')?.getBoundingClientRect();
        const rects = [...range.getClientRects()];
        return {
          text: value.textContent,
          lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
          inside: rects.every((rect) => rect.right <= (card?.right ?? 0) + 1),
        };
      }),
    );
    for (const cell of cells) {
      expect(cell.lines, `${cell.text} at ${width}px`).toBe(1);
      expect(cell.inside, `${cell.text} stays in its cell at ${width}px`).toBe(true);
    }
  }
});

test('a linked figure to another site carries no outbound arrow', async ({ page }) => {
  const spec = {
    version: 1,
    meta: { title: 'Linked figures' },
    blocks: [STATS, { type: 'story', id: 'a', title: 'A story', summary: 'One.', blocks: [STATS] }],
  };
  await open(page, 'arrow', spec, 1024);
  const after = await page.$$eval('a.ak-stat-link[href^="http"]', (links) =>
    links.map((link) => getComputedStyle(link, '::after').content),
  );
  expect(after).toEqual(['""', '""']);
});

const CHARTS = {
  donut: {
    type: 'chart',
    kind: 'donut',
    title: 'Memory by stage',
    labels: ['Parse', 'Layout', 'Paint', 'Export'],
    series: [{ label: 'MB', values: [40, 30, 20, 10] }],
    highlight: 'Layout',
  },
  line: {
    type: 'chart',
    kind: 'line',
    title: 'Latency',
    labels: ['Mon', 'Tue', 'Wed'],
    series: [
      { label: 'Parse', values: [1, 2, 3] },
      { label: 'Layout', values: [2, 3, 4] },
      { label: 'Paint', values: [3, 4, 5] },
    ],
    highlight: 'Layout',
  },
};

for (const [name, chart] of Object.entries(CHARTS)) {
  test(`a highlighted ${name} keeps every legend entry apart`, async ({ page }) => {
    await open(page, `keyed-${name}`, { version: 1, meta: { title: name }, blocks: [chart] }, 1024);
    // How a mark looks: its paint and how strongly it shows.
    const looks = (selector: string, paint: 'fill' | 'stroke' | 'backgroundColor') =>
      page.$$eval(
        selector,
        (marks, property) =>
          marks.map((mark) => {
            const style = getComputedStyle(mark);
            return `${style[property as 'fill']} at ${style.opacity}`;
          }),
        paint,
      );
    const swatches = await looks('.ak-chart-legend .ak-chart-swatch', 'backgroundColor');
    expect(swatches.length).toBe(name === 'donut' ? 4 : 3);
    expect(new Set(swatches).size).toBe(swatches.length);
    const drawing = '.ak-chart-canvas svg:not(.ak-chart-compact)';
    const marks =
      name === 'donut'
        ? await looks(`${drawing} .ak-chart-slice`, 'fill')
        : await looks(`${drawing} .ak-chart-line`, 'stroke');
    expect(marks.length).toBe(swatches.length);
    expect(new Set(marks).size).toBe(marks.length);
    // The named one shows at full strength, the others step back.
    const opacity = await page.$$eval('.ak-chart-legend .ak-chart-swatch', (all) =>
      all.map((swatch) => [
        swatch.classList.contains('ak-chart-hi'),
        Number(getComputedStyle(swatch).opacity),
      ]),
    );
    for (const [named, shown] of opacity) {
      if (named) expect(shown).toBe(1);
      else expect(shown).toBeLessThan(0.7);
    }
  });
}

const LABELS = ['Closed model', 'Open model', 'Small model'];
const ONE = [{ label: 'Score', values: [65, 60, 34] }];
const TWO = [
  { label: 'One', values: [1, 2, 3] },
  { label: 'Two', values: [3, 2, 1] },
];
const MANY = Array.from({ length: 61 }, (_, at) => `Item ${at}`);
const DRAWN: readonly object[] = [
  { kind: 'bar', labels: LABELS, series: ONE },
  { kind: 'line', labels: LABELS, series: TWO },
  { kind: 'donut', labels: LABELS, series: ONE },
  { kind: 'progress', labels: LABELS, series: ONE },
  { kind: 'stacked-bar', labels: LABELS, series: TWO },
  { kind: 'funnel', labels: LABELS, series: ONE },
  { kind: 'waterfall', labels: LABELS, series: ONE },
  { kind: 'treemap', labels: LABELS, series: ONE },
  {
    kind: 'gauge',
    labels: ['Load'],
    series: [{ label: 'Load', values: [72] }],
    y: { min: 0, max: 100 },
  },
  {
    kind: 'heatmap',
    data: [
      { d: 'Monday', h: 'Morning', n: 1 },
      { d: 'Tuesday', h: 'Evening', n: 5 },
    ],
    x: { field: 'd' },
    y: { field: 'h' },
    value: { field: 'n' },
  },
  {
    kind: 'scatter',
    data: [
      { a: 1, b: 2 },
      { a: 3, b: 4 },
      { a: 5, b: 3 },
    ],
    x: { field: 'a', label: 'Latency' },
    y: { field: 'b', label: 'Cost' },
    annotations: [{ x: 3, y: 4, text: 'Peak' }],
  },
  // Too many bars for a narrow drawing: it keeps the wide one and scrolls.
  { kind: 'bar', labels: MANY, series: [{ label: 'S', values: MANY.map((_, at) => at) }] },
];

/** Every region holds every kind of chart, four to a story. */
const chartPage = (preset: string, rail: boolean) => {
  const region = (name: string) =>
    [0, 4, 8].map((from) =>
      story(
        `${name}-${from}`,
        'feature',
        DRAWN.slice(from, from + 4).map((chart) => ({ type: 'chart', title: 'T', ...chart })),
      ),
    );
  return {
    version: 1,
    meta: { title: 'Charts inside stories' },
    theme: { preset },
    blocks: [
      {
        type: 'editorial-layout',
        ...(rail ? { rail: region('rail') } : {}),
        lead: region('lead'),
        secondary: region('secondary'),
        aside: region('aside'),
      },
    ],
  };
};

/** The smallest text each story chart draws, as the reader sees it. */
const drawnText = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.ak-story-exhibits figure.ak-chart')].map(
      (figure) => {
        const canvas = figure.querySelector<HTMLElement>('.ak-chart-canvas');
        const shown = [...(canvas?.querySelectorAll(':scope > svg') ?? [])].filter(
          (svg) => getComputedStyle(svg).display !== 'none',
        );
        const sizes = shown.flatMap((svg) =>
          [...svg.querySelectorAll('text')]
            .filter((text) => getComputedStyle(text).opacity !== '0' && text.textContent !== '')
            .map(
              (text) =>
                Number.parseFloat(getComputedStyle(text).fontSize) * (text.getScreenCTM()?.a ?? 0),
            ),
        );
        return {
          at: `${figure.dataset.akKind} in ${figure.closest('.ak-story')?.getAttribute('aria-labelledby')}`,
          drawings: shown.length,
          smallest: Math.min(...sizes),
          scrolls: (canvas?.scrollWidth ?? 0) > (canvas?.clientWidth ?? 0) + 1,
          compact: figure.hasAttribute('data-ak-compact'),
        };
      },
    ),
  );

for (const rail of [false, true]) {
  test(`chart labels in a story stay readable (${rail ? 'with' : 'without'} a rail)`, async ({
    page,
  }) => {
    await open(page, `story-charts-${rail}`, chartPage('executive-report', rail), 320);
    for (const width of [320, 390, 560, 700, 768, 1024, 1100, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const found = await drawnText(page);
      expect(found).toHaveLength((rail ? 4 : 3) * DRAWN.length);
      for (const chart of found) {
        const at = `${chart.at} at ${width}px`;
        expect(chart.drawings, `${at} shows one drawing`).toBe(1);
        expect(chart.smallest, at).toBeGreaterThanOrEqual(10);
        // A narrow column redraws the chart rather than hide half of it.
        if (chart.compact) expect(chart.scrolls, `${at} needs no scroll`).toBe(false);
      }
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

// Words and figures wider than the narrowest column a story can take. The third
// word fits a phone's column, so it keeps its line there.
const WIDE = {
  type: 'stats',
  items: [
    { label: 'Telekommunikationsinfrastrukturanbieterverband', value: '12' },
    { label: 'Downloads', value: '$1,250,000,000,000', href: 'https://example.com/figures' },
    { label: 'Internationalisation', value: '$1,250,000,000,000' },
    { label: 'Served', value: '42,000', icon: 'rocket' },
  ],
};

for (const preset of [undefined, 'newspaper']) {
  test(`a long word or figure in a story column is never clipped (${preset ?? 'default'})`, async ({
    page,
  }) => {
    const spec = {
      version: 1,
      meta: { title: 'Wide evidence' },
      ...(preset === undefined ? {} : { theme: { preset } }),
      blocks: [
        {
          type: 'editorial-layout',
          rail: [story('railed', 'feature', [WIDE])],
          lead: [story('lead', 'lead', [WIDE])],
          aside: [story('side', 'feature', [WIDE]), story('brief', 'brief', [WIDE])],
        },
      ],
    };
    await open(page, `wide-${preset ?? 'default'}`, spec, 320);
    for (const width of [320, 390, 700, 1100, 1200, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const parts = await page.$$eval('.ak-story-exhibits .ak-stat :is(dt,dd)', (found) =>
        found.map((part) => {
          const range = document.createRange();
          range.selectNodeContents(part.querySelector('a') ?? part);
          const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
          const cell = part.closest('.ak-stat')?.getBoundingClientRect();
          const list = part.closest('.ak-stats')?.getBoundingClientRect();
          const title = part.closest('.ak-story')?.querySelector('.ak-story-title');
          return {
            text: part.textContent ?? '',
            figure: part.tagName === 'DD',
            story: part.closest('.ak-story')?.getAttribute('data-prominence'),
            lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
            over:
              Math.max(...rects.map((rect) => rect.right)) -
              Math.min(cell?.right ?? 0, list?.right ?? 0),
            size: Number.parseFloat(getComputedStyle(part).fontSize),
            headline: title ? Number.parseFloat(getComputedStyle(title).fontSize) : 0,
          };
        }),
      );
      expect(parts).toHaveLength(32);
      for (const part of parts) {
        const at = `${part.text} in a ${part.story} story at ${width}px`;
        expect(part.over, `${at} is clipped`).toBeLessThanOrEqual(1);
        if (part.figure) {
          expect(part.size, `${at} over the headline`).toBeLessThanOrEqual(part.headline + 0.5);
        }
        if (width <= 390 && ['Internationalisation', '42,000', '12'].includes(part.text)) {
          expect(part.lines, `${at} keeps its line`).toBe(1);
        }
      }
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(over, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

test('a source chip that wraps keeps its number inside the border', async ({ page }) => {
  const name = 'Quarterly report of the regional association of independent publishers';
  const spec = {
    version: 1,
    meta: { title: 'Wrapped sources' },
    blocks: [
      {
        type: 'editorial-layout',
        lead: [story('lead', 'lead', [])],
        aside: [{ ...story('side', 'feature', []), cites: ['a', 'b'] }],
      },
      {
        type: 'references',
        items: [
          { id: 'a', title: name, source: name, kind: 'research' },
          { id: 'b', title: 'Wire', source: 'Wire', kind: 'press' },
        ],
      },
    ],
  };
  await open(page, 'chips', spec, 320);
  for (const width of [320, 1100, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const chips = await page.$$eval('a.ak-srcchip', (found) =>
      found.map((chip) => {
        const box = chip.getBoundingClientRect();
        const radius = Math.min(
          Number.parseFloat(getComputedStyle(chip).borderTopLeftRadius),
          box.height / 2,
          box.width / 2,
        );
        const range = document.createRange();
        range.selectNodeContents(chip.querySelector('.ak-srcchip-n') ?? chip);
        const text = range.getBoundingClientRect();
        // How far each corner of the number sits outside the rounded border.
        const outside = [
          [text.left - box.left, text.top - box.top],
          [text.left - box.left, box.bottom - text.bottom],
        ].map(([x = 0, y = 0]) =>
          x < radius && y < radius ? Math.hypot(radius - x, radius - y) - radius : 0,
        );
        return { height: box.height, outside: Math.max(...outside) };
      }),
    );
    expect(chips).toHaveLength(2);
    expect(
      chips.some((chip) => chip.height > 50),
      `a chip wraps at ${width}px`,
    ).toBe(true);
    for (const chip of chips) {
      expect(chip.outside, `the border crosses a number at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});
