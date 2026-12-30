/** What a slide shows: whole titles, readable labels, named parts and legible ink. */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { drawnFit } from '../helpers/deck-drawn.js';
import { THEMES } from '../helpers/deck-sweep.js';

const deck = (objects: unknown[], extra: Record<string, unknown> = {}, meta = {}) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Look' },
  ...meta,
  slides: [{ id: 'a', layout: 'blank', ...extra, objects }],
});

const block = (value: unknown, frame = { x: 40, y: 40, w: 1120, h: 456 }) => ({
  id: 'b',
  type: 'block',
  frame,
  block: value,
});

async function open(page: Page, input: unknown): Promise<void> {
  const file = test.info().outputPath('look.html');
  writeFileSync(file, compileDeck(input, { allowOverflow: true }).html);
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
}

const TITLE =
  'Monthly recurring revenue by region, after refunds and currency conversion, compared with the plan agreed by the leadership team';

test.use({ viewport: { width: 1280, height: 720 } });

test('a long chart title is written out whole in every theme', async ({ page }) => {
  for (const theme of THEMES) {
    const chart = {
      id: 'c',
      type: 'chart',
      chart: 'column',
      title: TITLE,
      frame: { x: 40, y: 40, w: 544, h: 456 },
      categories: ['North', 'South'],
      series: [{ name: 'Revenue', values: [12, 18] }],
    };
    await open(page, deck([chart], {}, { theme }));
    const spans = await page
      .locator('.ak-plot-title span')
      .evaluateAll((all) =>
        all.map((s) => ({ text: s.textContent, over: s.scrollWidth - s.clientWidth })),
      );
    expect(spans.map((s) => s.text).join(' '), theme).toBe(TITLE);
    expect(Math.max(...spans.map((s) => s.over)), theme).toBeLessThanOrEqual(0);
  }
});

test('a narrow pie keeps every category name on the slide', () => {
  const names = ['Web', 'App', 'Store'];
  const html = compileDeck(
    deck([
      {
        id: 'p',
        type: 'chart',
        chart: 'pie',
        frame: { x: 40, y: 380, w: 380, h: 300 },
        categories: names,
        series: [{ name: 'Share', values: [55, 30, 15] }],
      },
    ]),
  ).html;
  const wide = /<svg class="ak-plot ak-plot--wide"[\s\S]*?<\/svg>/u.exec(html)?.[0] ?? '';
  for (const name of names) expect(wide).toContain(`>${name}</`);
});

test('every line series keeps its highest, lowest and last value', () => {
  const series = [
    {
      name: 'Operating margin %',
      values: [-4.2, -1.1, 0.8, 2.5, 3.9, 5.2, 6.8, 7.4, 9.1, 10.6, 11.8, 12.7],
    },
    { name: 'Plan %', values: [-3, -2, -1, 0, 2, 3, 5, 6, 7, 8, 9, 10] },
  ];
  const result = compileDeck(
    deck([
      {
        id: 'l',
        type: 'chart',
        chart: 'line',
        frame: { x: 40, y: 40, w: 1120, h: 456 },
        categories: series[0]?.values.map((_, i) => `M${i + 1}`),
        series,
      },
    ]),
  );
  const wide = /<svg class="ak-plot ak-plot--wide"[\s\S]*?<\/svg>/u.exec(result.html)?.[0] ?? '';
  const written = [...wide.matchAll(/class="ak-chart-value"[^>]*>([^<]*)</gu)].map((m) =>
    (m[1] ?? '').replace('\u2212', '-'),
  );
  for (const value of ['12.7', '-4.2', '10', '-3']) expect(written).toContain(value);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a bar chart with no room for labels lists its values', async ({ page }) => {
    const categories = [
      'Customer onboarding time',
      'Support first response',
      'Release lead time',
      'Incident recovery time',
      'Invoice settlement',
    ];
    await open(
      page,
      deck([
        {
          id: 'h',
          type: 'chart',
          chart: 'bar',
          frame: { x: 40, y: 40, w: 1120, h: 456 },
          categories,
          series: [
            { name: 'This year in every region', values: [1250000, 98000, 4300, 870, 65] },
            { name: 'Last year in every region', values: [1450000, 120000, 5100, 990, 80] },
          ],
        },
      ]),
    );
    const list = page.locator('.ak-plot-values');
    await expect(list).toBeVisible();
    for (const value of ['1,250,000', '65', '80']) await expect(list).toContainText(value);
  });
});

test('words on a filled shape read against it on every background', async ({ page }) => {
  for (const theme of THEMES) {
    for (const background of ['background', 'accent', 'muted', 'text']) {
      const shapes = ['surface', 'accent', 'muted', 'text'].map((fill, i) => ({
        id: `s${i}`,
        type: 'shape',
        shape: 'rect',
        fill,
        text: 'Stage',
        frame: { x: 40 + i * 300, y: 200, w: 280, h: 120 },
      }));
      await open(page, deck(shapes, { background }, { theme }));
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        const ratios = await page.evaluate(() =>
          [...document.querySelectorAll('.ak-obj-shape')].map((shape) => {
            const paint = document.createElement('canvas').getContext('2d', {
              willReadFrequently: true,
            }) as CanvasRenderingContext2D;
            const light = (color: string): number => {
              paint.fillStyle = color;
              paint.fillRect(0, 0, 1, 1);
              const [r = 0, g = 0, b = 0] = [...paint.getImageData(0, 0, 1, 1).data].map((v) => {
                const c = v / 255;
                return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const under = light(
              getComputedStyle(shape.querySelector('.ak-shape') as Element).color,
            );
            const ink = light(
              getComputedStyle(shape.querySelector('.ak-shape-text p') as Element).color,
            );
            return (Math.max(under, ink) + 0.05) / (Math.min(under, ink) + 0.05);
          }),
        );
        expect(Math.min(...ratios), `${theme} ${background} ${scheme}`).toBeGreaterThanOrEqual(
          4.45,
        );
      }
    }
  }
});

const SERVICE = {
  type: 'diagram-panel',
  spec: {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: { title: 'Request path' },
    components: ['Web', 'Gateway', 'Orders', 'Billing', 'Ledger'].map((label, i) => ({
      id: `c${i}`,
      label,
    })),
    connections: [
      { from: 'c0', to: 'c1' },
      { from: 'c1', to: 'c2' },
      { from: 'c2', to: 'c3' },
      { from: 'c1', to: 'c4' },
    ],
  },
};

test('a diagram without a drawing names its connections and counts them', async ({ context }) => {
  const input = deck([block(SERVICE)]);
  const result = compileDeck(input, { allowOverflow: true });
  expect(result.html).not.toContain('no diagram adapter');
  expect(result.html).not.toContain('<code>c1</code>');
  expect(result.html).toContain(
    '<span class="ak-flow-to"><span class="ak-flow-name">Ledger</span></span></li>',
  );
  const rules = result.diagnostics.map((d) => d.details?.rule);
  const drawn = await drawnFit(context, result.html);
  if (rules.length === 0) expect(drawn.problem).toBeUndefined();
  else expect(rules).toContain(drawn.height > 456 ? 'deck/block-overflow' : 'deck/block-tight');
});

test('code on a slide has no inline tint and its badge keeps the label size', async ({ page }) => {
  await open(page, deck([block({ type: 'code', language: 'ts', text: 'const a = 1;' })]));
  await expect(page.locator('.ak-widget pre code')).toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  await open(
    page,
    deck([
      block({
        type: 'api-endpoint',
        method: 'GET',
        path: '/orders',
        params: [{ name: 'id', in: 'path', type: 'string', required: true }],
      }),
    ]),
  );
  const size = await page
    .locator('.ak-api-required')
    .evaluate((e) => Number.parseFloat(getComputedStyle(e).fontSize));
  expect(size).toBeGreaterThanOrEqual(13.5);
});

test('an author line break in a list item or a cell is drawn as one', async ({ page }) => {
  await open(
    page,
    deck([
      {
        id: 't',
        type: 'text',
        frame: { x: 40, y: 40, w: 600, h: 200 },
        items: ['First line\nSecond line'],
      },
      {
        id: 'g',
        type: 'table',
        frame: { x: 40, y: 300, w: 600, h: 200 },
        columns: ['One'],
        rows: [['Above\nBelow']],
      },
    ]),
  );
  for (const selector of ['.ak-obj-text li', '.ak-obj-table td']) {
    const rows = await page.locator(selector).evaluate((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(rows, selector).toBe(2);
  }
});

const TEAM = 'Customers finish sign-up without contacting support.';
const SPARSE: [string, Record<string, unknown>, number][] = [
  [
    'four plans',
    {
      type: 'pricing',
      plans: ['Free', 'Team', 'Business', 'Scale'].map((name) => ({
        name,
        price: 12,
        currency: 'USD',
        period: 'month',
        features: ['Offline files', 'Version history', 'Email support'],
      })),
    },
    1120,
  ],
  [
    'two plans in half a slide',
    {
      type: 'pricing',
      plans: ['Free', 'Team'].map((name) => ({
        name,
        price: 12,
        currency: 'USD',
        period: 'month',
        features: ['Offline files', 'Version history', 'Email support'],
      })),
    },
    544,
  ],
  [
    'a comparison in half a slide',
    {
      type: 'comparison',
      left: { label: 'Before', items: ['Manual steps', 'Slow review', 'Late fixes', 'Lost notes'] },
      right: { label: 'After', items: ['One command', 'Same day', 'Early checks', 'Kept notes'] },
    },
    544,
  ],
  [
    'six Japanese sentences',
    {
      type: 'rich-text',
      text: Array(6).fill('私たちは毎週新しい版を公開しています。').join('\n\n'),
    },
    1120,
  ],
];

test('ordinary sparse blocks compile without an error', async ({ context }) => {
  for (const [name, value, w] of SPARSE) {
    const result = compileDeck(deck([block(value, { x: 40, y: 40, w, h: 456 })]));
    const drawn = await drawnFit(context, result.html);
    expect(drawn.problem, name).toBeUndefined();
    expect(drawn.height, name).toBeLessThanOrEqual(456);
  }
});

test('half-width cards and stats never break a word or a figure', async ({ context }) => {
  test.setTimeout(240_000);
  const cards = (n: number) => ({
    type: 'card-grid',
    items: ['Plan', 'Build', 'Test', 'Ship', 'Watch', 'Learn']
      .slice(0, n)
      .map((title) => ({ title, text: TEAM })),
  });
  const stats = (n: number) => ({
    type: 'stats',
    items: [
      { label: 'Users', value: '12k' },
      { label: 'Regions', value: '3' },
      { label: 'Latency', value: '40 ms' },
      { label: 'Uptime', value: '99.9%' },
      { label: 'Tickets', value: '-52%' },
      { label: 'NPS', value: '61' },
    ].slice(0, n),
  });
  const counts = [1, 2, 3, 4, 5, 6];
  const cases: { type: string }[] = [...counts.map(cards), ...counts.slice(2).map(stats)];
  for (const theme of THEMES) {
    for (const [i, value] of cases.entries()) {
      for (const w of value.type === 'stats' ? [544, 1120] : [544]) {
        const result = compileDeck(
          deck([block(value, { x: 40, y: 40, w, h: 456 })], {}, { theme }),
          { allowOverflow: true },
        );
        const rules = result.diagnostics.map((d) => d.details?.rule);
        if (rules.includes('deck/block-overflow')) continue;
        const drawn = await drawnFit(context, result.html);
        if (rules.length === 0) expect(drawn.problem, `${theme} ${i} ${w}`).toBeUndefined();
        else expect(drawn.problem ?? '', `${theme} ${i} ${w}`).not.toContain('is broken');
      }
    }
  }
});

test('a block too wide for its place is told so', () => {
  const columns = Array.from({ length: 8 }, (_, i) => `Column ${i}`);
  const result = compileDeck(
    deck([
      block(
        { type: 'table', columns, rows: [columns.map(() => 'ok')] },
        {
          x: 40,
          y: 40,
          w: 300,
          h: 456,
        },
      ),
    ]),
    { allowOverflow: true },
  );
  const message = result.diagnostics.map((d) => d.message).join(' ');
  expect(message).toContain('too wide for 300 units of width');
  expect(message).not.toContain('it needs more of');
});
