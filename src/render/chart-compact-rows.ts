/**
 * Narrow drawings laid out as rows: bar, progress, histogram and stacked bar.
 * A column chart turned on its side gives every category its own line, so no
 * label or figure can collide however many there are or how long they read.
 */

import {
  COMPACT_WIDTH,
  type CompactDrawing,
  markerLines,
  rowHeading,
  STACK_ROW,
} from './chart-compact.js';
import { isNamed, textClass } from './chart-highlight.js';
import { clampTo, round, type TickBounds } from './chart-scales.js';
import { rectPath } from './chart-svg-parts.js';
import type { ChartAnnotation, ChartMarker } from './chart-types.js';
import { escapeText } from './escape.js';

/** Past this many bars the rows run too long to beat the wide drawing. */
export const COMPACT_MAX_BARS = 60;
// An overestimate of one mono character at the narrow label size.
const FIGURE_CHAR = 8.4;
const BAR = 16;
const BAR_ROW = 22;
const KEY_ROW = 18;

export interface RowMark {
  from: number;
  to: number;
  /** The class that colours the bar. */
  tone: string;
  figure: string;
  title: string;
}

export interface CompactRow {
  label: string;
  /** Whether the highlight names this row's category. */
  named?: boolean;
  marks: readonly RowMark[];
}

export interface RowOverlays {
  markers: readonly ChartMarker[];
  annotations: readonly ChartAnnotation[];
  /** The category each row stands for, as overlays address it. */
  categories: readonly string[];
}

const NO_OVERLAYS: RowOverlays = { markers: [], annotations: [], categories: [] };

function scale(bounds: TickBounds, width: number): (value: number) => number {
  const span = bounds.max - bounds.min;
  return (value) => (span > 0 ? round(((clampTo(value, bounds) - bounds.min) / span) * width) : 0);
}

function bar(mark: RowMark, xAt: (value: number) => number, y: number, bounds: TickBounds): string {
  const start = xAt(mark.from);
  const end = xAt(mark.to);
  const zero =
    bounds.min < 0
      ? `<line class="ak-chart-axis" x1="${xAt(0)}" y1="${y - 3}" x2="${xAt(0)}" y2="${y + BAR + 3}"/>`
      : '';
  return `<path class="ak-chart-bar ${mark.tone}" tabindex="0" d="${rectPath(
    Math.min(start, end),
    y,
    Math.max(1, Math.abs(end - start)),
    BAR,
  )}"><title>${escapeText(mark.title)}</title></path>${zero}`;
}

/** The numbered annotations, each at its value on the bar of its row. */
function notes(
  overlays: RowOverlays,
  tops: readonly number[],
  xAt: (value: number) => number,
  width: number,
): string {
  return overlays.annotations
    .map((note, number) => {
      const top = tops[overlays.categories.indexOf(String(note.x))];
      if (top === undefined) return '';
      const x = Math.min(width - 10, Math.max(10, xAt(note.y)));
      const y = top + 29;
      return `<g class="ak-chart-note"><circle class="ak-chart-note-dot" cx="${x}" cy="${y}" r="10"/><text class="ak-chart-note-number" x="${x}" y="${y + 4}" text-anchor="middle">${number + 1}</text></g>`;
    })
    .join('');
}

/**
 * One row per category. A lone bar has its figure beside the label; several
 * share the label and each carries its own figure. A marker has a line under
 * its row's label; an annotation keeps its number at its value on the shared scale.
 */
export function compactRows(
  rows: readonly CompactRow[],
  bounds: TickBounds,
  overlays: RowOverlays = NO_OVERLAYS,
  across = COMPACT_WIDTH,
): CompactDrawing {
  const several = rows.some((row) => row.marks.length > 1);
  const figureRoom = several
    ? Math.ceil(
        Math.max(...rows.flatMap((row) => row.marks.map((mark) => mark.figure.length))) *
          FIGURE_CHAR,
      ) + 8
    : 0;
  const width = across - figureRoom;
  const xAt = scale(bounds, width);
  const tops: number[] = [];
  let height = 0;
  const body = rows.map((row, index) => {
    const marked = markerLines(overlays.markers, overlays.categories[index], height, across);
    const figureAtEnd = several ? '' : (row.marks[0]?.figure ?? '');
    const heading = rowHeading(row.label, figureAtEnd, height, across, row.named);
    // The bars and what sits on them move down past the marker lines.
    const y = height + marked.height;
    tops.push(y);
    height = y + (several ? 27 + row.marks.length * BAR_ROW : STACK_ROW);
    const bars = row.marks.map((mark, position) => {
      const top = y + 21 + position * BAR_ROW;
      const figure = several
        ? `<text class="${textClass('ak-chart-label', isNamed(mark.tone))}" x="${across}" y="${top + 13}" text-anchor="end">${escapeText(mark.figure)}</text>`
        : '';
      return `<rect class="ak-chart-track" x="0" y="${top}" width="${width}" height="${BAR}" rx="3"/>${bar(
        mark,
        xAt,
        top,
        bounds,
      )}${figure}`;
    });
    return `${heading}${marked.body}${bars.join('')}`;
  });
  return {
    body: `${body.join('')}${notes(overlays, tops, xAt, width)}`,
    viewBox: { width: across, height: Math.max(STACK_ROW, height) },
  };
}

/** One outline round every segment of a stack, from its first edge to its last. */
function stackFrame(
  segments: readonly RowMark[],
  xAt: (value: number) => number,
  y: number,
): string {
  if (segments.length === 0) return '';
  const edges = segments.flatMap((mark) => [xAt(mark.from), xAt(mark.to)]);
  const left = Math.min(...edges);
  return `<rect class="ak-chart-frame" x="${left}" y="${y}" width="${round(Math.max(1, Math.max(...edges) - left))}" height="${BAR}"/>`;
}

export interface StackedRow {
  label: string;
  /** Whether the highlight names this row's category. */
  named?: boolean;
  total: string;
  segments: readonly RowMark[];
}

/**
 * One stacked bar per category, with every series' figure written under it
 * beside a dot in its colour: a slice is often too narrow to hold its own.
 */
export function compactStacked(
  rows: readonly StackedRow[],
  bounds: TickBounds,
  overlays: RowOverlays = NO_OVERLAYS,
  width = COMPACT_WIDTH,
): CompactDrawing {
  const xAt = scale(bounds, width);
  const tops: number[] = [];
  let height = 0;
  const body = rows.map((row, index) => {
    const marked = markerLines(overlays.markers, overlays.categories[index], height, width);
    const heading = rowHeading(row.label, row.total, height, width, row.named);
    const y = height + marked.height;
    tops.push(y);
    let x = 0;
    let line = y + 53;
    const keys = row.segments.map((mark) => {
      const room = 14 + Math.ceil(mark.figure.length * FIGURE_CHAR);
      if (x > 0 && x + room > width) {
        x = 0;
        line += KEY_ROW;
      }
      const key = `<rect class="ak-chart-dot ${mark.tone}" x="${x}" y="${line - 9}" width="9" height="9" rx="2"/><text class="${textClass('ak-chart-label', isNamed(mark.tone))}" x="${x + 14}" y="${line}" text-anchor="start">${escapeText(mark.figure)}</text>`;
      x += room + 12;
      return key;
    });
    height = line + 13;
    const drawn = row.segments.filter((mark) => mark.from !== mark.to);
    return `${heading}${marked.body}<rect class="ak-chart-track" x="0" y="${y + 21}" width="${width}" height="${BAR}" rx="3"/>${drawn
      .map((mark) => bar(mark, xAt, y + 21, bounds))
      .join('')}${row.named ? stackFrame(drawn, xAt, y + 21) : ''}${keys.join('')}`;
  });
  return {
    body: `${body.join('')}${notes(overlays, tops, xAt, width)}`,
    viewBox: { width, height: Math.max(STACK_ROW, height) },
  };
}
