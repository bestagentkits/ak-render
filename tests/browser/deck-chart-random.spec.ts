import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { numberMarks, withMarks } from '../../src/data/number-marks.js';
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

const MONTHS = Array.from({ length: 12 }, (_, i) => `T${i + 1}`);
/** Three series close enough that their figures compete for the same room. */
const MONTHLY = [
  [6.1, 4.8, 6.9, 7.2, 7.5, 7.9, 8.4, 8.6, 8.8, 9.3, 9.9, 10.4],
  [3.2, 2.4, 3.5, 3.7, 3.6, 3.9, 4.2, 4.4, 4.9, 5.3, 5.8, 6.1],
  [1.1, 0.9, 1.3, 1.6, 2.1, 2.8, 3.1, 2.9, 1.9, 1.5, 1.4, 1.7],
];

/** Line and area charts of many points, each value written once in its chart. */
function dense(seed: number, total: number): ChartObject[] {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  return Array.from({ length: total }, (_, at) => {
    const count = pick([8, 12, 18, 30]);
    const used = new Set<number>();
    const unused = (from: number): number => {
      let value = from;
      while (used.has(value)) value += 1;
      used.add(value);
      return value;
    };
    const series = Array.from({ length: pick([2, 3, 4]) }, (_, s) => {
      let value = 100 + s * pick([20, 60, 150]);
      return {
        name: `S${s + 1}`,
        values: Array.from({ length: count }, () => {
          value = Math.max(1, value + Math.floor(next() * 90) - 40);
          return unused(value);
        }),
      };
    });
    const categories = Array.from({ length: count }, (_, i) => `T${i + 1}`);
    return { type: 'chart', chart: at % 3 === 2 ? 'area' : 'line', categories, series };
  });
}

/**
 * Figures that read as another series' point, and ties drawn through words.
 * Marks come series by series, one circle to a category.
 */
function misread(charts: { id: string; series: string[][] }[]) {
  const found: string[] = [];
  let drawn = 0;
  let tied = 0;
  for (const chart of charts) {
    for (const svg of document.querySelectorAll<SVGSVGElement>(`#${chart.id} svg.ak-plot`)) {
      if (svg.getBoundingClientRect().width === 0) continue;
      const points = [...svg.querySelectorAll<SVGCircleElement>('circle.ak-chart-point')].map(
        (circle, at) => {
          const n = (chart.series[0] as string[]).length;
          const s = Math.floor(at / n);
          return {
            s,
            x: circle.cx.baseVal.value,
            y: circle.cy.baseVal.value,
            text: chart.series[s]?.[at % n],
          };
        },
      );
      if (points.length === 0) continue;
      const far = (box: DOMRect, p: { x: number; y: number }): number =>
        Math.hypot(box.x + box.width / 2 - p.x, box.y + box.height / 2 - p.y);
      for (const text of svg.querySelectorAll<SVGTextElement>('text.ak-chart-value')) {
        drawn += 1;
        const box = text.getBBox();
        const own = points
          .filter((p) => p.text === text.textContent)
          .sort((a, b) => far(box, a) - far(box, b))[0];
        if (own === undefined) {
          found.push(`${chart.id} "${text.textContent}" has no point`);
          continue;
        }
        const rival = points.find((p) => p.s !== own.s && far(box, p) < far(box, own) - 1);
        if (rival) found.push(`${chart.id} "${own.text}" is nearer "${rival.text}"`);
      }
      for (const tie of svg.querySelectorAll<SVGLineElement>('line.ak-chart-tie')) {
        tied += 1;
        const [x1, y1, x2, y2] = [tie.x1, tie.y1, tie.x2, tie.y2].map((v) => v.baseVal.value) as [
          number,
          number,
          number,
          number,
        ];
        for (const text of svg.querySelectorAll<SVGTextElement>('text')) {
          if (text === tie.nextElementSibling || text.textContent === '') continue;
          const box = text.getBBox();
          const [top, bottom] = [box.y + box.height * 0.14, box.y + box.height * 0.86];
          const crosses = Array.from({ length: 401 }, (_, i) => i / 400).some((t) => {
            const x = x1 + (x2 - x1) * t;
            const y = y1 + (y2 - y1) * t;
            return x > box.x + 1 && x < box.x + box.width - 1 && y > top + 1 && y < bottom - 1;
          });
          if (crosses) {
            found.push(
              `${chart.id} tie of "${tie.nextElementSibling?.textContent}" crosses "${text.textContent}"`,
            );
          }
        }
      }
    }
  }
  return { found, drawn, tied };
}

test.describe('figures of line charts', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 1280, height: 800 } });

  const monthly: ChartObject = {
    type: 'chart',
    chart: 'line',
    categories: MONTHS,
    series: MONTHLY.map((values, s) => ({ name: `Chuỗi ${s + 1}`, values })),
  };
  const cases: [string, string, ChartObject[]][] = [
    ['monthly editorial', 'editorial', [monthly]],
    ['monthly blueprint', 'blueprint', [monthly]],
    ['dense, editorial', 'editorial', dense(11, 36)],
    ['dense, blueprint', 'blueprint', dense(4321, 36)],
  ];
  for (const [name, theme, made] of cases) {
    test(`stay by their own points and clear of ties (${name})`, async ({ page }) => {
      test.setTimeout(120_000);
      const frames = made.length === 1 ? FRAMES : [undefined];
      const slides = frames.flatMap((only) =>
        made.map((chart, i) => ({ chart, frame: only ?? (FRAMES[i % 3] as (typeof FRAMES)[0]) })),
      );
      const html = compileDeck(
        {
          kind: 'deck',
          version: 1,
          theme,
          meta: { title: 'Figures', lang: 'vi' },
          slides: slides.map(({ chart, frame }, i) => ({
            id: `r${i}`,
            layout: 'blank',
            objects: [{ id: `o${i}`, ...chart, frame }],
          })),
        },
        { allowOverflow: true },
      ).html;
      const file = test.info().outputPath('figures.html');
      writeFileSync(file, html);
      await page.goto(pathToFileURL(file).href);
      const written = slides.map(({ chart }, i) => ({
        id: `s-r${i}`,
        series: chart.series.map((s) =>
          s.values.map((v) => withMarks(String(v), numberMarks('vi'))),
        ),
      }));
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 });
        const { found, drawn } = await page.evaluate(misread, written);
        expect(found).toEqual([]);
        expect(drawn).toBeGreaterThan(0);
      }
    });
  }
});
