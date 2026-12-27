/**
 * Where a chart draws and which of its value labels fit. The plot area and the
 * value axis are written into the file, so the position of every mark is known
 * here and each label is decided with the deck's own text metrics. A label that
 * has no room is left out; the values stay in the native chart data.
 */

import { formatNumber, niceBounds, type TickBounds } from '../../render/chart-scales.js';
import { tickFormat, valueLabel } from '../chart-format.js';
import { placeLabels, shares, wantedLabels } from '../chart-labels.js';
import { type Box, labelSpace, pointSpots, readsAsOwn } from '../label-collisions.js';
import { createMeasurer, type FontChoice } from '../text-metrics.js';
import type { ChartObject } from '../types.js';
import { type LegendEntry, legendEntries, wrapper } from './legend-names.js';
import type { ShareEntry, ShareLayout } from './web-share.js';

/** 12 pt chart type, in stage units. */
const TEXT = 16;
/** Other applications and substituted fonts run a little wider. */
const SPARE = 1.1;
/** Legend names set the column width, so they get more room to spare. */
const LEGEND_SPARE = 1.2;
/** A legend entry beside its name: the key and the gap to the next one. */
const KEY = 48;
/** Above this part of the frame's height, a legend moves beside the plot. */
const LEGEND_TOP_MOST = 0.3;
/** And beside it, it takes no more than this part of the width. */
const LEGEND_SIDE_MOST = 0.4;
/** The larger legend type of a pie: 15 pt, the web deck's 20 px. */
const KEY_TEXT = 20;

export interface PointLabel {
  /** Number format that prints the same text as the web deck. */
  format: string;
  position?: 'outEnd' | 'inEnd' | 'ctr' | 't' | 'b' | 'r' | 'l';
  /** A move from that position, as fractions of the chart frame. */
  offset?: { x: number; y: number };
}

export interface LegendPlan {
  /** The box the legend is given, in stage units from the frame's corner. */
  box: { x: number; y: number; w: number; h: number };
  side: 't' | 'r';
  columns: number;
  /** Drawn as shapes beside the chart, not by the chart itself: these entries. */
  drawn?: LegendEntry[];
  /** Type size in stage units. */
  size: number;
  /** Where the web deck puts each entry and its share, for paired share charts. */
  spots?: ShareEntry[];
  /** What had to give way, for the report. */
  note?: string;
  /** Some names are drawn shortened. */
  cut?: true;
}

export interface ChartPlan {
  legend?: LegendPlan;
  /** The inner plot area in stage units, from the chart frame's corner. */
  plot: { x: number; y: number; w: number; h: number };
  /** Value axis; absent for pie and doughnut. */
  bounds?: TickBounds;
  /** The drawn legend writes each slice's share after its name. */
  sharesInLegend?: true;
  /** Per series and category; `undefined` is a label left out. */
  labels: (PointLabel | undefined)[][];
  omitted: number;
  candidates: number;
}

const meets = (a: Box, b: Box): boolean => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;

/**
 * The entries of a drawn legend `w` wide in `columns`: names wrap to a second
 * line where that still fits `height`, and are shortened only past that.
 */
function drawnEntries(
  names: readonly string[],
  tails: readonly string[],
  legend: { w: number; columns: number; size: number },
  height: number,
  width: (text: string, size: number) => number,
): { entries: LegendEntry[]; h: number; note?: string } {
  const max = (legend.w / legend.columns - KEY) / LEGEND_SPARE;
  const sized = (text: string) => width(text, legend.size);
  const attempt = (lines: 1 | 2) => {
    const entries = legendEntries(names, tails, wrapper(max, lines, sized));
    let tall = 0;
    for (let at = 0; at < entries.length; at += legend.columns) {
      const row = entries.slice(at, at + legend.columns);
      tall += Math.max(...row.map((entry) => entry.lines.length));
    }
    return { entries, h: tall * legend.size * 1.5 + 8 };
  };
  const two = attempt(2);
  const best = two.h <= height ? two : attempt(1);
  const cut = best.entries.flatMap((entry, i) =>
    entry.cut ? [`"${entry.lines.join(' ')}" is "${names[i]}"`] : [],
  );
  return {
    ...best,
    ...(cut.length === 0
      ? {}
      : {
          note: `${cut.length} name(s) are shortened in the drawn legend, not in the chart data (${cut.join('; ')}); enlarge the chart to show them in full`,
        }),
  };
}

/**
 * Applications set a legend in columns as wide as its longest entry, so the
 * box is planned that way: above the plot while it takes no more than
 * `LEGEND_TOP_MOST` of the height, otherwise beside it, and beside it no wider
 * than `LEGEND_SIDE_MOST` of the width. Names too long for that are drawn by
 * the export itself, wrapped or shortened.
 */
function seriesLegend(
  names: readonly string[],
  frame: { w: number; h: number },
  title: number,
  width: (text: string, size: number) => number,
): LegendPlan {
  const widest = Math.max(0, ...names.map((name) => width(name, TEXT)));
  const entry = Math.ceil(widest * LEGEND_SPARE) + KEY;
  const row = TEXT * 1.5;
  const columns = Math.floor((frame.w - 16) / entry);
  if (columns >= 1) {
    const h = Math.ceil(names.length / columns) * row + 8;
    const across = Math.min(columns, names.length);
    const w = across * entry;
    if (h <= frame.h * LEGEND_TOP_MOST) {
      const box = { x: (frame.w - w) / 2, y: title, w, h };
      return { box, side: 't', size: TEXT, columns: across };
    }
  }
  const w = Math.min(entry, Math.floor(frame.w * LEGEND_SIDE_MOST));
  const moved = 'the legend is beside the plot, because above it would take too much of the height';
  const fits = w === entry;
  const drawn = fits
    ? undefined
    : drawnEntries(names, [], { w, columns: 1, size: TEXT }, frame.h - title, width);
  const h = Math.min(drawn?.h ?? names.length * row + 8, frame.h - title);
  const box = { x: frame.w - w - 4, y: title + (frame.h - title - h) / 2, w, h };
  return {
    box,
    side: 'r',
    size: TEXT,
    columns: 1,
    ...(drawn === undefined ? {} : { drawn: drawn.entries }),
    note: drawn?.note === undefined ? moved : `${moved}; ${drawn.note}`,
    ...(drawn?.note === undefined ? {} : { cut: true }),
  };
}

/** The legend of a pie: one entry per slice, beside it, in as few columns as fit. */
function sliceLegend(
  names: readonly string[],
  frame: { w: number; h: number },
  title: number,
  width: (text: string, size: number) => number,
): { legend: LegendPlan; columns: number; entry: number } {
  const plan = (size: number) => {
    const entry = Math.ceil(Math.max(0, ...names.map((n) => width(n, size))) * LEGEND_SPARE) + KEY;
    const rows = Math.max(1, Math.floor((frame.h - title - 16) / (size * 1.5)));
    const columns = Math.ceil(names.length / rows);
    const h = Math.min(rows, names.length) * size * 1.5 + 8;
    return { size, entry, columns, w: entry * columns, h };
  };
  // Readable from the back of a room where one column of names has the space.
  const chosen =
    [plan(KEY_TEXT), plan((KEY_TEXT + TEXT) / 2)].find(
      (large) => large.columns === 1 && large.w <= frame.w * 0.55,
    ) ?? plan(TEXT);
  const w = Math.min(chosen.w, frame.w * 0.6);
  return {
    legend: {
      box: { x: frame.w - w - 8, y: title + (frame.h - title - chosen.h) / 2, w, h: chosen.h },
      side: 'r',
      size: chosen.size,
      columns: chosen.columns,
    },
    columns: chosen.columns,
    entry: Math.floor(w / chosen.columns),
  };
}

function asOnWeb(chart: ChartObject, web: ShareLayout): ChartPlan {
  const n = chart.categories.length;
  const lines = web.entries.map((entry) => entry.lines);
  const cut = lines.some((entry) => entry.some((line) => line.includes('\u2026')));
  const x = Math.min(...web.entries.map((entry) => entry.x));
  const y = Math.min(...web.entries.map((entry) => entry.y)) - KEY_TEXT;
  const box = {
    x,
    y,
    w: Math.max(...web.entries.map((entry) => entry.end)) - x,
    h: Math.max(...web.entries.map((entry) => entry.y)) + KEY_TEXT - y,
  };
  const note = 'some names are shortened in the drawn legend, not in the chart data';
  return {
    plot: web.plot,
    legend: {
      box,
      side: 'r',
      columns: 1,
      size: KEY_TEXT,
      drawn: lines.map((entry) => ({ lines: entry, cut: false })),
      spots: web.entries,
      ...(cut ? { cut: true as const, note } : {}),
    },
    sharesInLegend: true,
    labels: chart.series.map(() => Array(n).fill(undefined)),
    omitted: n,
    candidates: n,
  };
}

export function planChart(
  chart: ChartObject,
  frame: { w: number; h: number },
  font: FontChoice,
  /** Compose a share chart as the web deck does. */
  web?: ShareLayout,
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

  if (round && web !== undefined) return asOnWeb(chart, web);

  if (round) {
    const values = (chart.series[0]?.values ?? []).map((v) => Math.max(v, 0));
    const parts = shares(values);
    const share = (i: number) => Math.round((parts[i] ?? 0) * 1000) / 10;
    const shareText = (i: number) => `${formatNumber(share(i), chart.marks)}%`;
    const named = chart.categories.map((name, i) => `${name} (${shareText(i)})`);
    const sizes = (text: string, size: number) => plain.width(text, size);
    const planned = sliceLegend(named, frame, title, sizes);
    const side = Math.max(8, Math.min(frame.h - title - 16, planned.legend.box.x - 24));
    const plot = {
      x: Math.max(8, (planned.legend.box.x - 16 - side) / 2),
      y: title + (frame.h - title - side) / 2,
      w: side,
      h: side,
    };
    let turned = 0;
    const slices: PointLabel[] = [];
    const radius = side / 2;
    const inner = chart.chart === 'doughnut' ? radius * 0.64 : 0;
    parts.forEach((part, i) => {
      const from = turned;
      turned += part;
      const text = shareText(i);
      const width = room(text);
      const middle = (from + part / 2) * Math.PI * 2;
      // Applications centre a slice label at different depths; all must fit.
      const depths = inner > 0 ? [(radius + inner) / 2] : [radius * 0.5, radius * 0.68];
      const inside =
        part > 0 &&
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
              return part === 1 || (at >= from && at <= turned);
            }),
          );
        });
      if (inside) {
        // The format code is written the English way, whatever the text reads.
        const format = String(share(i)).includes('.') ? '0.0%' : '0%';
        slices[i] = { format, ...(inner > 0 ? {} : { position: 'ctr' as const }) };
      }
    });
    // Every share on its slice, or every share in the legend; never both.
    const onSlices = parts.length > 0 && parts.every((_, i) => slices[i] !== undefined);
    if (onSlices) labels[0] = slices;
    const written = parts.some((part) => part > 0);
    const inLegend = !onSlices && written;
    const tails = inLegend ? parts.map((_, i) => ` (${shareText(i)})`) : [];
    const { size, columns } = planned.legend;
    // The chart's own legend shows names and nothing else, each on one line.
    const native =
      !inLegend &&
      chart.categories.every((name) => sizes(name, size) <= (planned.entry - KEY) / LEGEND_SPARE);
    const drawn = native
      ? undefined
      : drawnEntries(
          chart.categories,
          tails,
          { w: planned.legend.box.w, columns, size },
          frame.h - title,
          sizes,
        );
    const h = Math.min(drawn?.h ?? planned.legend.box.h, frame.h - title);
    const legend: LegendPlan = {
      ...planned.legend,
      // Close beside the pie, not at the far edge.
      box: {
        x: plot.x + side + 16,
        y: title + (frame.h - title - h) / 2,
        w: planned.legend.box.w,
        h,
      },
      ...(drawn === undefined ? {} : { drawn: drawn.entries }),
      ...(drawn?.note === undefined ? {} : { cut: true, note: drawn.note }),
    };
    return {
      plot,
      legend,
      ...(inLegend ? { sharesInLegend: true as const } : {}),
      labels,
      omitted: inLegend ? n : 0,
      candidates: written ? n : 0,
    };
  }

  const bounds = niceBounds(chart.series.map((s) => ({ label: s.name, values: s.values })));
  const share = (v: number) => (v - bounds.min) / (bounds.max - bounds.min || 1);
  const steps = Math.round((bounds.max - bounds.min) / bounds.step);
  const tick = tickFormat(bounds, chart.marks).format;
  const ticks = Array.from({ length: steps + 1 }, (_, i) => tick(bounds.min + i * bounds.step));
  const values = chart.series.flatMap((s) => s.values);
  const horizontal = chart.chart === 'bar';
  const all = chart.series.map((series) => series.name);
  let legend =
    k > 1 ? seriesLegend(all, frame, title, (text, size) => plain.width(text, size)) : undefined;
  // Applications list horizontal bars in different orders, so these are drawn.
  if (legend !== undefined && horizontal && legend.drawn === undefined) {
    legend = { ...legend, drawn: all.map((name) => ({ lines: [name], cut: false })) };
  }
  const head = title + (legend?.side === 't' ? legend.box.h + 8 : 0);
  const width = legend?.side === 'r' ? legend.box.x - 8 : frame.w;
  const short = (value: number) => valueLabel(value, bounds, chart.marks).text;
  const names = widest(chart.categories);
  let plot: ChartPlan['plot'];
  if (horizontal) {
    const left = Math.min(names + 16, width * 0.34);
    const right = Math.max(...values.map((v) => room(short(v)))) + 12;
    const top = head + 8;
    plot = { x: left, y: top, w: width - left - right, h: frame.h - top - 32 };
  } else {
    const left = widest(ticks) + 16;
    const w = width - left - 16;
    const lines = Math.min(3, Math.max(1, Math.ceil(names / (w / Math.max(n, 1)))));
    const top = head + 24;
    plot = { x: left, y: top, w, h: frame.h - top - lines * 19 - 12 };
  }
  plot.w = Math.max(20, plot.w);
  plot.h = Math.max(20, plot.h);
  const plan = {
    plot,
    bounds,
    ...(legend === undefined ? {} : { legend }),
  };
  const candidates = n * k;
  // An area chart is drawn like a line chart, from edge to edge.
  const pointed = chart.chart === 'line' || chart.chart === 'area';
  const at = (i: number) =>
    chart.chart === 'area' && n > 1 ? (i * plot.w) / (n - 1) : (i + 0.5) * band;

  const x = (value: number) => plot.x + share(value) * plot.w;
  const y = (value: number) => plot.y + (1 - share(value)) * plot.h;
  const band = (horizontal ? plot.h : plot.w) / Math.max(n, 1);
  const thick = band / (k + 0.7);
  const offset = (series: number, point: number) => point * band + thick * (0.35 + series);
  const points = chart.series.map((series) =>
    series.values.map((value, i) => ({ x: plot.x + at(i), y: y(value) })),
  );
  const marks: Box[] = chart.series.flatMap((series, s) =>
    series.values.map((value, i): Box => {
      if (pointed) {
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
  const space = labelSpace({ l: plot.x - 4, r: width, t: head, b: frame.h });
  for (const mark of marks) space.block(mark);
  if (pointed) for (const line of points) space.blockLine(line);

  const decide = (s: number, i: number): PointLabel | undefined => {
    const value = chart.series[s]?.values[i] as number;
    const { text, numberFormat: format } = valueLabel(value, bounds, chart.marks);
    const wide = room(text);
    const mark = marks[s * n + i] as Box;
    const place = (
      box: Box,
      position: NonNullable<PointLabel['position']>,
    ): PointLabel | undefined => (space.claim(box) ? { format, position } : undefined);
    const centre = (mark.l + mark.r) / 2;
    const around = (top: number): Box => ({
      l: centre - wide / 2,
      r: centre + wide / 2,
      t: top,
      b: top + 17,
    });
    const below = value < 0;
    if (pointed) {
      const point = points[s]?.[i] ?? { x: 0, y: 0 };
      const others = points.flatMap((row, other) =>
        row.filter((_, j) => j !== i || chart.series[other]?.values[j] !== value),
      );
      const rivals = others.filter((p) => !points[s]?.includes(p));
      for (const spot of pointSpots(point, wide, 17, others)) {
        if (!readsAsOwn(spot.box, point, rivals)) continue;
        const label = place(spot.box, spot.side);
        if (label !== undefined) return label;
      }
      // An area starts and ends on the axes, where a centred label would
      // cross them: move it inwards, as the web deck does.
      if (chart.chart !== 'area' || (i !== 0 && i !== n - 1)) return undefined;
      for (const rise of [0, 8, 16]) {
        const shift = (i === 0 ? 1 : -1) * (wide / 2 + 2);
        const l = point.x + shift - wide / 2;
        const box = { l, r: l + wide, t: point.y - 22 - rise, b: point.y - 6 - rise };
        if (readsAsOwn(box, point, rivals) && space.claim(box)) {
          const offset = { x: shift / frame.w, y: -rise / frame.h };
          return { format, position: 't', offset };
        }
      }
      return undefined;
    }
    // A label inside its own bar covers that bar and nothing else.
    const inside = (box: Box): PointLabel | undefined =>
      marks.some((other) => other !== mark && meets(box, other))
        ? undefined
        : { format, position: 'inEnd' };
    if (horizontal) {
      const middle = (mark.t + mark.b) / 2;
      const across = (l: number): Box => ({ l, r: l + wide, t: middle - 8, b: middle + 8 });
      const outside = across(below ? mark.l - 4 - wide : mark.r + 4);
      // Past the low end of the axis are the category names.
      const label = outside.l >= plot.x ? place(outside, 'outEnd') : undefined;
      if (label !== undefined) return label;
      return below && mark.r - mark.l >= wide + 8 && thick >= 16
        ? inside(across(mark.l + 4))
        : undefined;
    }
    const outside = around(below ? mark.b + 2 : mark.t - 19);
    const fits = outside.b <= (below ? plot.y + plot.h : frame.h);
    const label = fits ? place(outside, 'outEnd') : undefined;
    if (label !== undefined) return label;
    return below && thick >= wide && mark.b - mark.t >= 22
      ? inside(around(mark.b - 19))
      : undefined;
  };
  const placed = placeLabels(
    wantedLabels(
      chart.chart,
      chart.series.map((series) => series.values),
    ),
    space,
    decide,
    pointed ? chart.series : undefined,
  );
  const kept = chart.series.map((_, s) =>
    Array.from({ length: n }, (_, i) => placed[s]?.[i] ?? undefined),
  );
  const written = placed.flat().filter((label) => label !== undefined).length;
  return { ...plan, labels: kept, omitted: candidates - written, candidates };
}
