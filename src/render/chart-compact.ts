/**
 * Narrow drawings. Scaled into a phone or a two-column card, the 800-unit
 * drawing either scrolls its values out of sight or prints them too small to
 * read, so these lay the same figures out 360 units wide. The stylesheet shows
 * one of the two by the width of the figure. This module holds funnel,
 * waterfall and heatmap; bars and rows are in `chart-compact-rows.ts`, plots
 * and treemaps in `chart-compact-plot.ts`. None of them may define an `id`: a
 * reference into a hidden drawing paints nothing.
 */

import { graphemeBoundaries, snapOffset } from '../graphemes.js';
import { isNamed, textClass } from './chart-highlight.js';
import { clampTo, round, type TickBounds } from './chart-scales.js';
import { clipText, rectPath, textValueLabel } from './chart-svg-parts.js';
import type { ChartAnnotation, ChartMarker, KindRender } from './chart-types.js';
import { escapeText } from './escape.js';

export type CompactDrawing = NonNullable<KindRender['compact']>;

export const COMPACT_WIDTH = 360;
/** The narrow drawing of a chart in a column too narrow for 360 units. */
export const SLIM_WIDTH = 220;
// Advance widths that overestimate the label faces, so a clipped label fits.
const ROW_CHAR = 7.4;
const TICK_CHAR = 8;
/** Label line plus bar, for the kinds that stack the two. */
export const STACK_ROW = 46;

function charsIn(width: number, advance: number): number {
  return Math.max(3, Math.floor(width / advance));
}

/** Line step of the wrapped axis titles and marker labels. */
export const TEXT_LINE = 18;
// Overestimates of one uppercase mono character of a title or marker label.
export const TITLE_CHAR = 9;

/** A text that must stay whole, broken at its spaces into lines that fit. */
export function wrapText(text: string, width = COMPACT_WIDTH, advance = TITLE_CHAR): string[] {
  const max = charsIn(width, advance);
  const lines: string[] = [];
  for (const word of text.normalize('NFC').split(/\s+/u).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= max) {
      lines[lines.length - 1] = `${last} ${word}`;
      continue;
    }
    // A word longer than a line is cut across lines, between whole graphemes.
    const cuts = graphemeBoundaries(word);
    for (let at = 0; at < word.length; ) {
      let end = snapOffset(cuts, at + max);
      // One grapheme longer than a line keeps a line to itself.
      if (end <= at) end = snapOffset(cuts, at + 1, true);
      lines.push(word.slice(at, end));
      at = end;
    }
  }
  return lines;
}

/** The markers of one category on lines of their own, under the row's heading. */
export function markerLines(
  markers: readonly ChartMarker[],
  category: string | undefined,
  y: number,
  width = COMPACT_WIDTH,
): { body: string; height: number } {
  const lines = markers
    .filter((marker) => String(marker.x) === category)
    .flatMap((marker) => wrapText(marker.label, width));
  return {
    body: lines
      .map(
        (line, index) =>
          `<text class="ak-chart-marker-label" x="0" y="${y + 14 + (index + 1) * TEXT_LINE}" text-anchor="start">${escapeText(line)}</text>`,
      )
      .join(''),
    height: lines.length * TEXT_LINE,
  };
}

/** One line per row: the label at the left, its figure at the right. */
export function rowHeading(
  label: string,
  figure: string,
  y: number,
  width = COMPACT_WIDTH,
  named = false,
): string {
  const room = width - figure.length * TICK_CHAR - 12;
  // A bold label is a little wider, so it is clipped a little sooner.
  const advance = named ? ROW_CHAR * 1.08 : ROW_CHAR;
  return `<text class="${textClass('ak-chart-label ak-chart-label--row', named)}" x="0" y="${y + 14}" text-anchor="start">${escapeText(
    clipText(label, charsIn(room, advance)),
  )}</text><text class="${textClass('ak-chart-label', named)}" x="${width}" y="${y + 14}" text-anchor="end">${escapeText(figure)}</text>`;
}

export interface CompactStage {
  label: string;
  value: number;
  figure: string;
  title: string;
  /** The bar's colour class. */
  tone: string;
}

export function compactFunnel(
  stages: readonly CompactStage[],
  max: number,
  across = COMPACT_WIDTH,
): CompactDrawing {
  const body = stages
    .map((stage, index) => {
      const y = index * STACK_ROW;
      const width = max <= 0 ? 0 : Math.max(2, (across * Math.max(0, stage.value)) / max);
      return `${rowHeading(stage.label, stage.figure, y, across, isNamed(stage.tone))}<rect class="ak-chart-bar ${stage.tone}" tabindex="0" x="${round(
        (across - width) / 2,
      )}" y="${y + 20}" width="${round(width)}" height="18" rx="4"><title>${escapeText(stage.title)}</title></rect>`;
    })
    .join('');
  return {
    body,
    viewBox: { width: across, height: Math.max(1, stages.length) * STACK_ROW },
  };
}

export interface CompactStep {
  label: string;
  from: number;
  to: number;
  tone: string;
  figure: string;
  title: string;
}

/**
 * A waterfall turned on its side: every step is a row, and its bar floats on
 * one horizontal scale shared by all rows. A marker has a line under its step's
 * label; an annotation keeps its number at its value on that scale.
 */
export function compactWaterfall(
  steps: readonly CompactStep[],
  bounds: TickBounds,
  markers: readonly ChartMarker[],
  annotations: readonly ChartAnnotation[],
  categories: readonly string[],
  width = COMPACT_WIDTH,
): CompactDrawing {
  const span = bounds.max - bounds.min;
  const xAt = (value: number) =>
    span > 0 ? round(((clampTo(value, bounds) - bounds.min) / span) * width) : 0;
  const tops: number[] = [];
  let height = 0;
  const rows = steps.map((step, index) => {
    const marked = markerLines(markers, categories[index], height, width);
    const heading = rowHeading(step.label, step.figure, height, width);
    // The bar and what sits on it move down past the marker lines.
    const y = height + marked.height;
    tops.push(y);
    height = y + STACK_ROW;
    const start = xAt(step.from);
    const end = xAt(step.to);
    const zero =
      bounds.min < 0
        ? `<line class="ak-chart-axis" x1="${xAt(0)}" y1="${y + 18}" x2="${xAt(0)}" y2="${y + 40}"/>`
        : '';
    return `<rect class="ak-chart-track" x="0" y="${y + 21}" width="${width}" height="16" rx="3"/>${heading}${marked.body}<path class="ak-chart-bar ${step.tone}" tabindex="0" d="${rectPath(
      Math.min(start, end),
      y + 21,
      Math.max(1, Math.abs(end - start)),
      16,
    )}"><title>${escapeText(step.title)}</title></path>${zero}`;
  });
  const notes = annotations.map((note, number) => {
    const index = categories.indexOf(String(note.x));
    if (index < 0) return '';
    const x = Math.min(width - 10, Math.max(10, xAt(note.y)));
    const y = (tops[index] ?? 0) + 29;
    return `<g class="ak-chart-note"><circle class="ak-chart-note-dot" cx="${x}" cy="${y}" r="10"/><text class="ak-chart-note-number" x="${x}" y="${y + 4}" text-anchor="middle">${number + 1}</text></g>`;
  });
  return {
    body: `${rows.join('')}${notes.join('')}`,
    viewBox: { width, height: Math.max(STACK_ROW, height) },
  };
}

export interface CompactCell {
  row: number;
  column: number;
  /** The quantized intensity class. */
  step: number;
  figure: string;
  title: string;
}

const HEAT_ROW = 32;

export function compactHeatmap(
  rowLabels: readonly string[],
  columnLabels: readonly string[],
  cells: readonly CompactCell[],
  width = COMPACT_WIDTH,
): CompactDrawing {
  // The row labels take what they need, up to a little over a quarter.
  const longest = Math.max(0, ...rowLabels.map((label) => label.length));
  const most = Math.round((width * 100) / COMPACT_WIDTH);
  const left = Math.min(most, Math.max(36, Math.ceil(longest * ROW_CHAR) + 10));
  const columns = Math.max(columnLabels.length, 1);
  const across = width - left;
  const widest = Math.min(8, Math.max(1, ...columnLabels.map((label) => label.length)));
  // Every `every`th column is labelled. The last labelled one is centred under a
  // column that may be narrower than it, so the grid gives up enough of the
  // right edge to keep that label whole.
  const cellFor = (every: number): number => {
    const last = columns - 1 - ((columns - 1) % every);
    const half = (Math.min(columnLabels[last]?.length ?? 0, widest) * TICK_CHAR) / 2;
    const share = (last + 0.5) / columns;
    return (across - Math.max(0, (half - across * (1 - share)) / share)) / columns;
  };
  // Every column label that has room: a long one takes the space of several cells.
  let every = 1;
  while (every < columns && every * cellFor(every) < widest * TICK_CHAR + 4) every += 1;
  const cellWidth = cellFor(every);
  const filled = new Set(cells.map((cell) => `${cell.row}:${cell.column}`));
  const parts: string[] = [];
  const box = (row: number, column: number) =>
    `x="${round(left + column * cellWidth + 1)}" y="${row * HEAT_ROW + 1}" width="${round(
      Math.max(1, cellWidth - 2),
    )}" height="${HEAT_ROW - 2}" rx="3"`;
  rowLabels.forEach((label, row) => {
    for (let column = 0; column < columnLabels.length; column += 1) {
      if (!filled.has(`${row}:${column}`)) {
        parts.push(`<rect class="ak-chart-track" ${box(row, column)}/>`);
      }
    }
    parts.push(
      `<text class="ak-chart-label ak-chart-label--row" x="${left - 8}" y="${
        row * HEAT_ROW + HEAT_ROW / 2 + 5
      }" text-anchor="end">${escapeText(clipText(label, charsIn(left - 8, ROW_CHAR)))}</text>`,
    );
  });
  for (const cell of cells) {
    parts.push(
      `<rect class="ak-chart-heat ak-chart-h${cell.step}" tabindex="0" ${box(cell.row, cell.column)}><title>${escapeText(
        cell.title,
      )}</title></rect>`,
      textValueLabel(
        left + cell.column * cellWidth + cellWidth / 2,
        cell.row * HEAT_ROW + HEAT_ROW / 2 + 5,
        cell.figure,
        true,
      ),
    );
  }
  const axis = Math.max(1, rowLabels.length) * HEAT_ROW;
  columnLabels.forEach((label, column) => {
    if (column % every !== 0) return;
    parts.push(
      `<text class="ak-chart-label" x="${round(left + column * cellWidth + cellWidth / 2)}" y="${
        axis + 18
      }" text-anchor="middle">${escapeText(clipText(label, charsIn(cellWidth * every - 4, TICK_CHAR)))}</text>`,
    );
  });
  return { body: parts.join(''), viewBox: { width, height: axis + 28 } };
}
