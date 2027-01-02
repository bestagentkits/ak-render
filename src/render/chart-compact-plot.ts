/**
 * Narrow drawings of what has to stay a plot: lines and areas, scatter and
 * treemap. Text is set for 360 units and only what has room is left on screen;
 * the rest answers to hover, focus and the data table.
 */

import {
  COMPACT_WIDTH,
  type CompactDrawing,
  rowHeading,
  SLIM_WIDTH,
  TEXT_LINE,
  TITLE_CHAR,
  wrapText,
} from './chart-compact.js';
import { type ChartHighlight, isNamed, toneClass } from './chart-highlight.js';
import { astray, reaches } from './chart-legibility.js';
import { annotationLayer } from './chart-overlays.js';
import {
  clampTo,
  type Frame,
  pointX,
  round,
  scaleX,
  scaleY,
  type TickBounds,
  tickValues,
} from './chart-scales.js';
import {
  boundedGridAndTicks,
  clipText,
  columns,
  MONO_WIDE,
  type NumberFormatter,
  numericXTicks,
  rectPath,
} from './chart-svg-parts.js';
import { squarify } from './chart-treemap-layout.js';
import type { ChartAnnotation, ChartMarker, ChartSeries } from './chart-types.js';
import { escapeText } from './escape.js';

// Overestimates of one character at the narrow sizes.
const CHAR = 8.4;
const VALUE_CHAR = 8.4;
/** The lead a figure of the usual narrow drawing has over every other point. */
const NARROW_LEAD = 5;
/** Height of the plot itself; titles and marker labels add to the drawing. */
const LINE_PLOT = 180;
const SCATTER_PLOT = 250;
const CATEGORY_CHARS = 10;
/**
 * The x labels' baseline below the plot. The lowest y tick hangs a few units
 * under the plot, and a first category centred on the axis reaches across to it.
 */
const X_LABEL_DROP = 24;

export interface PlotOptions {
  bounds: TickBounds;
  tick: NumberFormatter;
  x?: string | undefined;
  y?: string | undefined;
  markers?: readonly ChartMarker[];
  annotations?: readonly ChartAnnotation[];
  highlight?: ChartHighlight | undefined;
  /** Width of the drawing, when not the usual one. */
  width?: number | undefined;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const meets = (a: Box, b: Box): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The plot's left and right edges, which every x position follows from. */
function sides(options: PlotOptions, right: number): Frame {
  const ticks = tickValues(options.bounds).map((value) => options.tick(value).length);
  const left = Math.ceil(Math.max(1, ...ticks) * CHAR) + 10;
  return { width: options.width ?? COMPACT_WIDTH, height: 0, top: 0, right, bottom: 0, left };
}

interface Layout {
  frame: Frame;
  /** The y title and the marker labels, stacked above the plot. */
  head: string;
  /** The x title under the plot, and the marker rules across it. */
  foot: string;
  rules: string;
}

/**
 * Titles and marker labels are wrapped onto lines of their own, so none is cut
 * off or lies over a tick or a figure. A marker's line names where it stands.
 */
function layout(
  options: PlotOptions,
  edges: Frame,
  plot: number,
  xAt: (x: string | number) => number | undefined,
  xName: (x: string | number) => string,
): Layout {
  const across = edges.width;
  const yTitle = options.y ? wrapText(options.y, across) : [];
  const xTitle = options.x ? wrapText(options.x, across) : [];
  const markers = (options.markers ?? []).flatMap((marker) => {
    const x = xAt(marker.x);
    const text = `${marker.label} · ${xName(marker.x)}`;
    return x === undefined ? [] : [{ x, lines: wrapText(text, across) }];
  });
  const headings = [
    ...yTitle.map((text) => ({ text, kind: 'ak-chart-axis-title' })),
    ...markers.flatMap((marker) =>
      marker.lines.map((text) => ({ text, kind: 'ak-chart-marker-label' })),
    ),
  ];
  // Under the headings, room for the figure above the highest point.
  const top = headings.length === 0 ? 20 : headings.length * TEXT_LINE + 24;
  const bottom = X_LABEL_DROP + 10 + xTitle.length * TEXT_LINE;
  const frame = { ...edges, top, bottom, height: top + plot + bottom };
  const centre = frame.left + (frame.width - frame.left - frame.right) / 2;
  return {
    frame,
    head: headings
      .map(
        (line, index) =>
          `<text class="${line.kind}" x="0" y="${14 + index * TEXT_LINE}" text-anchor="start">${escapeText(line.text)}</text>`,
      )
      .join(''),
    foot: xTitle
      .map(
        (text, index) =>
          `<text class="ak-chart-axis-title" x="${within(centre, text.length * TITLE_CHAR, across)}" y="${
            frame.height - 6 - (xTitle.length - 1 - index) * TEXT_LINE
          }" text-anchor="middle">${escapeText(text)}</text>`,
      )
      .join(''),
    rules: markers
      .map(
        (marker) =>
          `<line class="ak-chart-marker-rule" x1="${marker.x}" y1="${frame.top}" x2="${marker.x}" y2="${frame.height - frame.bottom}"/>`,
      )
      .join(''),
  };
}

/** A label centred on `x`, moved in from the edges of the drawing. */
const within = (x: number, width: number, across: number, from = 0): number =>
  round(Math.min(Math.max(x, from + width / 2), across - width / 2));

/** Category labels from the first to the last, skipping those with no room. */
function categories(labels: readonly string[], frame: Frame): string {
  const placed = labels.map((label, index) => {
    const text = clipText(label, CATEGORY_CHARS);
    const width = columns(text) * CHAR;
    const x = within(pointX(index, labels.length, frame), width, frame.width);
    return { text, x, left: x - width / 2, right: x + width / 2 };
  });
  const kept: typeof placed = [];
  for (const item of placed) {
    if (kept.length === 0 || item.left >= (kept.at(-1)?.right ?? 0) + 6) kept.push(item);
  }
  const last = placed.at(-1);
  if (last !== undefined && kept.at(-1) !== last) {
    while (kept.length > 1 && (kept.at(-1)?.right ?? 0) + 6 > last.left) kept.pop();
    kept.push(last);
  }
  return kept
    .map(
      (item) =>
        `<text class="ak-chart-label" x="${item.x}" y="${frame.height - frame.bottom + X_LABEL_DROP}" text-anchor="middle">${escapeText(item.text)}</text>`,
    )
    .join('');
}

interface Mark {
  cx: number;
  cy: number;
  text: string;
  title: string;
  tone: string;
}

/**
 * Points with their figures. A figure is left on screen when it fits above or
 * below its point clear of every point and figure already there, and stands
 * plainly nearest its own point; `first` names the marks that get the room
 * before the others. The slim drawing sets its points so close that it asks for
 * more of a lead, even over a point drawn on the same spot.
 */
function points(marks: readonly Mark[], first: readonly number[], frame: Frame): string {
  const taken: Box[] = marks.map((mark) => ({
    left: mark.cx - 5,
    right: mark.cx + 5,
    top: mark.cy - 5,
    bottom: mark.cy + 5,
  }));
  const labels: ({ x: number; y: number } | undefined)[] = [];
  const spot = (mark: Mark) => ({ x: mark.cx, y: mark.cy });
  const slim = frame.width === SLIM_WIDTH;
  const others = (own: Mark) =>
    marks
      .filter((mark) => (slim ? mark !== own : mark.cx !== own.cx || mark.cy !== own.cy))
      .map(spot);
  const order = [...new Set([...first, ...marks.map((_, index) => index)])];
  for (const index of order) {
    const mark = marks[index];
    if (mark === undefined) continue;
    // Points on one spot that say one thing share one figure, as on a sheet.
    const said = marks.some(
      (other, at) =>
        labels[at] !== undefined &&
        other.cx === mark.cx &&
        other.cy === mark.cy &&
        other.text === mark.text,
    );
    if (said) continue;
    const width = mark.text.length * VALUE_CHAR;
    const x = within(mark.cx, width, frame.width, frame.left);
    for (const y of [mark.cy - 10, mark.cy + 20]) {
      const box = { left: x - width / 2, right: x + width / 2, top: y - 11, bottom: y + 3 };
      const inside = box.top >= 0 && box.bottom <= frame.height - frame.bottom + 4;
      if (!inside || taken.some((other) => meets(box, other))) continue;
      // The figure's middle stands about four units above its baseline.
      const lead = slim ? undefined : NARROW_LEAD;
      const rivals = others(mark);
      if (astray(x, y - 4, spot(mark), rivals, lead) || reaches(box, spot(mark), rivals)) continue;
      taken.push(box);
      labels[index] = { x, y: round(y) };
      break;
    }
  }
  return marks
    .map((mark, index) => {
      const shown = labels[index];
      const fallback = within(mark.cx, mark.text.length * VALUE_CHAR, frame.width, frame.left);
      const x = shown?.x ?? fallback;
      const y = shown?.y ?? round(mark.cy - 10);
      return `<circle class="ak-chart-point ${mark.tone}" tabindex="0" cx="${mark.cx}" cy="${mark.cy}" r="4"><title>${escapeText(
        mark.title,
      )}</title></circle><text class="ak-chart-value${shown === undefined ? '' : ' ak-chart-value--shown'} ak-chart-value--halo" x="${x}" y="${y}" text-anchor="middle" aria-hidden="true">${escapeText(mark.text)}</text>`;
    })
    .join('');
}

function notes(
  options: PlotOptions,
  frame: Frame,
  xAt: (x: string | number) => number | undefined,
): string {
  const plot = {
    top: frame.top,
    bottom: frame.height - frame.bottom,
    right: frame.width - frame.right,
    xAt,
    yAt: (y: number) => scaleY(clampTo(y, options.bounds), options.bounds, frame),
  };
  return annotationLayer(options.annotations ?? [], plot);
}

export function compactLines(
  labels: readonly string[],
  series: readonly ChartSeries[],
  area: boolean,
  options: PlotOptions & {
    format: NumberFormatter;
    title: (label: string, series: ChartSeries, index: number) => string;
  },
): CompactDrawing {
  const edges = sides(options, 8);
  const count = Math.max(labels.length, ...series.map((entry) => entry.values.length), 1);
  const xAt = (x: string | number) => {
    const index = labels.indexOf(String(x));
    return index < 0 ? undefined : pointX(index, count, edges);
  };
  const { frame, head, foot, rules } = layout(options, edges, LINE_PLOT, xAt, String);
  const base = scaleY(clampTo(0, options.bounds), options.bounds, frame);
  const paths: string[] = [];
  const marks: Mark[] = [];
  const first: number[] = [];
  series.forEach((entry, position) => {
    const tone = toneClass(options.highlight, position);
    const start = marks.length;
    entry.values.forEach((value, index) => {
      marks.push({
        cx: pointX(index, entry.values.length, frame),
        cy: scaleY(clampTo(value, options.bounds), options.bounds, frame),
        text: options.format(value),
        title: options.title(labels[Math.min(index, labels.length - 1)] ?? '', entry, index),
        tone: toneClass(options.highlight, position, index),
      });
    });
    const own = marks.slice(start);
    if (own.length === 0) return;
    const path = own.map((mark, index) => `${index ? 'L' : 'M'}${mark.cx},${mark.cy}`).join(' ');
    if (area) {
      paths.push(
        `<path class="ak-chart-area ${tone}" d="${path} L${own.at(-1)?.cx},${base} L${own[0]?.cx},${base} Z"/>`,
      );
    }
    paths.push(`<path class="ak-chart-line ${tone}" d="${path}"/>`);
    // The ends, then the extremes: what a reader looks for first.
    const high = entry.values.indexOf(Math.max(...entry.values));
    const low = entry.values.indexOf(Math.min(...entry.values));
    first.push(...[own.length - 1, 0, high, low].map((index) => start + index));
  });
  return {
    body: `${boundedGridAndTicks(options.bounds, frame, options.tick)}${categories(labels, frame)}${paths.join(
      '',
    )}${rules}${points(marks, first, frame)}${head}${foot}${notes(options, frame, xAt)}`,
    viewBox: { width: frame.width, height: frame.height },
  };
}

export interface CompactDot {
  x: number;
  y: number;
  series: number;
  figure: string;
  title: string;
}

export function compactScatter(
  dots: readonly CompactDot[],
  xBounds: TickBounds,
  xTick: NumberFormatter,
  options: PlotOptions,
): CompactDrawing {
  const all = tickValues(xBounds);
  const widest = Math.max(1, ...all.map((value) => xTick(value).length)) * CHAR;
  const edges = sides(options, Math.ceil(widest / 2));
  const xAt = (x: string | number) =>
    typeof x === 'number' ? scaleX(clampTo(x, xBounds), xBounds, edges) : undefined;
  const { frame, head, foot, rules } = layout(options, edges, SCATTER_PLOT, xAt, (x) =>
    typeof x === 'number' ? xTick(x) : x,
  );
  // Every `every`th tick, so their labels never touch.
  const room = (frame.width - frame.left - frame.right) / Math.max(1, all.length - 1);
  const every = Math.max(1, Math.ceil((widest + 8) / room));
  const marks = dots.map((dot) => ({
    cx: scaleX(clampTo(dot.x, xBounds), xBounds, frame),
    cy: scaleY(clampTo(dot.y, options.bounds), options.bounds, frame),
    text: dot.figure,
    title: dot.title,
    tone: toneClass(options.highlight, dot.series),
  }));
  return {
    body: `${boundedGridAndTicks(options.bounds, frame, options.tick)}${numericXTicks(
      xBounds,
      frame,
      xTick,
      all.filter((_, index) => index % every === 0),
      X_LABEL_DROP,
    )}${rules}${points(marks, [], frame)}${head}${foot}${notes(options, frame, xAt)}`,
    viewBox: { width: frame.width, height: frame.height },
  };
}

export interface CompactSlice {
  label: string;
  value: number;
  figure: string;
  title: string;
  /** The cell's colour class. */
  tone: string;
}

const TREE_HEIGHT = 300;
const KEY_ROW = 22;

/** A squarer treemap; a cell too small for its text is named in a key below. */
export function compactTreemap(
  slices: readonly CompactSlice[],
  width = COMPACT_WIDTH,
): CompactDrawing {
  const rects = squarify(
    slices.map((slice) => slice.value),
    { x: 0, y: 0, width, height: TREE_HEIGHT },
  );
  const cells: string[] = [];
  const keys: string[] = [];
  rects.forEach((rect, index) => {
    const slice = slices[index] as CompactSlice;
    const tone = slice.tone;
    const across = (text: string) => columns(text.normalize('NFC'), MONO_WIDE) * CHAR;
    const fits =
      rect.height >= 46 && rect.width - 14 >= Math.max(across(slice.label), across(slice.figure));
    if (slice.value > 0) {
      cells.push(
        `<path class="ak-chart-cell ${tone}" tabindex="0" d="${rectPath(
          rect.x + 1.5,
          rect.y + 1.5,
          Math.max(0, rect.width - 3),
          Math.max(0, rect.height - 3),
        )}"><title>${escapeText(slice.title)}</title></path>`,
      );
    }
    if (fits) {
      cells.push(
        `<text class="ak-chart-cell-label" x="${round(rect.x + 8)}" y="${round(rect.y + 21)}">${escapeText(slice.label)}</text><text class="ak-chart-cell-value" x="${round(rect.x + 8)}" y="${round(rect.y + 39)}">${escapeText(slice.figure)}</text>`,
      );
      return;
    }
    const y = TREE_HEIGHT + 8 + keys.length * KEY_ROW;
    keys.push(
      `<rect class="ak-chart-dot ${tone}" x="0" y="${y + 5}" width="9" height="9" rx="2"/><g transform="translate(16 0)">${rowHeading(
        slice.label,
        slice.figure,
        y,
        width - 16,
        isNamed(tone),
      )}</g>`,
    );
  });
  return {
    body: `${cells.join('')}${keys.join('')}`,
    viewBox: {
      width,
      height: TREE_HEIGHT + (keys.length === 0 ? 0 : 8 + keys.length * KEY_ROW),
    },
  };
}
