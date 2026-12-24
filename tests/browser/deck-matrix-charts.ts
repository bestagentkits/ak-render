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
  /** Where each value label stands, in the order of `values`. */
  spots: { x: number; y: number; width: number }[];
  /** The lines from a point to a label set further off. */
  ties: { x1: number; y1: number; x2: number; y2: number }[];
  shares: string[];
  totals: string[];
  ticks: { text: string; y: number }[];
  bars: { x: number; y: number; width: number; height: number }[];
  points: { x: number; y: number }[];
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
        spots: all('.ak-chart-value').map((node) => ({
          x: number(node, 'x'),
          y: number(node, 'y'),
          // A drawing that is not shown has no layout: estimate its width.
          width: (node as SVGTextElement).getBBox().width || (node.textContent ?? '').length * 12,
        })),
        ties: all('line.ak-chart-tie').map((node) => ({
          x1: number(node, 'x1'),
          y1: number(node, 'y1'),
          x2: number(node, 'x2'),
          y2: number(node, 'y2'),
        })),
        shares: texts('.ak-chart-share'),
        totals: texts('.ak-chart-total'),
        // A tick is bare text at the end of its line; a name is set in spans.
        ticks: all('text.ak-chart-label[text-anchor="end"]')
          .filter((node) => node.childElementCount === 0)
          .map((node) => ({ text: node.textContent ?? '', y: number(node, 'y') - 4 })),
        bars: all('rect.ak-chart-bar').map((node) => ({
          x: number(node, 'x'),
          y: number(node, 'y'),
          width: number(node, 'width'),
          height: number(node, 'height'),
        })),
        points: all('circle.ak-chart-point').map((node) => ({
          x: number(node, 'cx'),
          y: number(node, 'cy'),
        })),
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

/** The index of the smallest score, or -1 when nothing scores. */
const least = (scores: readonly number[]): number =>
  scores.reduce((best, score, i) => (score < (scores[best] ?? Infinity) ? i : best), -1);

/**
 * The mark a value label stands at, or -1. Bars across hold the label level
 * with them past their end, columns hold it centred beyond their end, and a
 * point holds it close by or at the end of a tie.
 */
function markOf(
  drawing: Drawing,
  index: number,
  across: boolean,
  column: boolean,
  values: readonly number[],
): number {
  const spot = drawing.spots[index] as Drawing['spots'][number];
  const type = drawing.compact ? 14 : 18;
  if (across) {
    const off = drawing.bars.map((bar) =>
      Math.abs(spot.y - type * 0.3 - 1 - (bar.y + bar.height / 2)),
    );
    const at = least(off);
    const bar = drawing.bars[at];
    if (!bar || (off[at] as number) > 4) return -1;
    const past = (values[at] as number) < 0 ? spot.x < bar.x : spot.x > bar.x + bar.width;
    return past ? at : -1;
  }
  if (column) {
    const at = least(drawing.bars.map((bar) => Math.abs(spot.x - bar.x - bar.width / 2)));
    const bar = drawing.bars[at];
    if (!bar || Math.abs(spot.x - bar.x - bar.width / 2) > SLACK) return -1;
    const gap = (values[at] as number) < 0 ? spot.y - bar.y - bar.height : bar.y - spot.y;
    return gap > 0 && gap <= 30 ? at : -1;
  }
  const tie = drawing.ties.find(
    (line) => Math.abs(line.x2 - spot.x) <= SLACK && Math.abs(line.y2 - spot.y) <= type * 1.5,
  );
  return least(
    drawing.points.map((point) => {
      if (tie) return Math.hypot(point.x - tie.x1, point.y - tie.y1);
      if (Math.abs(spot.x - point.x) > spot.width / 2 + 10) return Infinity;
      return Math.hypot(spot.x - point.x, spot.y - type * 0.35 - point.y);
    }),
  );
}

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

    // Bars across are drawn category by category, the other marks series by series.
    const across =
      chart === 'bar' || (chart === 'column' && drawing.compact && categories.length > 4);
    const names = across
      ? categories.flatMap((category, i) => series.map((s) => [s, category, i] as const))
      : series.flatMap((s) => categories.map((category, i) => [s, category, i] as const));
    const points = names.map(([s, category, i]) => ({
      value: s.values[i] ?? 0,
      name: `${s.name}\n${category}`,
    }));
    const held = points.map((point) => point.value);
    const taken = drawn.map((_, i) => markOf(drawing, i, across, chart === 'column', held));
    drawn.forEach((value, i) => {
      const point = points[taken[i] as number];
      if (point?.value === value) return;
      const at = point ? `the mark of ${point.name.replace('\n', ' at ')}` : 'no mark';
      say(`${where}: value label ${drawing.values[i]} stands at ${at}`);
    });
    if (new Set(taken).size !== taken.length) say(`${where}: two value labels at one mark`);
    // A chart that lists its values in words may leave more out on a phone.
    if (drawing.compact && found.list !== null) {
      const unlisted = categories.some((category, i) =>
        series.some((s) => {
          const item = found.list?.[i] ?? '';
          return !item.includes(category) || !item.includes(formatValue(s.values[i] ?? 0, marks));
        }),
      );
      if (drawn.length === 0) say(`${where}: no value labels`);
      if (unlisted) say(`${where}: the list of values is incomplete`);
    } else {
      const bare = points.filter((point, at) => !left(point.name) && !taken.includes(at));
      const extra = drawn.length - points.filter((point) => !left(point.name)).length;
      if (bare.length > 0 || extra !== 0) {
        say(`${where}: value labels ${drawing.values.join(' ')} miss or repeat a mark`);
      }
    }

    // Bars across have no axis: their lengths must keep the values' proportions.
    if (across) {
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
        : drawing.points.map((point) => point.y);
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
  damage: 'values' | 'shares' | 'ticks' | 'reversed',
): Promise<void> {
  await page.evaluate(
    ([target, kind]) => {
      const root = document.getElementById(`ak-o-${target}`) as HTMLElement;
      // Every right figure stays on the chart, each written at another's mark.
      if (kind === 'reversed') {
        for (const plot of root.querySelectorAll('svg.ak-plot')) {
          const labels = [...plot.querySelectorAll('.ak-chart-value')];
          const texts = labels.map((node) => node.textContent).reverse();
          labels.forEach((node, i) => {
            node.textContent = texts[i] as string;
          });
        }
        return;
      }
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
