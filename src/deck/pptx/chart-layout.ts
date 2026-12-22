/**
 * Where a chart draws and which of its value labels fit. The plot area and the
 * value axis are written into the file, so the position of every mark is known
 * here and each label is decided with the deck's own text metrics. A label that
 * has no room is left out; the values stay in the native chart data.
 */

import { formatNumber, niceBounds, type TickBounds } from '../../render/chart-scales.js';
import { type Box, labelSpace, pointSpots } from '../label-collisions.js';
import { createMeasurer, type FontChoice } from '../text-metrics.js';
import type { ChartObject } from '../types.js';

/** 12 pt chart type, in stage units. */
const TEXT = 16;
/** Other applications and substituted fonts run a little wider. */
const SPARE = 1.1;

export interface PointLabel {
  /** Number format that prints the same text as the web deck. */
  format: string;
  position?: 'outEnd' | 'inEnd' | 'ctr' | 't' | 'b' | 'r' | 'l';
}

export interface ChartPlan {
  /** The inner plot area in stage units, from the chart frame's corner. */
  plot: { x: number; y: number; w: number; h: number };
  /** Value axis; absent for pie and doughnut. */
  bounds?: TickBounds;
  /** Category names as written: a slice without a label carries its share here. */
  categories: string[];
  /** Per series and category; `undefined` is a label left out. */
  labels: (PointLabel | undefined)[][];
  omitted: number;
  candidates: number;
}

const meets = (a: Box, b: Box): boolean => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;

/** The text the web deck prints, as a format that survives editing the data. */
function numberFormat(value: number): string {
  const shown = formatNumber(value);
  if (shown === '0' && value !== 0) return '"0"';
  const decimals = shown.split('.')[1]?.length ?? 0;
  return decimals === 0 ? '#,##0' : `#,##0.${'0'.repeat(decimals)}`;
}

export function planChart(
  chart: ChartObject,
  frame: { w: number; h: number },
  font: FontChoice,
): ChartPlan {
  const bold = createMeasurer(font, 700);
  const plain = createMeasurer(font, 400);
  const widest = (texts: readonly string[]) =>
    Math.max(0, ...texts.map((text) => plain.width(text, TEXT)));
  const room = (text: string) => bold.width(text, TEXT) * SPARE;
  const round = chart.chart === 'pie' || chart.chart === 'doughnut';
  const n = chart.categories.length;
  const k = chart.series.length;
  const title = chart.title === undefined ? 0 : 40;
  const labels: (PointLabel | undefined)[][] = chart.series.map(() => Array(n).fill(undefined));
  const categories = [...chart.categories];

  if (round) {
    const legend = Math.min(widest(chart.categories) + 48, frame.w * 0.4);
    const side = Math.max(8, Math.min(frame.h - title - 16, frame.w - legend - 24));
    const plot = {
      x: Math.max(8, (frame.w - legend - side) / 2),
      y: title + (frame.h - title - side) / 2,
      w: side,
      h: side,
    };
    const values = (chart.series[0]?.values ?? []).map((v) => Math.max(v, 0));
    const total = values.reduce((sum, v) => sum + v, 0);
    let omitted = 0;
    let turned = 0;
    const radius = side / 2;
    const inner = chart.chart === 'doughnut' ? radius * 0.64 : 0;
    values.forEach((value, i) => {
      if (total === 0) return;
      const from = turned;
      turned += value / total;
      const share = formatNumber(Math.round((value / total) * 1000) / 10);
      const text = `${share}%`;
      const width = room(text);
      const middle = (from + value / total / 2) * Math.PI * 2;
      // Applications centre a slice label at different depths; all must fit.
      const depths = inner > 0 ? [(radius + inner) / 2] : [radius * 0.5, radius * 0.68];
      const inside =
        value > 0 &&
        depths.every((depth) => {
          const x = depth * Math.sin(middle);
          const y = -depth * Math.cos(middle);
          return [-1, 1].every((dx) =>
            [-1, 1].every((dy) => {
              const cx = x + (dx * width) / 2;
              const cy = y + dy * 9;
              const reach = Math.hypot(cx, cy);
              if (reach > radius - 2 || reach < inner + 1) return false;
              const at = (Math.atan2(cx, -cy) / (Math.PI * 2) + 1) % 1;
              return value === total || (at >= from && at <= turned);
            }),
          );
        });
      if (inside) {
        const format = share.includes('.') ? '0.0%' : '0%';
        (labels[0] as (PointLabel | undefined)[])[i] = {
          format,
          ...(inner > 0 ? {} : { position: 'ctr' as const }),
        };
      } else {
        omitted += 1;
        categories[i] = `${chart.categories[i]} (${text})`;
      }
    });
    return { plot, categories, labels, omitted, candidates: total === 0 ? 0 : n };
  }

  const bounds = niceBounds(chart.series.map((s) => ({ label: s.name, values: s.values })));
  const share = (v: number) => (v - bounds.min) / (bounds.max - bounds.min || 1);
  const steps = Math.round((bounds.max - bounds.min) / bounds.step);
  const ticks = Array.from({ length: steps + 1 }, (_, i) =>
    formatNumber(bounds.min + i * bounds.step),
  );
  const values = chart.series.flatMap((s) => s.values);
  const horizontal = chart.chart === 'bar';
  const legendRows =
    k > 1
      ? Math.ceil(
          chart.series.reduce((sum, s) => sum + plain.width(s.name, TEXT) + 40, 0) / frame.w,
        )
      : 0;
  const head = title + (legendRows === 0 ? 0 : legendRows * 24 + 16);
  const names = widest(chart.categories);
  let plot: ChartPlan['plot'];
  if (horizontal) {
    const left = Math.min(names + 16, frame.w * 0.34);
    const right = Math.max(...values.map((v) => room(formatNumber(v)))) + 12;
    const top = head + 8;
    plot = { x: left, y: top, w: frame.w - left - right, h: frame.h - top - 32 };
  } else {
    const left = widest(ticks) + 16;
    const w = frame.w - left - 16;
    const lines = Math.min(3, Math.max(1, Math.ceil(names / (w / Math.max(n, 1)))));
    const top = head + 24;
    plot = { x: left, y: top, w, h: frame.h - top - lines * 19 - 12 };
  }
  plot.w = Math.max(20, plot.w);
  plot.h = Math.max(20, plot.h);
  const plan = { plot, bounds, categories, labels };
  const candidates = n * k;
  // An area label sits inside the fill, level with a gridline it does not mean.
  if (chart.chart === 'area') return { ...plan, omitted: candidates, candidates };

  const x = (value: number) => plot.x + share(value) * plot.w;
  const y = (value: number) => plot.y + (1 - share(value)) * plot.h;
  const band = (horizontal ? plot.h : plot.w) / Math.max(n, 1);
  const thick = band / (k + 0.7);
  const offset = (series: number, point: number) => point * band + thick * (0.35 + series);
  const points = chart.series.map((series) =>
    series.values.map((value, i) => ({ x: plot.x + (i + 0.5) * band, y: y(value) })),
  );
  const marks: Box[] = chart.series.flatMap((series, s) =>
    series.values.map((value, i): Box => {
      if (chart.chart === 'line') {
        const { x: cx, y: cy } = points[s]?.[i] ?? { x: 0, y: 0 };
        return { l: cx - 5, r: cx + 5, t: cy - 5, b: cy + 5 };
      }
      const zero = horizontal ? x(0) : y(0);
      const end = horizontal ? x(value) : y(value);
      const from = (horizontal ? plot.y : plot.x) + offset(s, i);
      const [low, high] = [Math.min(zero, end), Math.max(zero, end)];
      return horizontal
        ? { l: low, r: high, t: from, b: from + thick }
        : { l: from, r: from + thick, t: low, b: high };
    }),
  );
  // Labels stay right of the axis numbers or names and below title and legend.
  const space = labelSpace({ l: plot.x - 4, r: frame.w, t: head, b: frame.h });
  for (const mark of marks) space.block(mark);
  if (chart.chart === 'line') for (const line of points) space.blockLine(line);
  let written = 0;

  const decide = (s: number, i: number): void => {
    const value = chart.series[s]?.values[i] as number;
    const width = room(formatNumber(value));
    const format = numberFormat(value);
    const mark = marks[s * n + i] as Box;
    const place = (box: Box, position: NonNullable<PointLabel['position']>): boolean => {
      if (!space.claim(box)) return false;
      (labels[s] as (PointLabel | undefined)[])[i] = { format, position };
      written += 1;
      return true;
    };
    const centre = (mark.l + mark.r) / 2;
    const around = (top: number): Box => ({
      l: centre - width / 2,
      r: centre + width / 2,
      t: top,
      b: top + 17,
    });
    const below = value < 0;
    if (chart.chart === 'line') {
      const point = points[s]?.[i] ?? { x: 0, y: 0 };
      const others = points.flat().filter((p) => p !== point);
      pointSpots(point, width, 17, others).some((spot) => place(spot.box, spot.side));
      return;
    }
    // A label inside its own bar covers that bar and nothing else.
    const inside = (box: Box): void => {
      const covered = marks.some((other) => other !== mark && meets(box, other));
      if (covered) return;
      (labels[s] as (PointLabel | undefined)[])[i] = { format, position: 'inEnd' };
      written += 1;
    };
    if (horizontal) {
      const middle = (mark.t + mark.b) / 2;
      const across = (l: number): Box => ({ l, r: l + width, t: middle - 8, b: middle + 8 });
      const outside = across(below ? mark.l - 4 - width : mark.r + 4);
      // Past the low end of the axis are the category names.
      if (outside.l >= plot.x && place(outside, 'outEnd')) return;
      if (below && mark.r - mark.l >= width + 8 && thick >= 16) inside(across(mark.l + 4));
      return;
    }
    const outside = around(below ? mark.b + 2 : mark.t - 19);
    if (outside.b <= (below ? plot.y + plot.h : frame.h) && place(outside, 'outEnd')) return;
    if (below && thick >= width && mark.b - mark.t >= 22) inside(around(mark.b - 19));
  };
  // The order the web deck draws in, which decides who keeps a contested place.
  if (horizontal) {
    for (let i = 0; i < n; i += 1) for (let s = 0; s < k; s += 1) decide(s, i);
  } else {
    for (let s = 0; s < k; s += 1) for (let i = 0; i < n; i += 1) decide(s, i);
  }
  return { ...plan, omitted: candidates - written, candidates };
}
