/**
 * The numbers each chart gives a reader, against the deck: the data table for
 * screen readers cell by cell, every value, share and total the renderer should
 * draw, and the axis against the marks it measures. A label may be missing only
 * when the compiler reports that it left it out.
 */
import type { Page } from '@playwright/test';
import { numberMarks, toEnglishMarks } from '../../src/data/number-marks.js';
import { formatValue } from '../../src/deck/chart-format.js';

export interface ChartDeck {
  meta: { lang?: string };
}

export interface ChartSpec {
  id: string;
  chart: string;
  categories: string[];
  series: { name: string; values: number[] }[];
}

export interface Finding {
  nodeId?: string;
  message: string;
  details?: { rule?: string };
}

interface Drawing {
  compact: boolean;
  values: string[];
  shares: string[];
  totals: string[];
  ticks: { text: string; y: number }[];
  bars: { y: number; width: number; height: number }[];
  points: number[];
}

interface Read {
  rows: string[][];
  list: string[] | null;
  drawings: Drawing[];
}

/** How far, in drawing units, a mark may sit from where the axis puts it. */
const SLACK = 1.5;

function read(page: Page, id: string): Promise<Read> {
  return page.evaluate((target) => {
    const root = document.getElementById(`ak-o-${target}`);
    const seen = (element: Element) => {
      let opacity = 1;
      for (let node: Element | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none') return false;
        opacity *= Number(style.opacity);
      }
      return getComputedStyle(element).visibility === 'visible' && opacity >= 0.2;
    };
    const number = (node: Element, name: string) => Number(node.getAttribute(name));
    const rows = [...(root?.querySelectorAll('.ak-sr tr') ?? [])].map((row) =>
      [...row.children].map((cell) => cell.textContent?.trim() ?? ''),
    );
    const items = root?.querySelectorAll('.ak-plot-values li');
    const drawings = [...(root?.querySelectorAll('svg.ak-plot') ?? [])].map((plot) => {
      // The drawing for the other screen width is judged by what it holds.
      const up = getComputedStyle(plot).display !== 'none';
      const all = (selector: string) =>
        [...plot.querySelectorAll(selector)].filter((node) => !up || seen(node));
      const texts = (selector: string) => all(selector).map((node) => node.textContent ?? '');
      return {
        compact: plot.classList.contains('ak-plot--compact'),
        values: texts('.ak-chart-value'),
        shares: texts('.ak-chart-share'),
        totals: texts('.ak-chart-total'),
        // A tick is bare text at the end of its line; a name is set in spans.
        ticks: all('text.ak-chart-label[text-anchor="end"]')
          .filter((node) => node.childElementCount === 0)
          .map((node) => ({ text: node.textContent ?? '', y: number(node, 'y') - 4 })),
        bars: all('rect.ak-chart-bar').map((node) => ({
          y: number(node, 'y'),
          width: number(node, 'width'),
          height: number(node, 'height'),
        })),
        points: all('circle.ak-chart-point').map((node) => number(node, 'cy')),
      };
    });
    return {
      rows,
      list: items && items.length > 0 ? [...items].map((li) => li.textContent ?? '') : null,
      drawings,
    };
  }, id);
}

/** The labels the compiler says it left out, per drawing, as `series\ncategory`. */
export function reportedOmissions(
  findings: readonly Finding[],
  id: string,
): { slide: Set<string>; phone: Set<string> } {
  const slide = new Set<string>();
  const phone = new Set<string>();
  for (const finding of findings) {
    if (finding.nodeId !== id || finding.details?.rule !== 'deck/chart-label-omitted') continue;
    for (const sentence of finding.message.split(/\. (?=on a phone, )/u)) {
      const names = /\(([^()]*)\); /u.exec(sentence)?.[1];
      const count = Number(/(\d+) of \d+ value labels/u.exec(sentence)?.[1]);
      const found = (names ?? '').split('; ').flatMap((part) => {
        const [series = '', categories = ''] = part.split(' at ');
        return categories.split(', ').map((category) => `${series}\n${category}`);
      });
      if (names === undefined || found.length !== count) {
        throw new Error(`${id}: cannot read the omitted labels in "${sentence}"`);
      }
      const into = sentence.startsWith('on a phone, ') ? phone : slide;
      for (const name of found) into.add(name);
    }
  }
  return { slide, phone };
}

const UNITS: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 };

const sorted = (values: number[]): string => [...values].sort((a, b) => a - b).join(' ');

function chartProblems(
  spec: ChartSpec,
  found: Read,
  lang: string | undefined,
  findings: readonly Finding[],
): string[] {
  const { id, chart, categories, series } = spec;
  const marks = numberMarks(lang);
  const number = (text: string): number => {
    const plain = toEnglishMarks(text, marks)
      .replace(/[,%\s]/gu, '')
      .replace('−', '-');
    const unit = UNITS[plain.at(-1) ?? ''];
    if (plain === '') return Number.NaN;
    return unit === undefined ? Number(plain) : Number(plain.slice(0, -1)) * unit;
  };
  const problems: string[] = [];
  const say = (problem: string) => problems.push(`${id}: ${problem}`);

  if (found.rows[0]?.slice(1).join('|') !== categories.map(String).join('|')) {
    say('table categories');
  }
  const body = found.rows.slice(1).map(([name, ...cells]) => [name, ...cells.map(number)]);
  if (JSON.stringify(body) !== JSON.stringify(series.map((s) => [s.name, ...s.values]))) {
    say(`table holds ${JSON.stringify(body)}`);
  }
  if (found.drawings.length === 0) say('nothing drawn');

  const omitted = reportedOmissions(findings, id);
  const round = chart === 'pie' || chart === 'doughnut';
  for (const drawing of found.drawings) {
    const where = drawing.compact ? 'phone drawing' : 'drawing';
    const left = (name: string) =>
      omitted.slide.has(name) || (drawing.compact && omitted.phone.has(name));
    const drawn = drawing.values.map(number);
    if (round) {
      const only = series[0] as ChartSpec['series'][number];
      const values = only.values.map((v) => Math.max(v, 0));
      const sum = values.reduce((total, v) => total + v, 0);
      const shares = values
        .map((v) => Math.round((v / sum) * 1000) / 10)
        .filter((_, i) => !left(`${only.name}\n${categories[i]}`));
      if (drawing.shares.map(number).join(' ') !== shares.join(' ')) {
        say(`${where}: shares ${drawing.shares.join(' ')}, wanted ${shares.join(' ')}`);
      }
      const totals = chart === 'doughnut' && !left(`${only.name}\nthe total`) ? [sum] : [];
      if (drawing.totals.map(number).join(' ') !== totals.join(' ')) {
        say(`${where}: total ${drawing.totals.join(' ')}, wanted ${totals.join(' ')}`);
      }
      continue;
    }

    const points = series.flatMap((s) =>
      s.values.map((value, i) => ({ value, name: `${s.name}\n${categories[i]}` })),
    );
    const wanted = points.filter((point) => !left(point.name)).map((point) => point.value);
    // A chart that lists its values in words may leave more out on a phone.
    if (drawing.compact && found.list !== null) {
      const all = points.map((point) => point.value);
      const stray = drawn.some((value) => !all.includes(value));
      const unlisted = categories.some((category, i) =>
        series.some((s) => {
          const item = found.list?.[i] ?? '';
          return !item.includes(category) || !item.includes(formatValue(s.values[i] ?? 0, marks));
        }),
      );
      if (drawn.length === 0 || stray) say(`${where}: value labels ${drawing.values.join(' ')}`);
      if (unlisted) say(`${where}: the list of values is incomplete`);
    } else if (sorted(drawn) !== sorted(wanted)) {
      say(`${where}: value labels ${sorted(drawn)}, wanted ${sorted(wanted)}`);
    }

    // Bars across have no axis: their lengths must keep the values' proportions.
    if (chart === 'bar' || (chart === 'column' && drawing.compact && categories.length > 4)) {
      const values = categories.flatMap((_, i) => series.map((s) => Math.abs(s.values[i] ?? 0)));
      const scale =
        Math.max(...drawing.bars.map((bar) => bar.width)) / Math.max(...values, Number.MIN_VALUE);
      if (
        drawing.bars.length !== values.length ||
        drawing.bars.some((bar, i) => Math.abs(bar.width - (values[i] as number) * scale) > SLACK)
      ) {
        say(`${where}: bar lengths do not match the values`);
      }
      continue;
    }

    const ticks = drawing.ticks.map((tick) => ({ value: number(tick.text), y: tick.y }));
    const low = ticks[0];
    const high = ticks.at(-1);
    if (!low || !high || !(high.value > low.value)) {
      say(`${where}: no axis`);
      continue;
    }
    const at = (value: number) =>
      low.y + ((value - low.value) / (high.value - low.value)) * (high.y - low.y);
    if (ticks.some((tick) => Math.abs(tick.y - at(tick.value)) > SLACK)) {
      say(`${where}: uneven axis`);
    }
    const values = points.map((point) => point.value);
    const marked =
      chart === 'column'
        ? drawing.bars.map((bar, i) => ((values[i] as number) < 0 ? bar.y + bar.height : bar.y))
        : drawing.points;
    if (
      marked.length !== values.length ||
      marked.some((y, i) => Math.abs(y - at(values[i] as number)) > SLACK)
    ) {
      say(`${where}: the axis ${drawing.ticks.map((t) => t.text).join(' ')} misreads the marks`);
    }
  }
  return problems;
}

export async function chartData(
  page: Page,
  deck: ChartDeck,
  charts: readonly ChartSpec[],
  findings: readonly Finding[],
): Promise<string[]> {
  const problems: string[] = [];
  for (const spec of charts) {
    problems.push(...chartProblems(spec, await read(page, spec.id), deck.meta.lang, findings));
  }
  return problems;
}

/** Spoil the drawn figures on the page, and the comparison must report each way. */
export async function damageChart(
  page: Page,
  id: string,
  damage: 'values' | 'shares' | 'ticks',
): Promise<void> {
  await page.evaluate(
    ([target, kind]) => {
      const root = document.getElementById(`ak-o-${target}`) as HTMLElement;
      const selector =
        kind === 'ticks'
          ? 'text.ak-chart-label[text-anchor="end"]'
          : kind === 'values'
            ? '.ak-chart-value'
            : '.ak-chart-share';
      for (const node of root.querySelectorAll(selector)) {
        if (node.childElementCount > 0) continue;
        node.textContent = kind === 'ticks' ? String(Number(node.textContent) * 10) : '';
      }
    },
    [id, damage] as const,
  );
}
