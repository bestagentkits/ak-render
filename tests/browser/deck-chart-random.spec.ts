import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { slideChart } from '../../src/deck/html/charts.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import type { ChartObject } from '../../src/deck/types.js';

const WORDS = 'Đồng bằng sông Cửu Long Miền núi phía Bắc Duyên hải Trung bộ Jan 2017 Q4'.split(' ');
const KINDS = ['column', 'bar', 'line', 'area', 'pie', 'doughnut'] as const;
const SCALES = [1e-9, 0.001, 1, 100, 1e6, 3e15];
const FRAMES = [
  { x: 80, y: 150, w: 1120, h: 500 },
  { x: 40, y: 150, w: 560, h: 320 },
  { x: 40, y: 150, w: 420, h: 260 },
];

/** A small seeded generator, so a failure can be run again. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

function charts(seed: number, total: number): (ChartObject & { frame: (typeof FRAMES)[0] })[] {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  return Array.from({ length: total }, (_, at) => {
    const kind = KINDS[at % KINDS.length] as (typeof KINDS)[number];
    const round = kind === 'pie' || kind === 'doughnut';
    const count = pick([1, 2, 3, 5, 8, 12, 18, 30, 50]);
    const long = next() < 0.4;
    const scale = pick(SCALES);
    const signed = !round && next() < 0.5;
    const categories = Array.from({ length: count }, (_, i) =>
      long ? Array.from({ length: 2 + (i % 5) }, () => pick(WORDS)).join(' ') : `T${i + 1}`,
    );
    const series = Array.from({ length: round ? 1 : pick([1, 1, 2, 4]) }, (_, s) => ({
      name: `Chuỗi ${s + 1}`,
      values: categories.map(
        () => (signed && next() < 0.5 ? -1 : 1) * scale * (1 + Math.floor(next() * 900)),
      ),
    }));
    return { type: 'chart', chart: kind, categories, series, frame: pick(FRAMES) };
  });
}

/** Text over text, values over bars, and anything written outside its drawing. */
function faults() {
  type Box = { left: number; right: number; top: number; bottom: number };
  const figures = (el: Element): Box => {
    const { left, right, top, bottom, height } = el.getBoundingClientRect();
    return { left, right, top: top + height * 0.14, bottom: bottom - height * 0.14 };
  };
  const meet = (a: Box, b: Box) =>
    a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
  const found: string[] = [];
  const drawn: Record<string, number> = {};
  for (const svg of document.querySelectorAll<SVGSVGElement>('svg.ak-plot')) {
    const outer = svg.getBoundingClientRect();
    if (outer.width === 0) continue;
    const id = svg.closest('.ak-slide')?.id ?? '';
    const texts = [...svg.querySelectorAll('text')].filter((t) => t.textContent !== '');
    const bars = [...svg.querySelectorAll('rect.ak-chart-bar')];
    drawn[id] = svg.querySelectorAll('.ak-chart-value, .ak-chart-share').length;
    texts.forEach((text, i) => {
      const box = figures(text);
      const say = (what: string) => found.push(`${id} "${text.textContent}" ${what}`);
      if (box.left < outer.left - 1 || box.right > outer.right + 1) say('leaves the sides');
      if (box.top < outer.top - 1 || box.bottom > outer.bottom + 1) say('leaves top or bottom');
      for (const other of texts.slice(i + 1)) {
        if (meet(box, figures(other))) say(`over "${other.textContent}"`);
      }
      if (text.classList.contains('ak-chart-value')) {
        if (bars.some((bar) => meet(box, bar.getBoundingClientRect()))) say('over a bar');
      }
    });
  }
  return { found, drawn };
}

test.describe('random deck charts', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 1280, height: 800 } });

  for (const seed of [7, 1234]) {
    test(`overlap nothing and account for every value (seed ${seed})`, async ({ page }) => {
      test.setTimeout(120_000);
      const made = charts(seed, 36);
      const html = compileDeck(
        {
          kind: 'deck',
          version: 1,
          meta: { title: 'Random', lang: 'vi' },
          slides: made.map((object, i) => ({
            id: `r${i}`,
            layout: 'blank',
            objects: [{ id: `o${i}`, ...object }],
          })),
        },
        { allowOverflow: true },
      ).html;
      const file = test.info().outputPath('random.html');
      writeFileSync(file, html);
      await page.goto(pathToFileURL(file).href);
      const { found, drawn } = await page.evaluate(faults);
      expect(found).toEqual([]);
      await page.setViewportSize({ width: 390, height: 800 });
      expect((await page.evaluate(faults)).found).toEqual([]);
      made.forEach((chart, i) => {
        const { issues } = slideChart(chart, 'x', chart.frame);
        const reported = issues.omitted.filter((o) => o.category !== 'the total').length;
        expect((drawn[`s-r${i}`] ?? 0) + reported, `slide r${i}`).toBe(issues.labels);
      });
    });
  }
});
