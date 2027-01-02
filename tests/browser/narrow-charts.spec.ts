import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { compile } from '../../src/render/render.js';

/**
 * A chart in a narrow column of a layout is drawn for that column: its labels
 * stay large enough to read, none is cut and none is laid over another.
 */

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
const faults = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    for (const chart of document.querySelectorAll<HTMLElement>('.ak-chart')) {
      const canvas = chart.querySelector<HTMLElement>('.ak-chart-canvas');
      if (canvas === null) continue;
      const width = Math.round(canvas.getBoundingClientRect().width);
      // A wider canvas holds the full-page drawing, as a chart outside a column does.
      if (width >= 560) continue;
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
  });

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
