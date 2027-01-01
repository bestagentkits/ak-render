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
