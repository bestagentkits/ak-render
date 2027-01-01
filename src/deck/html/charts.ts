/**
 * Slide charts, drawn at the size they are shown so their type is in stage
 * units. Column, line and area reuse the page renderers; bar and part-to-whole
 * charts need slide-specific layouts. Each chart is drawn twice, wide for the
 * stage and compact for the reflowed phone view, and always carries its data as
 * a table for assistive technology.
 */

import { withMarks } from '../../data/number-marks.js';
import type { Diagnostic } from '../../diagnostics.js';
import { niceBounds, round, type TickBounds } from '../../render/chart-scales.js';
import { pointTitle } from '../../render/chart-svg-parts.js';
import { barChart, type CartesianOptions, lineChart } from '../../render/charts.js';
import { chromeFor } from '../../render/chrome-strings.js';
import { escapeAttribute, escapeText } from '../../render/escape.js';
import {
  formatValue,
  type OmittedLabel,
  omittedSentence,
  tickFormat,
  valueLabel,
} from '../chart-format.js';
import { placeLabels, shares, wantedLabels } from '../chart-labels.js';
import { chartSummary } from '../chart-summary.js';
import {
  type Box,
  diagonalSpots,
  distanceTo,
  labelSpace,
  lineMeets,
  type Point,
  pointSpots,
  readsAsOwn,
} from '../label-collisions.js';
import { type LegendEntry, legendEntries, wrapper } from '../pptx/legend-names.js';
import { seriesSlot } from '../series-colors.js';
import type { ChartObject } from '../types.js';
import { labelWidth, textWidth } from './fit.js';

interface Size {
  width: number;
  height: number;
}

/** Stage px of every chart label; the compact drawing uses `COMPACT_TEXT`. */
const TEXT = 18;
const KEY_TEXT = 20;
const COMPACT_TEXT = 14;

/** What did not fit: names shortened, too many to draw, or values not written. */
export interface ChartIssues {
  truncated: boolean;
  dense: boolean;
  /** Value labels missing from the slide, and how many it should have had. */
  omitted: OmittedLabel[];
  labels: number;
  /** Further labels that only the reflowed phone drawing leaves out. */
  phoneOmitted: OmittedLabel[];
}

/** The finding for value labels a chart could not draw, if any. */
export function omittedLabelFinding(
  issues: ChartIssues,
  at: { path: string; nodeId: string; slide: string },
): Diagnostic | undefined {
  const { omitted, phoneOmitted, labels } = issues;
  if (omitted.length === 0 && phoneOmitted.length === 0) return undefined;
  const parts = [
    ...(omitted.length === 0 ? [] : [omittedSentence(omitted, labels)]),
    ...(phoneOmitted.length === 0 ? [] : [`on a phone, ${omittedSentence(phoneOmitted, labels)}`]),
  ];
  return {
    code: 'SPEC_BOUNDS_ERROR',
    severity: 'warning',
    path: at.path,
    nodeId: at.nodeId,
    message: parts.join('. '),
    details: { rule: 'deck/chart-label-omitted', slide: at.slide },
  };
}

const seriesClass = (index: number, total: number): string =>
  `ak-chart-s${seriesSlot(index, total)}`;

/**
 * The page renderer's marks know six colours; a slide chart has its own, one per
 * series. Marks come series by series, `each` to a series.
 */
function recolour(body: string, series: number, each: number): string {
  const seen = new Map<string, number>();
  return body.replace(/<(linearGradient|rect|circle|path)\b[^>]*>/gu, (tag, name: string) => {
    const kind = /ak-chart-(bar|point|line|area)\b/u.exec(tag)?.[1] ?? name;
    if (!/ak-chart-s\d/u.test(tag)) return tag;
    const at = seen.get(kind) ?? 0;
    seen.set(kind, at + 1);
    const index = kind === 'bar' || kind === 'point' ? Math.floor(at / each) : at;
    return tag.replace(/ak-chart-s\d/u, seriesClass(index, series));
  });
}

/**
 * Whether the theme sets chart text in a monospace face, whose letters are all
 * wide. Set for the chart being drawn; drawing never yields between charts.
 */

const faceWidth = (text: string): number => labelWidth(text);
const widthAt = (text: string, size: number): number => (faceWidth(text) * size) / 15;

/** A chart title wraps in full while it leaves the plot most of the box. */
const TITLE = { size: 20, line: 28, gap: 8 } as const;

/** The longest start of `chars` that fits, found in a few measurements of its length. */
function fitting(chars: readonly string[], fits: (text: string) => boolean): number {
  const prefix = (n: number): string => chars.slice(0, n).join('');
  let low = 1;
  let high = 2;
  while (high < chars.length && fits(prefix(high))) {
    low = high;
    high *= 2;
  }
  high = Math.min(high, chars.length);
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (fits(prefix(middle))) low = middle;
    else high = middle;
  }
  return low;
}

/** `text` in at most `most` lines of `width` px; a cut name ends in an ellipsis. */
export function fitLabel(
  text: string,
  width: number,
  size: number,
  most: number,
  measure: (text: string) => number = textWidth,
): { lines: string[]; cut: boolean } {
  const fits = (row: string): boolean => (measure(row) * size) / 15 <= width;
  const rows: string[] = [];
  let line = '';
  let cut = false;
  const push = (): void => {
    if (line !== '') rows.push(line);
    line = '';
  };
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    // Past the last line nothing is drawn, so nothing more is measured.
    if (rows.length > most) break;
    const joined = line === '' ? word : `${line} ${word}`;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    push();
    line = word;
    if (fits(line)) continue;
    // A word wider than the column is broken, never drawn past it.
    const chars = Array.from(word);
    let from = 0;
    while (chars.length - from > 1 && rows.length <= most) {
      const taken = fitting(chars.slice(from, from + 4096), fits);
      if (from + taken >= chars.length) break;
      rows.push(chars.slice(from, from + taken).join(''));
      from += taken;
      cut = true;
    }
    line = chars.slice(from).join('');
  }
  push();
  if (rows.length <= most) return { lines: rows, cut };
  const kept = rows.slice(0, most);
  let last = kept[most - 1] ?? '';
  while (last.length > 0 && !fits(`${last}\u2026`)) last = last.slice(0, -1);
  kept[most - 1] = `${last.trimEnd()}\u2026`;
  return { lines: kept, cut: true };
}

/** Room for a wider face than the one measured. */
const FACE_SLACK = 1.08;

/** Legend names at `size` px in `width` px; names cut short stay told apart. */
const legendNames = (names: readonly string[], width: number, size: number, lines: 1 | 2) =>
  legendEntries(
    names,
    names.map(() => ''),
    wrapper(width, lines, (text) => widthAt(text, size) * FACE_SLACK),
  );

interface SeriesLegend {
  html: string;
  height: number;
  cut: boolean;
}

const LEGEND = { size: 18, line: 24, key: 22, gap: 24 };

/**
 * The names over a chart. Short names flow as they are; long ones take a grid
 * and are wrapped, then shortened, so the plot keeps most of the box.
 */
function seriesLegend(chart: ChartObject, box: { w: number; h: number }): SeriesLegend {
  const names = chart.series.map((s) => s.name);
  const item = (lines: readonly string[], i: number): string => {
    const text = lines.map(escapeText).join('<br>');
    return `<li class="${seriesClass(i, names.length)}">${lines.length > 1 ? `<span>${text}</span>` : text}</li>`;
  };
  const list = (items: readonly string[], columns?: number): string =>
    `<ul class="ak-plot-legend${columns === undefined ? '' : ` ak-plot-legend--${columns}`}" aria-hidden="true">${items.join('')}</ul>`;
  let rows = 1;
  let used = -LEGEND.gap;
  for (const name of names) {
    const width = widthAt(name, LEGEND.size) * FACE_SLACK + LEGEND.key;
    if (width > box.w) rows = Number.POSITIVE_INFINITY;
    used += LEGEND.gap + width;
    if (used > box.w) {
      rows += 1;
      used = width;
    }
  }
  if (rows <= 2) {
    return { html: list(names.map((name, i) => item([name], i))), height: rows * 30, cut: false };
  }
  const columns = box.w >= 900 ? 3 : box.w >= 440 ? 2 : 1;
  const width = (box.w - LEGEND.gap * (columns - 1)) / columns - LEGEND.key;
  const layOut = (lines: 1 | 2) => {
    const entries = legendNames(names, width, LEGEND.size, lines);
    let height = 0;
    for (let at = 0; at < entries.length; at += columns) {
      const row = entries.slice(at, at + columns);
      height += Math.max(...row.map((entry) => entry.lines.length)) * LEGEND.line;
    }
    return { entries, height };
  };
  const title = chart.title === undefined ? 0 : 36;
  const two = layOut(2);
  const { entries, height } = title + two.height <= box.h * 0.5 ? two : layOut(1);
  return {
    html: list(
      entries.map((entry, i) => item(entry.lines, i)),
      columns,
    ),
    height,
    cut: entries.some((entry) => entry.cut),
  };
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
function placeValues(
  body: string,
  chart: ChartObject,
  size: number,
  area: Box,
  omitted: OmittedLabel[],
  bounds: TickBounds,
): string {
  const marks = body.replace(/<text class="ak-chart-value[^>]*>[^<]*<\/text>/gu, '');
  const space = labelSpace(area);
  for (const [, x, y, text] of marks.matchAll(
    /<text class="ak-chart-label" x="([\d.-]+)" y="([\d.-]+)"[^>]*>([^<]*)<\/text>/gu,
  )) {
    const width = widthAt(text as string, size);
    space.write(textBox(Number(x) - width, width, Number(y), size));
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
  // No figure is written across the zero line.
  for (const [tag] of marks.matchAll(/<line class="ak-chart-axis" [^>]*>/gu)) {
    const y = attribute(tag, 'y1');
    space.block({ l: attribute(tag, 'x1'), r: attribute(tag, 'x2'), t: y - 2, b: y + 2 });
  }

  const height = size * (ASCENT + DESCENT);
  const wanted = wantedLabels(
    chart.chart,
    chart.series.map((series) => series.values),
  );
  const placed = placeLabels(
    wanted,
    space,
    (s, i) => {
      const value = chart.series[s]?.values[i] as number;
      const { text } = valueLabel(value, bounds, chart.marks);
      const width = valueWidth(text, size);
      const at = s * n + i;
      // Match source values, never the rounded SVG coordinates. Close but
      // distinct points must still keep their full separation.
      const same = (j: number) =>
        j % n === i && chart.series[Math.floor(j / n)]?.values[i] === value;
      const shared =
        chart.chart !== 'column' &&
        chart.series.some((row, other) => other !== s && row.values[i] === value);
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
        const others = points.filter((_, j) => !same(j));
        const point = points[at] as Point;
        boxes = [
          ...pointSpots(point, width, height, others).map((spot) => spot.box),
          ...diagonalSpots(point, width, height, others),
        ];
        // The lowest series labels under its points, where no other line is.
        const rivals = points.filter((_, j) => j % n === i && !same(j));
        if (rivals.length > 0 && rivals.every((other) => other.y < point.y)) {
          const top = point.y + 6;
          const aside = { l: point.x + 2, r: point.x + 2 + width, t: top, b: top + height };
          const above = boxes.filter((box) => box.t < point.y);
          boxes = [...boxes.filter((box) => box.t >= point.y), aside, ...above];
        }
      }
      // A figure not clearly nearer its own point reads as another series'.
      const rivals = points.filter((_, j) => Math.floor(j / n) !== s && !same(j));
      const owns = (candidate: Box): boolean =>
        chart.chart === 'column' || readsAsOwn(candidate, points[at] as Point, rivals);
      // A tie says whose a figure is, so a tied one need only be nearer its own point.
      const tiedOwns = (candidate: Box): boolean => {
        const own = distanceTo(candidate, points[at] as Point);
        return rivals.every((rival) => distanceTo(candidate, rival) > own);
      };
      if (!shared) {
        const box = boxes.find((candidate) => owns(candidate) && space.claim(candidate));
        if (box !== undefined) return valueText(box, text, size);
      }
      const point = points[at];
      if (chart.chart === 'column' || point === undefined) return undefined;
      // The highest, lowest and last values stand further off, tied to their point.
      // A tie passes through no other marker and no words.
      const tie = (spot: Box): Point =>
        spot.t <= point.y && point.y <= spot.b
          ? { x: point.x < spot.l ? spot.l : spot.r, y: point.y }
          : { x: (spot.l + spot.r) / 2, y: spot.t > point.y ? spot.t : spot.b };
      const passes = (end: Point): boolean =>
        !space.strikes(point, end) &&
        points.every(
          (other, j) =>
            same(j) ||
            !lineMeets(point, end, {
              l: other.x - 5,
              r: other.x + 5,
              t: other.y - 5,
              b: other.y + 5,
            }),
        );
      // Make the shared location explicit with a tie even at normal range.
      const off =
        (shared ? boxes : []).find(
          (spot) => owns(spot) && passes(tie(spot)) && space.claim(spot),
        ) ??
        (wanted[s]?.key.includes(i)
          ? farSpots(point, width, height).find(
              (spot) => tiedOwns(spot) && passes(tie(spot)) && space.claim(spot),
            )
          : undefined);
      if (off === undefined) return undefined;
      const end = tie(off);
      // Later figures keep clear of the tie as they do of a series line.
      space.blockLine([point, end]);
      return `<line class="ak-chart-tie ${seriesClass(s, chart.series.length)}" x1="${round(point.x)}" y1="${round(point.y)}" x2="${round(end.x)}" y2="${round(end.y)}"/>${valueText(off, text, size)}`;
    },
    chart.chart === 'column' ? undefined : chart.series,
  );
  const labels = chart.series.flatMap((series, s) =>
    series.values.map((_, i) => {
      const label = placed[s]?.[i];
      if (label === undefined) {
        omitted.push({ series: series.name, category: chart.categories[i] ?? '' });
      }
      return label ?? '';
    }),
  );
  return `${marks}${labels.join('')}`;
}

/** Places above and below a point, each step further than the last. */
function farSpots(point: Point, width: number, height: number): Box[] {
  return [1, 2, 3, 4, 5].flatMap((step) =>
    [-1, 1].flatMap((side) =>
      [point.x - width / 2, point.x - width - 4, point.x + 4].map((l) => {
        const near = point.y + side * (6 + step * height);
        return {
          l,
          r: l + width,
          t: side < 0 ? near - height : near,
          b: side < 0 ? near : near + height,
        };
      }),
    ),
  );
}

/** The values in words, for a phone drawing that has no room to write them all. */
function valueList(chart: ChartObject): string {
  const rows = chart.categories.map((category, i) => {
    const values = chart.series.map((series) => {
      const value = formatValue(series.values[i] ?? 0, chart.marks);
      return chart.series.length > 1 ? `${series.name} ${value}` : value;
    });
    return `<li><b>${escapeText(category)}</b> ${escapeText(values.join(', '))}</li>`;
  });
  return `<ul class="ak-plot-values" aria-hidden="true">${rows.join('')}</ul>`;
}

const svg = (size: Size, variant: string, label: string, body: string): string =>
  `<svg class="ak-plot ak-plot--${variant}" viewBox="0 0 ${size.width} ${size.height}" role="img" aria-label="${escapeAttribute(label)}">${body}</svg>`;

function input(chart: ChartObject, id: string) {
  return {
    kind: chart.chart,
    id,
    labels: chart.categories,
    series: chart.series.map((s) => ({ label: s.name, values: s.values })),
    ...(chart.marks === undefined ? {} : { marks: chart.marks }),
  };
}

/** Gridlines and ticks; a tick too close to its neighbour keeps only its line. */
function grid(
  bounds: TickBounds,
  frame: {
    width: number;
    height: number;
    top: number;
    right: number;
    bottom: number;
    left: number;
  },
  format: (value: number) => string,
  size: number,
): string {
  const steps = Math.round((bounds.max - bounds.min) / bounds.step);
  const high = frame.height - frame.top - frame.bottom;
  const every = Math.max(1, Math.ceil((size * 1.3) / (high / Math.max(steps, 1))));
  const parts: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const value = bounds.min + bounds.step * i;
    const y = round(frame.top + high * (1 - (value - bounds.min) / (bounds.max - bounds.min)));
    const axis = Math.abs(value) < bounds.step / 1000;
    parts.push(
      `<line class="${axis ? 'ak-chart-axis' : 'ak-chart-grid'}" x1="${frame.left}" y1="${y}" x2="${frame.width - frame.right}" y2="${y}"/>`,
    );
    if (i % every === 0) {
      parts.push(
        `<text class="ak-chart-label" x="${frame.left - 8}" y="${round(y + 4)}" text-anchor="end">${escapeText(format(value))}</text>`,
      );
    }
  }
  return parts.join('');
}

function cartesian(
  chart: ChartObject,
  id: string,
  size: Size,
  compact: boolean,
  issues: ChartIssues,
  omitted: OmittedLabel[],
): string {
  const type = compact ? COMPACT_TEXT : TEXT;
  const data = input(chart, id);
  const bounds = niceBounds(data.series);
  const tick = tickFormat(bounds, chart.marks).format;
  const ticks = Array.from(
    { length: Math.round((bounds.max - bounds.min) / bounds.step) + 1 },
    (_, i) => valueWidth(tick(bounds.min + i * bounds.step), type),
  );
  const left = Math.max(compact ? 44 : 72, Math.ceil(Math.max(...ticks)) + 14);
  const column = chart.chart === 'column';
  const count = chart.categories.length;
  const words = chart.categories.flatMap((c) => c.split(/\s+/u)).map((w) => widthAt(w, type));
  // A name may wrap, so it only needs room for its longest word, up to a point.
  const need = Math.min(Math.max(0, ...words), compact ? 48 : 56);
  const widest = Math.max(0, ...chart.categories.map((c) => widthAt(c, type)));
  // A line runs to the edge, so the last point needs a margin for its labels.
  const lastValue = Math.max(
    0,
    ...chart.series.map((s) =>
      valueWidth(valueLabel(s.values[count - 1] ?? 0, bounds, chart.marks).text, type),
    ),
  );
  const right = column
    ? 12
    : Math.ceil(
        Math.min(size.width * 0.25, Math.max(12, lastValue / 2 + 4, Math.min(widest, 120) / 2 + 2)),
      );
  const plotWidth = size.width - left - right;
  const pitch = plotWidth / Math.max(column ? count : count - 1, 1);
  const every = Math.max(1, Math.ceil((need + 8) / pitch));
  if (every > 1 && !compact) issues.dense = true;
  const centre = (i: number): number => {
    if (column) return left + pitch * (i + 0.5);
    return left + (count === 1 ? plotWidth / 2 : pitch * i);
  };
  const under = bounds.min < 0 ? Math.ceil(type * (ASCENT + DESCENT)) + 8 : 0;
  // A short chart gives its names fewer lines before it gives up its plot.
  const most = Math.min(
    3,
    Math.max(1, Math.floor((size.height - 30 - 14 - under - 60) / (type * 1.15))),
  );
  const names = chart.categories.map((name, i) => {
    if (i % every !== 0) return { lines: [], cut: false };
    const c = centre(i);
    const room = Math.min(pitch * every - 6, 2 * Math.min(c, size.width - c));
    return fitLabel(name, room, type, most, faceWidth);
  });
  if (!compact && names.some((n) => n.cut)) issues.truncated = true;
  const deep = Math.max(1, ...names.map((n) => n.lines.length));
  // Below zero, the values under the lowest marks need their own room.
  const room = size.height - 30 - 14 - deep * type * 1.15;
  const below = room - under >= 20 ? under : 0;
  const frame = { ...size, top: 30, right, bottom: 14 + deep * type * 1.15 + below, left };
  const options: CartesianOptions = {
    frame,
    bounds,
    grid: grid(bounds, frame, tick, type),
    format: (value) => formatValue(value, chart.marks),
    title: (_, series, index) =>
      pointTitle(chart.categories[index] ?? '', series, index, chart.marks),
  };
  // The page renderer thins names to eight; the slide draws its own.
  const unnamed = { ...data, labels: data.labels.map(() => '') };
  const body = recolour(
    column ? barChart(unnamed, options) : lineChart(unnamed, chart.chart === 'area', options),
    chart.series.length,
    count,
  );
  const axis = names
    .map((name, i) =>
      name.lines.length === 0
        ? ''
        : label(
            name.lines,
            centre(i),
            size.height - frame.bottom + below + type + 6,
            type,
            'middle',
          ),
    )
    .join('');
  const plot = { l: 0, r: size.width, t: 0, b: size.height - frame.bottom + below };
  return `${placeValues(body.replace(/<text class="ak-chart-label"[^>]*><\/text>/gu, ''), chart, type, plot, omitted, bounds)}${axis}`;
}

function horizontal(
  chart: ChartObject,
  size: Size,
  compact: boolean,
  issues: ChartIssues,
  omitted: OmittedLabel[],
): string {
  const type = compact ? COMPACT_TEXT : TEXT;
  const bounds = niceBounds(input(chart, '').series);
  const widest = Math.max(...chart.categories.map((c) => widthAt(c, type)));
  const left = Math.min(
    Math.ceil(widest * SPARE) + 16,
    Math.round(size.width * (compact ? 0.4 : 0.34)),
  );
  const values = chart.series.flatMap((s) => s.values);
  const widthOf = (v: number) => valueWidth(valueLabel(v, bounds, chart.marks).text, type);
  // Value text never takes so much that the bars have nowhere to go.
  const most = (size.width - left) * 0.35;
  const right = Math.min(most, Math.ceil(Math.max(...values.map(widthOf))) + 12);
  // Negative values are written past their bar's own end, clear of the names.
  const negatives = values.filter((v) => v < 0).map(widthOf);
  const under = negatives.length === 0 ? 0 : Math.min(most, Math.ceil(Math.max(...negatives)) + 10);
  const origin = left + under;
  const rows = chart.categories.length;
  const row = size.height / rows;
  const count = chart.series.length;
  const thick = Math.max(1, Math.min(40, (row * 0.72) / count));
  if (!compact && (thick < 6 || row < type)) issues.dense = true;
  const span = bounds.max - bounds.min || 1;
  const x = (value: number): number =>
    round(origin + ((value - bounds.min) / span) * Math.max(1, size.width - origin - right));
  const zero = x(Math.min(Math.max(0, bounds.min), bounds.max));
  const space = labelSpace({ l: left, r: size.width, t: 0, b: size.height });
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
  // Rows thinner than a line of type are named every few rows.
  const every = Math.max(1, Math.ceil((type * 1.3) / row));
  const placed = placeLabels(
    wantedLabels(
      'bar',
      chart.series.map((series) => series.values),
    ),
    space,
    (s, i) => {
      const mark = bar(i, s);
      const { text } = valueLabel(mark.value, bounds, chart.marks);
      const width = valueWidth(text, type);
      const l = mark.value < 0 ? mark.l - 8 - width : mark.r + 8;
      const box = textBox(l, width, mark.t + thick / 2 + type * 0.3, type);
      return space.claim(box) ? valueText(box, text, type) : undefined;
    },
  );
  const body = chart.categories
    .map((category, i) => {
      const bars = chart.series
        .map((series, s) => {
          const mark = bar(i, s);
          const written = placed[s]?.[i] ?? '';
          if (written === '') omitted.push({ series: series.name, category });
          return `<rect class="ak-chart-bar ak-chart-bar--flat ${seriesClass(s, count)}" x="${mark.l}" y="${mark.t}" width="${round(mark.r - mark.l)}" height="${round(mark.b - mark.t)}" rx="3"/>${written}`;
        })
        .join('');
      const middle = i * row + row / 2;
      if (i % every !== Math.floor(every / 2) || middle + type * 0.6 > size.height) return bars;
      const most = row * every >= type * 2.4 ? 2 : 1;
      const name = fitLabel(category, left - 16, type, most, faceWidth);
      if (name.cut && !compact) issues.truncated = true;
      const first = middle + type * 0.34 - ((name.lines.length - 1) * type * 1.15) / 2;
      return `${label(name.lines, left - 12, first, type, 'end')}${bars}`;
    })
    .join('');
  return body;
}

/** The type the stylesheet gives a doughnut's total, in stage units. */
const TOTAL_TEXT = 40;

/** The rows of names a pie leaves room for, so that small lists sit alike. */
const ROOM_FOR = 5;

interface UnderKey {
  radius: number;
  spots: { x: number; y: number; end: number; name: LegendEntry }[];
}

/** Names in full under the pie, in as few columns as leave it a readable size. */
function keyUnder(
  categories: readonly string[],
  size: Size,
  type: number,
  share: number,
): UnderKey | undefined {
  const line = type * 1.2;
  // One centred column of a set width, with the share beside the name: it and
  // the pie above it stand the same for any short list of names.
  const set = Math.min(size.width - 8, 28 + type * 10 + share);
  for (const columns of [1, 2, 3]) {
    const column = columns === 1 ? set : (size.width - 8) / columns;
    const room = column - 28 - share;
    if (room < type * 2) return undefined;
    const names = legendNames(categories, room, type, 2);
    if (names.some((name) => name.cut)) continue;
    const tops: number[] = [];
    let height = 0;
    for (let at = 0; at < names.length; at += columns) {
      const tall = Math.max(...names.slice(at, at + columns).map((n) => n.lines.length)) * line;
      tops.push(height + tall / 2);
      height += tall;
    }
    const kept = columns === 1 ? Math.max(height, ROOM_FOR * line) : height;
    const radius = Math.min((size.height - kept - 20) / 2, size.width / 2 - 8);
    if (radius < 48) continue;
    const left = columns === 1 ? (size.width - set) / 2 : 4;
    return {
      radius,
      spots: names.map((name, i) => {
        const x = (i % columns) * column + left;
        const y = radius * 2 + 20 + (tops[Math.floor(i / columns)] ?? 0);
        return { x, y, end: x + column - 8, name };
      }),
    };
  }
  return undefined;
}

function radial(
  chart: ChartObject,
  size: Size,
  compact: boolean,
  issues: ChartIssues,
  omitted: OmittedLabel[],
): string {
  const series = chart.series[0];
  if (series === undefined) return '';
  const type = compact ? COMPACT_TEXT : KEY_TEXT;
  const values = chart.categories.map((_, i) => Math.max(series.values[i] ?? 0, 0));
  const sum = values.reduce((a, b) => a + b, 0);
  const parts = shares(values);
  const beside = compact ? 96 : Math.min(size.height / 2 - 4, size.width * 0.22);
  const besideX = compact ? size.width / 2 : Math.max(beside, size.width * 0.26);
  const share = widthAt('100.0%', type) + 16;
  const besideRoom = size.width - 8 - Math.round(besideX + beside + 40) - 28 - share;
  // A box too narrow for names beside the pie puts them under it.
  // Decided by the box first, so two share charts of one size are set alike;
  // names that would be cut beside the pie still go under it.
  const below =
    !compact &&
    (besideRoom < type * 12 ||
      legendNames(chart.categories, besideRoom, type, 2).some((name) => name.cut))
      ? keyUnder(chart.categories, size, type, share)
      : undefined;
  const radius = below?.radius ?? beside;
  const inner = chart.chart === 'doughnut' ? radius * 0.64 : 0;
  const cx = below ? size.width / 2 : besideX;
  const cy = compact || below ? radius + 4 : size.height / 2;
  const point = (angle: number, r: number): string =>
    `${round(cx + r * Math.cos(angle))},${round(cy + r * Math.sin(angle))}`;
  let angle = -Math.PI / 2;
  const slices = parts.map((part, i) => {
    const sweep = Math.min(part * Math.PI * 2, Math.PI * 2 - 0.0001);
    const start = angle;
    angle += sweep;
    const large = sweep > Math.PI ? 1 : 0;
    const arc = `M${point(start, radius)} A${round(radius)},${round(radius)} 0 ${large} 1 ${point(angle, radius)}`;
    const back =
      inner > 0
        ? `L${point(angle, inner)} A${round(inner)},${round(inner)} 0 ${large} 0 ${point(start, inner)}`
        : `L${round(cx)},${round(cy)}`;
    return `<path class="ak-chart-slice ${seriesClass(i, values.length)}" d="${arc} ${back} Z"/>`;
  });
  const legendX = compact ? 16 : Math.round(cx + radius + 40);
  const right = size.width - 8;
  const room = right - legendX - 28 - share;
  const least = type * 1.2;
  const rowH = compact ? 34 : Math.max(least, Math.min(56, size.height / values.length));
  if (!compact && size.height / values.length < least) issues.dense = true;
  // A legend shows the rows that fit at a readable size; the rest are reported.
  const shown =
    room < type * 2 ? 0 : compact ? values.length : Math.floor(size.height / rowH + 1e-6);
  const legendTop = compact
    ? radius * 2 + 30
    : Math.max(0, (size.height - rowH * values.length) / 2);
  const names = legendNames(chart.categories, room, type, rowH >= type * 2.4 ? 2 : 1);
  const percent = (i: number): string =>
    `${withMarks(String(round(Math.round((parts[i] ?? 0) * 1000) / 10)), chart.marks)}%`;
  const key = (i: number, x: number, y: number, end: number, name: LegendEntry): string => {
    const first = y + type * 0.3 - ((name.lines.length - 1) * type * 1.15) / 2;
    return `<rect class="ak-chart-swatch ${seriesClass(i, values.length)}" x="${round(x)}" y="${y - 8}" width="16" height="16" rx="4"/>${label(name.lines, x + 28, first, type, 'start', 'ak-chart-key')}<text class="ak-chart-share" x="${round(end)}" y="${round(y + type * 0.3)}" text-anchor="end">${percent(i)}</text>`;
  };
  const legend = values.map((_, i) => {
    const spot = below?.spots[i];
    if (spot) return key(i, spot.x, round(spot.y), spot.end, spot.name);
    if (i >= shown) {
      omitted.push({ series: series.name, category: chart.categories[i] ?? '' });
      return '';
    }
    const y = round(legendTop + i * rowH + rowH / 2);
    const name = names[i] ?? { lines: [], cut: false };
    if (name.cut && !compact) issues.truncated = true;
    return key(i, legendX, y, right, name);
  });
  const hole = inner * 1.7;
  let centre = '';
  if (inner > 0) {
    // The full total if it fits the hole, else in millions and up, else not at all.
    // A total past what a number holds is not written.
    const written = Number.isFinite(sum)
      ? [
          formatValue(sum, chart.marks),
          tickFormat(niceBounds([{ label: '', values: [sum] }]), chart.marks).format(sum),
        ].find((text) => valueWidth(text, TOTAL_TEXT) <= hole)
      : undefined;
    if (written !== undefined) {
      centre = `<text class="ak-chart-total" x="${round(cx)}" y="${round(cy + 8)}" text-anchor="middle">${escapeText(written)}</text>`;
    } else {
      omitted.push({ series: series.name, category: 'the total' });
    }
    if (inner >= 48) {
      const name = fitLabel(series.name, hole * 0.85, TEXT, 1, faceWidth);
      centre += label(name.lines, cx, cy + 34, TEXT, 'middle');
    }
  }
  return `${slices.join('')}${centre}${legend.join('')}`;
}

function table(chart: ChartObject): string {
  const chrome = chromeFor(chart.marks?.language);
  const head = chart.categories.map((c) => `<th scope="col">${escapeText(c)}</th>`).join('');
  const rows = chart.series
    .map(
      (s) =>
        `<tr><th scope="row">${escapeText(s.name)}</th>${s.values.map((v) => `<td>${escapeText(formatValue(v, chart.marks))}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<div class="ak-sr"><table><caption>${escapeText(chart.title ?? chrome('Chart data'))}</caption><thead><tr><th scope="col">${chrome('Series')}</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The inner markup of a chart object of the given stage size. */
export function slideChart(
  chart: ChartObject,
  id: string,
  box: { w: number; h: number },
): { html: string; issues: ChartIssues } {
  const issues: ChartIssues = {
    truncated: false,
    dense: false,
    omitted: [],
    phoneOmitted: [],
    labels: chart.series.length * chart.categories.length,
  };
  const round1 = chart.chart === 'pie' || chart.chart === 'doughnut';
  const legendRow = !round1 && chart.series.length > 1;
  const named = legendRow ? seriesLegend(chart, box) : undefined;
  if (named?.cut) issues.truncated = true;
  const heading =
    chart.title === undefined
      ? undefined
      : fitLabel(
          chart.title,
          box.w,
          TITLE.size,
          Math.max(2, Math.floor((box.h * 0.4) / TITLE.line)),
          (text) => textWidth(text) * 1.02,
        );
  if (heading?.cut) issues.truncated = true;
  const head =
    (heading === undefined ? 0 : TITLE.gap + heading.lines.length * TITLE.line) +
    (named?.height ?? 0);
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
  const description = chartSummary(chart);
  const draw = (size: Size, small: boolean): string => {
    const omitted: OmittedLabel[] = [];
    const body = round1
      ? radial(chart, size, small, issues, omitted)
      : chart.chart === 'bar' || (small && rowsOnPhone)
        ? horizontal(chart, size, small, issues, omitted)
        : cartesian(chart, `${id}-${small ? 's' : 'w'}`, size, small, issues, omitted);
    if (!small) issues.omitted = omitted;
    else {
      const slide = new Set(issues.omitted.map((o) => `${o.series}\n${o.category}`));
      issues.phoneOmitted = omitted.filter((o) => !slide.has(`${o.series}\n${o.category}`));
    }
    return body;
  };
  const title =
    heading === undefined
      ? ''
      : `<p class="ak-plot-title" aria-hidden="true">${heading.lines.map((line) => `<span>${escapeText(line)}</span>`).join(' ')}</p>`;
  const slideDrawing = draw(wide, false);
  const phoneDrawing = draw(compact, true);
  // A pie names what it leaves out; other charts give every value in words.
  const listed = !round1 && issues.omitted.length + issues.phoneOmitted.length > 0;
  if (listed) issues.phoneOmitted = [];
  const html = `<div class="ak-deck-chart">${title}${named?.html ?? ''}${svg(wide, 'wide', description, slideDrawing)}${svg(compact, 'compact', description, phoneDrawing)}${listed ? valueList(chart) : ''}${table(chart)}</div>`;
  return { html, issues };
}
