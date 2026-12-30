import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('narrow-fit');

const PATH = 'apps/web/src/components/dashboard/settings/BillingInvoiceHistoryTable.tsx';
const MONEY = '1.250.000.000 ₫';
/** A serif italic, the largest heading face, a condensed poster and a mono. */
const PRESETS = ['editorial', 'crimson-press', 'newspaper', 'terminal-mono'];

async function open(page: Page, name: string, spec: object, width: number): Promise<void> {
  const target = workspace.write(name, compile(JSON.stringify(spec)).html);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
}

const spec = (preset: string, blocks: object[], extra: object = {}) => ({
  version: 1,
  meta: { title: 'Narrow fit', locale: 'vi' },
  theme: { preset },
  blocks,
  ...extra,
});

for (const preset of PRESETS) {
  test(`${preset}: a long code title keeps the chip and Copy inside the card`, async ({ page }) => {
    const code = { type: 'code', language: 'tsx', title: PATH, text: 'export const x = 1;\n' };
    for (const [width, media] of [
      [375, 'screen'],
      [1024, 'screen'],
      [703, 'print'],
    ] as const) {
      await page.emulateMedia({ media });
      await open(page, `code-${preset}`, spec(preset, [code]), width);
      const past = await page.evaluate(() => {
        const card = document.querySelector('.ak-code')?.getBoundingClientRect();
        return [...document.querySelectorAll('.ak-code-head > *')]
          .filter((part) => part.getBoundingClientRect().right > (card?.right ?? 0))
          .map((part) => part.className);
      });
      expect(past, `${width} ${media}`).toEqual([]);
    }
  });

  test(`${preset}: a long KPI figure stays whole and inside its card`, async ({ page }) => {
    const items = [
      { label: 'Doanh thu', value: MONEY, delta: '+31%' },
      { label: 'Chi phí', value: MONEY },
      { label: 'Lợi nhuận', value: '-1,250,000,000 VND' },
      { label: 'Vùng', value: 'Doanh thu đạt 1.250.000.000 ₫ sau thuế' },
    ];
    for (const [width, media] of [
      [320, 'screen'],
      [375, 'screen'],
      [1440, 'screen'],
      [703, 'print'],
    ] as const) {
      await page.emulateMedia({ media, reducedMotion: 'reduce' });
      await open(page, `kpi-${preset}`, spec(preset, [{ type: 'kpi', items }]), width);
      const faults = await page.$$eval('.ak-kpi-value', (values) =>
        values.flatMap((value) => {
          const card = value.closest('.ak-kpi-card')?.getBoundingClientRect() as DOMRect;
          const found: string[] = [];
          const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
          let top = Number.NEGATIVE_INFINITY;
          let previous = '';
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            const text = node.textContent ?? '';
            for (let index = 0; index < text.length; index += 1) {
              const range = document.createRange();
              range.setStart(node, index);
              range.setEnd(node, index + 1);
              const box = range.getClientRects()[0];
              const glyph = text.charAt(index);
              if (box === undefined || box.width === 0) continue;
              if (box.left < card.left || box.right > card.right) found.push(`outside ${glyph}`);
              const wrapped = previous !== '' && box.top > top + box.height / 2;
              if (wrapped && /[\d.,-]/u.test(previous) && /[\d.,]/u.test(glyph)) {
                found.push(`split ${previous}|${glyph}`);
              }
              top = box.top;
              previous = glyph;
            }
          }
          return found;
        }),
      );
      expect(faults, `${width} ${media}`).toEqual([]);
    }
  });
}

const DAYS = ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ nhật'];

test('value ticks and the last weekday label stay inside a narrow drawing', async ({ page }) => {
  const bar = (values: number[]) => ({
    type: 'chart',
    kind: 'bar',
    title: 'Tokens',
    labels: ['Legacy', 'AK Render'],
    series: [{ label: 'Context', values }],
  });
  const heatmap = {
    type: 'chart',
    kind: 'heatmap',
    title: 'Lượt',
    dataRef: 'h',
    x: { field: 'd' },
    y: { field: 's' },
    value: { field: 'v' },
  };
  const datasets = {
    h: DAYS.flatMap((d, i) => ['Sáng', 'Tối'].map((s, j) => ({ d, s, v: (i + 1) * (j + 2) }))),
  };
  const charts = spec('editorial', [bar([22000, 6500]), bar([999999999999, 1]), heatmap], {
    datasets,
  });
  for (const width of [320, 375, 1440]) {
    await open(page, 'charts', charts, width);
    const past = await page.$$eval('figure.ak-chart', (figures) =>
      figures.flatMap((figure) => {
        const edge = figure.getBoundingClientRect();
        return [...figure.querySelectorAll('svg text')]
          .filter((text) => {
            const box = text.getBoundingClientRect();
            const drawing = (text as SVGTextElement).ownerSVGElement?.getBoundingClientRect();
            if (box.width === 0 || drawing === undefined) return false;
            // A dense chart scrolls sideways, so only its own drawing bounds it.
            const scrolls = drawing.width > edge.width;
            const right = scrolls ? drawing.right : Math.min(drawing.right, edge.right);
            return box.left < Math.max(drawing.left, edge.left) - 1 || box.right > right + 1;
          })
          .map((text) => text.textContent);
      }),
    );
    expect(past, `${width}`).toEqual([]);
  }
});

test('a skin that tilts KPI cards keeps them inside the page in print', async ({ page }) => {
  const items = [
    { label: 'Revenue', value: '$1,248,000' },
    { label: 'Uptime', value: '98.6%' },
    { label: 'Accounts', value: '12,480' },
    { label: 'Rating', value: '4.8/5' },
  ];
  await page.emulateMedia({ media: 'print' });
  // The printed widths of A4 and Letter, portrait.
  for (const width of [642, 703, 718, 794]) {
    await open(page, 'kpi-print', spec('paper-ink', [{ type: 'kpi', items }]), width);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `at ${width}px`).toBe(0);
  }
});
