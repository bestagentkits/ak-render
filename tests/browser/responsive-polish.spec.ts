import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { presetNames } from '../../src/theme/presets.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('responsive-polish');

const FIGURES = ['238k', '99.9%', '0.63%', '$1.2M', '4 months', '$12,480,000', 'WWWW', '7'];

const spec = (preset: string): string => `version: 1
meta:
  title: Responsive polish
theme:
  preset: ${preset}
blocks:
  - type: kpi
    items:
${FIGURES.map((figure) => `      - { label: Figure, value: '${figure}', delta: '+1', trend: up }`).join('\n')}
  - type: kpi
    id: four
    items:
      - { label: Requests, value: 238k }
      - { label: Error rate, value: '0.63%' }
      - { label: p95 latency, value: 182 ms }
      - { label: Uptime, value: '99.9%' }
  - type: chart
    kind: line
    title: Trend
    x: { label: Week }
    y: { label: Requests, format: compact, min: 0 }
    labels: [W1, W2, W3, W4]
    series:
      - { label: Requests, values: [182000, 196000, 211000, 238000] }
  - type: chart
    kind: bar
    title: Cases
    labels: [Cold, Warm, Large]
    series:
      - { label: Before, values: [412, 96, 1800] }
      - { label: After, values: [288, 81, 1200] }
  - type: data-table
    title: Services
    columns:
      - { key: service, label: Service }
      - { key: owner, label: Owner }
    data:
      - { service: api, owner: Platform }
      - { service: auth, owner: Identity }
`;

async function open(page: Page, preset: string, width: number): Promise<void> {
  const { html } = compile(spec(preset));
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`file://${workspace.write(preset, html)}`);
  await page.evaluate(() => document.fonts.ready);
}

/** Figures without a space that take more than one line or leave their card. */
const brokenFigures = (page: Page) =>
  page.locator('.ak-kpi-value').evaluateAll((values) =>
    values.flatMap((value) => {
      const range = document.createRange();
      range.selectNodeContents(value);
      const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
      const card = value.parentElement as HTMLElement;
      const style = getComputedStyle(card);
      const room =
        card.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const width = range.getBoundingClientRect().width;
      const text = value.textContent ?? '';
      const broken = (!text.includes(' ') && lines.size > 1) || width > room + 1;
      return broken ? [`${text}: ${lines.size} lines, ${width.toFixed(0)}/${room.toFixed(0)}`] : [];
    }),
  );

/** Pairs of visible chart texts whose boxes intersect. */
const overlappingText = (page: Page) =>
  page.locator('.ak-chart[data-ak-fit] svg').evaluateAll((charts) =>
    charts.flatMap((chart) => {
      const texts = [...chart.querySelectorAll('text')]
        .filter((text) => getComputedStyle(text).opacity !== '0')
        .map((text) => ({ name: text.textContent, box: text.getBoundingClientRect() }));
      return texts.flatMap((a, index) =>
        texts
          .slice(index + 1)
          .filter(
            (b) =>
              a.box.left < b.box.right - 0.5 &&
              b.box.left < a.box.right - 0.5 &&
              a.box.top < b.box.bottom - 0.5 &&
              b.box.top < a.box.bottom - 0.5,
          )
          .map((b) => `${a.name} × ${b.name}`),
      );
    }),
  );

for (const preset of presetNames()) {
  test.describe(preset, () => {
    for (const width of [375, 320]) {
      test(`keeps every KPI figure on one line at ${width}px`, async ({ page }) => {
        await open(page, preset, width);
        expect(await brokenFigures(page)).toEqual([]);
      });
    }

    test('draws phone charts and tables without extra boxes or collisions', async ({ page }) => {
      await open(page, preset, 375);
      expect(await overlappingText(page)).toEqual([]);
      const canvases = await page
        .locator('.ak-chart[data-ak-fit] .ak-chart-canvas')
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const style = getComputedStyle(node);
            return `${style.backgroundColor} ${style.backgroundImage}`;
          }),
        );
      expect(canvases).toEqual(['rgba(0, 0, 0, 0) none', 'rgba(0, 0, 0, 0) none']);
      const wrap = await page.locator('.ak-data-table .ak-table-wrap').evaluate((node) => {
        const style = getComputedStyle(node);
        return [
          style.borderTopWidth,
          style.borderLeftWidth,
          style.boxShadow,
          style.backgroundColor,
          style.backgroundImage,
        ];
      });
      expect(wrap).toEqual(['0px', '0px', 'none', 'rgba(0, 0, 0, 0)', 'none']);
    });

    test('prints whole charts and no orphaned KPI card', async ({ page }) => {
      await open(page, preset, 794);
      await page.emulateMedia({ media: 'print' });
      const clipped = await page
        .locator('.ak-chart-canvas')
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => node.scrollWidth > node.clientWidth)
            .map((node) => node.scrollWidth),
        );
      expect(clipped).toEqual([]);
      const rows = await page
        .locator('[data-ak-id="four"] .ak-kpi-card')
        .evaluateAll((cards) => new Set(cards.map((card) => (card as HTMLElement).offsetTop)).size);
      expect(rows).toBe(1);
    });
  });
}
