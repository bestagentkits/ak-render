/**
 * Slide charts, drawn at the size they are shown so their type is in stage
 * units. Column, line and area reuse the page renderers; bar and part-to-whole
 * charts need slide-specific layouts. Each chart is drawn twice, wide for the
 * stage and compact for the reflowed phone view, and always carries its data as
 * a table for assistive technology.
 */

import { formatNumber, niceBounds, round, seriesClass } from '../../render/chart-scales.js';
import { gridAndTicks, pointTitle } from '../../render/chart-svg-parts.js';
import { barChart, type CartesianOptions, lineChart } from '../../render/charts.js';
import { escapeAttribute, escapeText } from '../../render/escape.js';
import {
  type Box,
  diagonalSpots,
  labelSpace,
  type Point,
  pointSpots,
} from '../label-collisions.js';
import type { ChartObject } from '../types.js';
import { textWidth } from './fit.js';

interface Size {
  width: number;
  height: number;
}

/** Stage px of every chart label; the compact drawing uses `COMPACT_TEXT`. */
const TEXT = 18;
const KEY_TEXT = 20;
const COMPACT_TEXT = 14;

/** What did not fit: names shortened on screen, or too many to draw at all. */
export interface ChartIssues {
  truncated: boolean;
  dense: boolean;
}

const widthAt = (text: string, size: number): number => (textWidth(text) * size) / 15;

/** `text` in at most `most` lines of `width` px; a cut name ends in an ellipsis. */
export function fitLabel(
  text: string,
  width: number,
  size: number,
  most: number,
): { lines: string[]; cut: boolean } {
  const rows: string[] = [];
  let line = '';
  let cut = false;
  const push = (): void => {
    if (line !== '') rows.push(line);
    line = '';
  };
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    const joined = line === '' ? word : `${line} ${word}`;
    if (widthAt(joined, size) <= width) {
      line = joined;
      continue;
    }
    push();
    line = word;
    while (widthAt(line, size) > width && line.length > 1) {
      // A word wider than the column is broken, never drawn past it.
      let at = line.length - 1;
      while (at > 1 && widthAt(line.slice(0, at), size) > width) at -= 1;
      rows.push(line.slice(0, at));
      line = line.slice(at);
      cut = true;
    }
  }
  push();
  if (rows.length <= most) return { lines: rows, cut };
  const kept = rows.slice(0, most);
  let last = kept[most - 1] ?? '';
  while (last.length > 0 && widthAt(`${last}\u2026`, size) > width) last = last.slice(0, -1);
  kept[most - 1] = `${last.trimEnd()}\u2026`;
  return { lines: kept, cut: true };
}

/** A label of one or more lines; `y` is the first baseline. */
function label(
  rows: readonly string[],
  x: number,
  y: number,
  size: number,
  anchor: 'start' | 'middle' | 'end',
  variant = 'ak-chart-label',
): string {
  const spans = rows
    .map(
      (row, i) =>
        `<tspan x="${round(x)}" y="${round(y + i * size * 1.15)}">${escapeText(row)}</tspan>`,
    )
    .join('');
  return `<text class="${variant}" text-anchor="${anchor}">${spans}</text>`;
}

/** The vertical room of a line of bold type around its baseline, in ems. */
const ASCENT = 0.95;
const DESCENT = 0.25;
/** Real faces run a little wider than the estimate. */
const SPARE = 1.1;

const valueWidth = (text: string, size: number): number => widthAt(text, size) * SPARE;
const textBox = (l: number, width: number, baseline: number, size: number): Box => ({
  l,
  r: l + width,
  t: baseline - size * ASCENT,
  b: baseline + size * DESCENT,
});
const valueText = (box: Box, text: string, size: number): string =>
  `<text class="ak-chart-value" x="${round((box.l + box.r) / 2)}" y="${round(box.b - size * DESCENT)}" text-anchor="middle">${escapeText(text)}</text>`;

const attribute = (tag: string, name: string): number =>
  Number(new RegExp(` ${name}="([\\d.-]+)"`, 'u').exec(tag)?.[1]);

/**
 * The page renderer's column, line and area marks with the slide's own value
 * labels: each is placed clear of the bars, lines and axis numbers it drew.
 */
function placeValues(body: string, chart: ChartObject, size: number, area: Box): string {
  const marks = body.replace(/<text class="ak-chart-value[^>]*>[^<]*<\/text>/gu, '');
  const space = labelSpace(area);
  for (const [, x, y, text] of marks.matchAll(
    /<text class="ak-chart-label" x="([\d.-]+)" y="([\d.-]+)"[^>]*>([^<]*)<\/text>/gu,
  )) {
    const width = widthAt(text as string, size);
    space.block(textBox(Number(x) - width, width, Number(y), size));
  }
  const bars = [...marks.matchAll(/<rect class="ak-chart-bar [^>]*>/gu)].map(([tag]) => {
    const l = attribute(tag, 'x');
    const t = attribute(tag, 'y');
    return { l, t, r: l + attribute(tag, 'width'), b: t + attribute(tag, 'height') };
  });
  for (const bar of bars) space.block(bar);
  const points = [...marks.matchAll(/<circle class="ak-chart-point [^>]*>/gu)].map(([tag]) => ({
    x: attribute(tag, 'cx'),
    y: attribute(tag, 'cy'),
  }));
  const n = chart.categories.length;
  for (const p of points) space.block({ l: p.x - 6, r: p.x + 6, t: p.y - 6, b: p.y + 6 });
  for (let at = 0; at < points.length; at += n) space.blockLine(points.slice(at, at + n));

  const height = size * (ASCENT + DESCENT);
  const labels = chart.series.flatMap((series, s) =>
    series.values.map((value, i) => {
      const text = formatNumber(value);
      const width = valueWidth(text, size);
      const at = s * n + i;
      let boxes: Box[];
      if (chart.chart === 'column') {
        const bar = bars[at] as Box;
        const l = (bar.l + bar.r - width) / 2;
        boxes = [
          value < 0
            ? { l, r: l + width, t: bar.b + 2, b: bar.b + 2 + height }
            : textBox(l, width, bar.t - 7, size),
        ];
      } else {
        const others = points.filter((_, j) => j !== at);
        const point = points[at] as Point;
        boxes = [
          ...pointSpots(point, width, height, others).map((spot) => spot.box),
          ...diagonalSpots(point, width, height, others),
        ];
      }
      const box = boxes.find((candidate) => space.claim(candidate));
      return box === undefined ? '' : valueText(box, text, size);
    }),
  );
  return `${marks}${labels.join('')}`;
}

const svg = (size: Size, variant: string, label: string, body: string): string =>
  `<svg class="ak-plot ak-plot--${variant}" viewBox="0 0 ${size.width} ${size.height}" role="img" aria-label="${escapeAttribute(label)}">${body}</svg>`;

function input(chart: ChartObject, id: string) {
  return {
    kind: chart.chart,
    id,
    labels: chart.categories,
    series: chart.series.map((s) => ({ label: s.name, values: s.values })),
  };
}

function cartesian(
  chart: ChartObject,
  id: string,
  size: Size,
  compact: boolean,
  issues: ChartIssues,
): string {
  const type = compact ? COMPACT_TEXT : TEXT;
  const data = input(chart, id);
  const bounds = niceBounds(data.series);
  const ticks = Array.from(
    { length: Math.round((bounds.max - bounds.min) / bounds.step) + 1 },
    (_, i) => widthAt(formatNumber(bounds.min + i * bounds.step), type),
  );
  const left = Math.max(compact ? 44 : 72, Math.ceil(Math.max(...ticks)) + 14);
  const band = (size.width - left - 12) / Math.max(chart.categories.length, 1);
  // Names share the axis: each gets its band, or every n-th when bands are thin.
  const widest = Math.max(...chart.categories.map((c) => widthAt(c, type)));
  const every = Math.max(1, Math.ceil((Math.min(widest, compact ? 48 : 56) + 8) / band));
  if (every > 1 && !compact) issues.dense = true;
  const names = chart.categories.map((name, i) =>
    i % every === 0 ? fitLabel(name, band * every - 2, type, 3) : { lines: [], cut: false },
  );
  if (!compact && names.some((n) => n.cut)) issues.truncated = true;
  const deep = Math.max(1, ...names.map((n) => n.lines.length));
  // Below zero, the values under the lowest marks need their own room.
  const under = bounds.min < 0 ? Math.ceil(type * (ASCENT + DESCENT)) + 4 : 0;
  const frame = { ...size, top: 30, right: 12, bottom: 14 + deep * type * 1.15 + under, left };
  const options: CartesianOptions = {
    frame,
    bounds,
    grid: gridAndTicks(bounds, frame),
    format: formatNumber,
    title: (_, series, index) => pointTitle(chart.categories[index] ?? '', series, index),
  };
  // The page renderer thins names to eight; the slide draws its own.
  const unnamed = { ...data, labels: data.labels.map(() => '') };
  const body =
    chart.chart === 'column'
      ? barChart(unnamed, options)
      : lineChart(unnamed, chart.chart === 'area', options);
  const centre = (i: number): number =>
    chart.chart === 'column'
      ? left + band * (i + 0.5)
      : left + ((size.width - left - 12) * i) / Math.max(chart.categories.length - 1, 1);
  const axis = names
    .map((name, i) => {
      if (name.lines.length === 0) return '';
      const half = Math.max(...name.lines.map((row) => widthAt(row, type))) / 2;
      const x = Math.min(Math.max(centre(i), half), size.width - half);
      return label(name.lines, x, size.height - frame.bottom + under + type + 6, type, 'middle');
    })
    .join('');
  const plot = { l: 0, r: size.width, t: 0, b: size.height - frame.bottom + under };
  return `${placeValues(body.replace(/<text class="ak-chart-label"[^>]*><\/text>/gu, ''), chart, type, plot)}${axis}`;
}

function horizontal(chart: ChartObject, size: Size, compact: boolean, issues: ChartIssues): string {
  const type = compact ? COMPACT_TEXT : TEXT;
  const bounds = niceBounds(input(chart, '').series);
  const widest = Math.max(...chart.categories.map((c) => widthAt(c, type)));
  const left = Math.min(Math.ceil(widest) + 16, Math.round(size.width * (compact ? 0.4 : 0.34)));
  const values = chart.series.flatMap((s) => s.values);
  const widthOf = (v: number) => valueWidth(formatNumber(v), type);
  const right = Math.ceil(Math.max(...values.map(widthOf))) + 12;
  // Negative values are written past their bar's own end, clear of the names.
  const negatives = values.filter((v) => v < 0).map(widthOf);
  const under = negatives.length === 0 ? 0 : Math.ceil(Math.max(...negatives)) + 10;
  const origin = left + under;
  const rows = chart.categories.length;
  const row = size.height / rows;
  const count = chart.series.length;
  const thick = Math.max(2, Math.min(40, (row * 0.72) / count));
  if (!compact && (thick < 6 || row < type)) issues.dense = true;
  const span = bounds.max - bounds.min || 1;
  const x = (value: number): number =>
    round(origin + ((value - bounds.min) / span) * Math.max(1, size.width - origin - right));
  const zero = x(Math.min(Math.max(0, bounds.min), bounds.max));
  const space = labelSpace({ l: left, r: size.width, t: -type, b: size.height + type });
  const bar = (i: number, s: number): Box & { value: number } => {
    const end = x(chart.series[s]?.values[i] ?? 0);
    const t = round(i * row + (row - thick * count) / 2 + s * thick);
    const b = t + round(Math.max(1, thick - 2));
    return {
      l: Math.min(zero, end),
      r: Math.max(zero, end),
      t,
      b,
      value: chart.series[s]?.values[i] ?? 0,
    };
  };
  chart.categories.forEach((_, i) => {
    for (let s = 0; s < count; s += 1) space.block(bar(i, s));
  });
  const body = chart.categories
    .map((category, i) => {
      const bars = chart.series
        .map((_, s) => {
          const mark = bar(i, s);
          const text = formatNumber(mark.value);
          const width = valueWidth(text, type);
          const middle = mark.t + thick / 2;
          const l = mark.value < 0 ? mark.l - 8 - width : mark.r + 8;
          const box = textBox(l, width, middle + type * 0.3, type);
          const written = space.claim(box) ? valueText(box, text, type) : '';
          return `<rect class="ak-chart-bar ak-chart-bar--flat ${seriesClass(s)}" x="${mark.l}" y="${mark.t}" width="${round(mark.r - mark.l)}" height="${round(mark.b - mark.t)}" rx="3"/>${written}`;
        })
        .join('');
      const name = fitLabel(category, left - 16, type, row >= type * 2.4 ? 2 : 1);
      if (name.cut && !compact) issues.truncated = true;
      const first = i * row + row / 2 + type * 0.34 - ((name.lines.length - 1) * type * 1.15) / 2;
      return `${label(name.lines, left - 12, first, type, 'end')}${bars}`;
    })
    .join('');
  return body;
}

function radial(chart: ChartObject, size: Size, compact: boolean, issues: ChartIssues): string {
  const series = chart.series[0];
  if (series === undefined) return '';
  const type = compact ? COMPACT_TEXT : KEY_TEXT;
  const values = chart.categories.map((_, i) => Math.max(series.values[i] ?? 0, 0));
  const sum = values.reduce((a, b) => a + b, 0);
  const total = sum || 1;
  const radius = compact ? 96 : Math.min(size.height / 2 - 4, size.width * 0.22);
  const inner = chart.chart === 'doughnut' ? radius * 0.64 : 0;
  const cx = compact ? size.width / 2 : Math.max(radius, size.width * 0.26);
  const cy = compact ? radius + 4 : size.height / 2;
  const point = (angle: number, r: number): string =>
    `${round(cx + r * Math.cos(angle))},${round(cy + r * Math.sin(angle))}`;
  let angle = -Math.PI / 2;
  const slices = values.map((value, i) => {
    const sweep = Math.min((value / total) * Math.PI * 2, Math.PI * 2 - 0.0001);
    const start = angle;
    angle += sweep;
    const large = sweep > Math.PI ? 1 : 0;
    const arc = `M${point(start, radius)} A${round(radius)},${round(radius)} 0 ${large} 1 ${point(angle, radius)}`;
    const back =
      inner > 0
        ? `L${point(angle, inner)} A${round(inner)},${round(inner)} 0 ${large} 0 ${point(start, inner)}`
        : `L${round(cx)},${round(cy)}`;
    return `<path class="ak-chart-slice ${seriesClass(i)}" d="${arc} ${back} Z"/>`;
  });
  const legendX = compact ? 16 : Math.round(cx + radius + 40);
  const right = size.width - 8;
  const room = right - legendX - 28 - widthAt('100.0%', type) - 16;
  const rowH = compact ? 34 : Math.min(56, size.height / values.length);
  if (!compact && rowH < type * 1.2) issues.dense = true;
  const legendTop = compact ? radius * 2 + 30 : (size.height - rowH * values.length) / 2;
  const legend = values.map((value, i) => {
    const y = round(legendTop + i * rowH + rowH / 2);
    const name = fitLabel(chart.categories[i] ?? '', room, type, rowH >= type * 2.4 ? 2 : 1);
    if (name.cut && !compact) issues.truncated = true;
    const first = y + type * 0.3 - ((name.lines.length - 1) * type * 1.15) / 2;
    return `<rect class="ak-chart-swatch ${seriesClass(i)}" x="${round(legendX)}" y="${y - 8}" width="16" height="16" rx="4"/>${label(name.lines, legendX + 28, first, type, 'start', 'ak-chart-key')}<text class="ak-chart-share" x="${right}" y="${round(y + type * 0.3)}" text-anchor="end">${round(Math.round((value / total) * 1000) / 10)}%</text>`;
  });
  const hole = inner * 1.7;
  const centre =
    inner > 0
      ? `<text class="ak-chart-total" x="${round(cx)}" y="${round(cy + 8)}" text-anchor="middle">${escapeText(formatNumber(sum))}</text>${label(fitLabel(series.name, hole, compact ? COMPACT_TEXT : TEXT, 1).lines, cx, cy + 34, TEXT, 'middle')}`
      : '';
  return `${slices.join('')}${centre}${legend.join('')}`;
}

function table(chart: ChartObject): string {
  const head = chart.categories.map((c) => `<th scope="col">${escapeText(c)}</th>`).join('');
  const rows = chart.series
    .map(
      (s) =>
        `<tr><th scope="row">${escapeText(s.name)}</th>${s.values.map((v) => `<td>${escapeText(formatNumber(v))}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<div class="ak-sr"><table><caption>${escapeText(chart.title ?? 'Chart data')}</caption><thead><tr><th scope="col">Series</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The inner markup of a chart object of the given stage size. */
export function slideChart(
  chart: ChartObject,
  id: string,
  box: { w: number; h: number },
): { html: string; issues: ChartIssues } {
  const issues: ChartIssues = { truncated: false, dense: false };
  const round1 = chart.chart === 'pie' || chart.chart === 'doughnut';
  const legendRow = !round1 && chart.series.length > 1;
  const head = (chart.title === undefined ? 0 : 36) + (legendRow ? 30 : 0);
  // Side-by-side names do not survive a phone: many columns become rows there.
  const rowsOnPhone =
    chart.chart === 'bar' || (chart.chart === 'column' && chart.categories.length > 4);
  const wide = { width: Math.round(box.w), height: Math.max(80, Math.round(box.h - head)) };
  const compact = {
    width: 360,
    height: round1
      ? 222 + chart.categories.length * 34
      : rowsOnPhone
        ? Math.max(200, chart.categories.length * Math.max(30, 22 * chart.series.length))
        : 250,
  };
  const description =
    chart.alt ??
    `${chart.title ?? `${chart.chart} chart`}. ${chart.series.map((s) => `${s.name}: ${s.values.map((v, i) => `${chart.categories[i]} ${v}`).join(', ')}`).join('. ')}`;
  const draw = (size: Size, small: boolean): string => {
    if (round1) return radial(chart, size, small, issues);
    if (chart.chart === 'bar' || (small && rowsOnPhone))
      return horizontal(chart, size, small, issues);
    return cartesian(chart, `${id}-${small ? 's' : 'w'}`, size, small, issues);
  };
  const title =
    chart.title === undefined
      ? ''
      : `<p class="ak-plot-title" aria-hidden="true">${escapeText(chart.title)}</p>`;
  const legend = legendRow
    ? `<ul class="ak-plot-legend" aria-hidden="true">${chart.series.map((s, i) => `<li class="${seriesClass(i)}">${escapeText(s.name)}</li>`).join('')}</ul>`
    : '';
  const html = `<div class="ak-deck-chart">${title}${legend}${svg(wide, 'wide', description, draw(wide, false))}${svg(compact, 'compact', description, draw(compact, true))}${table(chart)}</div>`;
  return { html, issues };
}
