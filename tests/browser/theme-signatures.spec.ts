/**
 * What each preset's signature must keep true in a real browser: legible table
 * heads however they are sorted, titles that fit a phone, one frame for charts
 * and breakdowns, and section voice on every titled block.
 */

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { themePresetNames } from '../../src/theme/load-theme.js';

const SPEC = `version: 1
meta:
  title: Signature fixture
datasets:
  services:
    - { service: api, p95: 182 }
    - { service: auth, p95: 96 }
blocks:
  - type: hero
    eyebrow: Decision memo
    title: Recommendation on the infrastructure
    description: One page that exercises every part a preset signs.
  - type: kpi
    items:
      - { label: Requests, value: 238k, delta: '+12.8%', trend: up, good: up }
      - { label: Uptime, value: '99.9%', delta: flat, trend: flat }
  - type: section
    title: Recommendation
    blocks:
      - type: comparison
        left: { label: Keep, items: [One] }
        right: { label: Move, items: [Two] }
  - type: callout
    tone: info
    title: Note
    text: A note that must read clearly on its own ground.
  - type: grid
    blocks:
      - type: chart
        kind: line
        title: Trend
        labels: [a, b, c]
        series: [{ label: Count, values: [1, 2, 3] }]
      - type: metric-breakdown
        title: Traffic
        parts: [{ label: Web, value: 3 }, { label: Mobile, value: 1 }]
  - type: data-table
    title: Services
    columns:
      - { key: service, label: Service }
      - { key: p95, label: p95, type: number }
    dataRef: services
`;

async function open(page: Page, theme: string, name = theme): Promise<void> {
  const file = test.info().outputPath(`${name}.html`);
  writeFileSync(file, compile(SPEC, { theme }).html);
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
}

/**
 * The contrast of the sort button and its arrow against what is behind them.
 * In print a background only counts when the box keeps its colours.
 */
function headContrast(printed: boolean): number {
  const canvas = document.createElement('canvas').getContext('2d', {
    willReadFrequently: true,
  }) as CanvasRenderingContext2D;
  const rgba = (color: string): number[] => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top: number[], under: number[]): number[] =>
    [0, 1, 2].map((i) => (top[i] ?? 0) * (top[3] ?? 0) + (under[i] ?? 0) * (1 - (top[3] ?? 0)));
  const behind = (element: Element): number[] => {
    const layers: number[][] = [];
    for (let e: Element | null = element; e; e = e.parentElement) {
      const style = getComputedStyle(e);
      if (printed && style.getPropertyValue('print-color-adjust') !== 'exact') continue;
      layers.push(rgba(style.backgroundColor));
    }
    const canvasColour = printed
      ? [255, 255, 255]
      : over(rgba(getComputedStyle(document.body).backgroundColor), [255, 255, 255]);
    return layers.reverse().reduce((under, layer) => over(layer, under), canvasColour);
  };
  const luminance = (color: number[]): number => {
    const [r = 0, g = 0, b = 0] = color.map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratios = [...document.querySelectorAll('.ak-data-table thead th')].flatMap((th) =>
    [...th.querySelectorAll('.ak-dt-sort, .ak-dt-sort-icon')]
      .filter((part) => getComputedStyle(part).display !== 'none')
      .map((part) => {
        const ground = behind(part);
        const ink = over(rgba(getComputedStyle(part).color), ground);
        const [high = 0, low = 0] = [luminance(ink), luminance(ground)].sort((a, b) => b - a);
        return (high + 0.05) / (low + 0.05);
      }),
  );
  if (ratios.length === 0) throw new Error('no table head found');
  return Math.min(...ratios);
}

for (const theme of themePresetNames()) {
  test.describe(theme, () => {
    test('keeps a sorted, hovered and focused table head legible', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await open(page, theme);
        const sort = page.locator('.ak-data-table .ak-dt-sort').first();
        await sort.click();
        await expect(page.locator('.ak-data-table th[aria-sort]')).toHaveCount(1);
        await sort.hover();
        expect(
          await page.evaluate(headContrast, false),
          `${scheme} hovered`,
        ).toBeGreaterThanOrEqual(4.5);
        await page.mouse.move(0, 0);
        await sort.focus();
        expect(
          await page.evaluate(headContrast, false),
          `${scheme} focused`,
        ).toBeGreaterThanOrEqual(4.5);
        await page.emulateMedia({ media: 'print' });
        expect(await page.evaluate(headContrast, true), `${scheme} print`).toBeGreaterThanOrEqual(
          4.5,
        );
        await page.emulateMedia({ media: 'screen' });
      }
    });

    test('fits a 14-letter title word on a phone', async ({ page }) => {
      for (const width of [375, 320]) {
        await page.setViewportSize({ width, height: 800 });
        await open(page, theme);
        const measured = await page.evaluate(() => {
          const word = document.querySelector('.ak-hero h1 .ak-word > span') as HTMLElement;
          return {
            over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            lines: word.getClientRects().length,
            height: word.offsetHeight / Number.parseFloat(getComputedStyle(word).fontSize),
          };
        });
        expect(measured.over, `${width}px`).toBe(0);
        expect(measured.height, `${width}px word on one line`).toBeLessThan(1.8);
      }
    });

    test('frames a breakdown like a chart', async ({ page }) => {
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await open(page, theme);
        const [chart, breakdown] = await page.evaluate(() =>
          ['.ak-chart', '.ak-breakdown'].map((selector) => {
            const style = getComputedStyle(document.querySelector(selector) as Element);
            return [
              style.borderTop,
              style.borderLeft,
              style.borderRadius,
              style.boxShadow,
              style.backgroundColor,
              style.backgroundImage,
            ];
          }),
        );
        expect(breakdown, scheme).toEqual(chart);
      }
    });
  });
}

test('numbers every titled top-level block', async ({ page }) => {
  for (const theme of ['blueprint', 'executive-report']) {
    await open(page, theme);
    const marks = await page.evaluate(() =>
      [...document.querySelectorAll('.ak-main > .ak-block > .ak-section-head')].map(
        (head) => getComputedStyle(head, '::before').content,
      ),
    );
    expect(marks.length, theme).toBeGreaterThanOrEqual(2);
    for (const mark of marks) expect(mark, theme).toContain('counter(');
  }
});

test('keeps the console title clear of its accent bar', async ({ page }) => {
  for (const [width, media] of [
    [1440, 'screen'],
    [768, 'screen'],
    [375, 'screen'],
    [794, 'print'],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ media });
    await open(page, 'data-console');
    const gap = await page.evaluate(() => {
      const hero = document.querySelector('.ak-hero') as HTMLElement;
      const title = hero.querySelector('h1') as HTMLElement;
      return (
        title.getBoundingClientRect().left - hero.getBoundingClientRect().left - hero.clientLeft
      );
    });
    expect(gap, `${width} ${media}`).toBeGreaterThanOrEqual(16);
  }
});

test('centres the newspaper masthead', async ({ page }) => {
  for (const [width, media] of [
    [1440, 'screen'],
    [768, 'screen'],
    [375, 'screen'],
    [794, 'print'],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ media, reducedMotion: 'reduce' });
    await open(page, 'newspaper');
    const offsets = await page.evaluate(() => {
      const hero = (document.querySelector('.ak-hero') as Element).getBoundingClientRect();
      return ['h1', 'p:not(.ak-eyebrow)'].map((selector) => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector(`.ak-hero ${selector}`) as Element);
        const text = range.getBoundingClientRect();
        return Math.abs(text.left + text.width / 2 - (hero.left + hero.width / 2));
      });
    });
    for (const offset of offsets) expect(offset, `${width} ${media}`).toBeLessThanOrEqual(2);
  }
});

test('lays notes, deltas and highlighted cards out as their skin intends', async ({ page }) => {
  await open(page, 'research-notebook');
  await expect(page.locator('.ak-callout')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  await open(page, 'editorial');
  const offset = await page.evaluate(() => {
    const centre = (element: Element): number => {
      const box = element.getBoundingClientRect();
      return box.left + box.width / 2;
    };
    const card = document.querySelector('.ak-kpi-card') as Element;
    return Math.abs(centre(card.querySelector('.ak-kpi-delta') as Element) - centre(card));
  });
  expect(offset).toBeLessThanOrEqual(2);

  for (const theme of ['blueprint', 'terminal-mono']) {
    await open(page, theme);
    const image = await page
      .locator('.ak-compare .ak-surface')
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundImage);
    // Two strokes in each of the four corners.
    expect(image.match(/linear-gradient/gu)?.length ?? 0, theme).toBeGreaterThanOrEqual(8);
  }
});

const hero = (title: string): string => `version: 1
meta:
  title: Phone title
blocks:
  - { type: hero, eyebrow: Memo, title: '${title}', description: Text. }
`;

for (const theme of themePresetNames()) {
  test(`${theme} keeps a large phone title when its longest word fits`, async ({ page }) => {
    const size = async (spec: string, width: number) => {
      const file = test.info().outputPath('hero.html');
      writeFileSync(file, compile(spec, { theme }).html);
      await page.setViewportSize({ width, height: 800 });
      await page.goto(pathToFileURL(file).href);
      return page.evaluate(() =>
        parseFloat(getComputedStyle(document.querySelector('h1') as Element).fontSize),
      );
    };
    const short = hero('Ship the new plan');
    const atPhone = await size(short, 375);
    expect(atPhone).toBeGreaterThanOrEqual(theme === 'swiss-clean' ? 40 : 34);
    for (const spec of [short, hero('Recommendation on infrastructure')]) {
      const before = await size(spec, 420);
      expect(Math.abs((await size(spec, 421)) - before), '420 to 421').toBeLessThanOrEqual(2);
    }
  });
}

test('sizes every figure of a KPI grid alike', async ({ page }) => {
  const spec = `version: 1
meta:
  title: Figures
blocks:
  - type: kpi
    items:
      - { label: Requests, value: 238k }
      - { label: Error rate, value: '0.63%' }
      - { label: p95 latency, value: 182 ms }
`;
  for (const theme of themePresetNames()) {
    const file = test.info().outputPath(`${theme}.html`);
    writeFileSync(file, compile(spec, { theme }).html);
    await page.goto(pathToFileURL(file).href);
    for (const [width, media] of [
      [320, 'screen'],
      [375, 'screen'],
      [768, 'screen'],
      [1440, 'screen'],
      [794, 'print'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ media });
      const figures = await page.locator('.ak-kpi-value').evaluateAll((values) =>
        values.map((value) => ({
          size: parseFloat(getComputedStyle(value).fontSize),
          over: value.scrollWidth - value.clientWidth,
          lines:
            value.getBoundingClientRect().height / parseFloat(getComputedStyle(value).fontSize),
        })),
      );
      const sizes = figures.map((figure) => figure.size);
      expect(Math.max(...sizes) - Math.min(...sizes), `${theme} ${width}`).toBeLessThanOrEqual(1);
      for (const figure of figures) {
        expect(figure.over, `${theme} ${width} fits`).toBeLessThanOrEqual(1);
        expect(figure.lines, `${theme} ${width} one line`).toBeLessThan(1.6);
      }
    }
  }
});

test('keeps a highlighted comparison card off its border and breakdown words whole', async ({
  page,
}) => {
  await open(page, 'newspaper');
  const side = await page
    .locator('.ak-compare .ak-surface')
    .first()
    .evaluate((card) => {
      const style = getComputedStyle(card);
      return Math.min(parseFloat(style.paddingLeft), parseFloat(style.paddingRight));
    });
  expect(side).toBeGreaterThanOrEqual(12);

  await page.setViewportSize({ width: 794, height: 1100 });
  const spec = `version: 1
meta:
  title: Breakdown
blocks:
  - type: grid
    columns: 3
    blocks:
      - { type: metric-breakdown, title: Traffic, total: { label: Total, value: 238000 }, format: compact, parts: [{ label: Web, value: 128400 }, { label: Mobile, value: 73500 }, { label: Partner API, value: 36100 }] }
      - { type: callout, tone: info, title: Note, text: Beside. }
      - { type: callout, tone: info, title: Note, text: Beside. }
`;
  for (const theme of themePresetNames()) {
    const file = test.info().outputPath(`${theme}.html`);
    writeFileSync(file, compile(spec, { theme }).html);
    await page.goto(pathToFileURL(file).href);
    await page.emulateMedia({ media: 'print' });
    const broken = await page.locator('.ak-breakdown-label').evaluateAll((labels) =>
      labels.flatMap((label) => {
        const node = label.firstChild as Text;
        return [...node.data.matchAll(/\S+/g)].flatMap((word) => {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          return range.getClientRects().length > 1 ? [word[0]] : [];
        });
      }),
    );
    expect(broken, theme).toEqual([]);
    const edges = await page
      .locator('.ak-breakdown-share')
      .evaluateAll((shares) => shares.map((share) => share.getBoundingClientRect().right));
    expect(Math.max(...edges) - Math.min(...edges), `${theme} share edges`).toBeLessThanOrEqual(2);
    await page.emulateMedia({ media: 'screen' });
  }
});
