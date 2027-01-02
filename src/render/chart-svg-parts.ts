/**
 * SVG fragments every chart kind shares: gridlines and ticks, category
 * labels, hover value labels and axis titles. Colour never appears here;
 * shapes carry classes and the stylesheet maps them onto tokens.
 */

import { type NumberMarks, withMarks } from '../data/number-marks.js';
import { graphemeBoundaries, snapOffset } from '../graphemes.js';
import {
  clampTo,
  type Frame,
  formatNumber,
  round,
  scaleX,
  scaleY,
  type TickBounds,
  tickValues,
} from './chart-scales.js';
import type { ChartSeries, KindRender } from './chart-types.js';
import { escapeText } from './escape.js';

export type NumberFormatter = (value: number) => string;

/** Han, kana, Hangul and full-width forms, which are about as wide as their type size. */
const WIDE_CHARACTER =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/gu;

/** How many of a text's characters are wide. */
export const wideCount = (text: string): number => text.match(WIDE_CHARACTER)?.length ?? 0;

/** The advance of one mono character, in ems. */
export const ADVANCE = 0.6;
/** The mono characters a wide one takes the room of: it is an em. */
export const MONO_WIDE = 1 / ADVANCE;

/**
 * The room a text takes, in narrow characters. The rows of a narrow drawing
 * are lettered in a proportional face, where a wide character takes two.
 */
export const columns = (text: string, wide = 2): number =>
  text.length + wideCount(text) * (wide - 1);

/** Horizontal gridlines with value ticks; the zero line reads as the axis. */
export function gridAndTicks(
  bounds: TickBounds,
  frame: Frame,
  format: NumberFormatter = formatNumber,
): string {
  const parts: string[] = [];
  const steps = Math.round((bounds.max - bounds.min) / bounds.step);
  for (let index = 0; index <= steps; index += 1) {
    const value = round(bounds.min + bounds.step * index);
    const y = scaleY(value, bounds, frame);
    parts.push(
      `<line class="${value === 0 ? 'ak-chart-axis' : 'ak-chart-grid'}" x1="${frame.left}" y1="${y}" x2="${
        frame.width - frame.right
      }" y2="${y}"/>`,
    );
    parts.push(
      `<text class="ak-chart-label" x="${frame.left - 8}" y="${round(y + 4)}" text-anchor="end">${escapeText(
        format(value),
      )}</text>`,
    );
  }
  return parts.join('');
}

/**
 * Gridlines for an encoded axis whose author bounds need not land on a step:
 * ticks stop at the last step inside the bounds, and the plot floor is drawn
 * as the axis when zero is outside the range.
 */
export function boundedGridAndTicks(
  bounds: TickBounds,
  frame: Frame,
  format: NumberFormatter,
): string {
  const ticks = tickValues(bounds);
  const hasZero = ticks.includes(0);
  return ticks
    .map((value, index) => {
      const y = scaleY(value, bounds, frame);
      const axis = value === 0 || (!hasZero && index === 0);
      return `<line class="${axis ? 'ak-chart-axis' : 'ak-chart-grid'}" x1="${frame.left}" y1="${y}" x2="${
        frame.width - frame.right
      }" y2="${y}"/><text class="ak-chart-label" x="${frame.left - 8}" y="${round(y + 4)}" text-anchor="end">${escapeText(
        format(value),
      )}</text>`;
    })
    .join('');
}

/** Vertical gridlines and tick labels for a numeric x axis. */
export function numericXTicks(
  bounds: TickBounds,
  frame: Frame,
  format: NumberFormatter,
  ticks: readonly number[] = tickValues(bounds),
  drop = 20,
): string {
  return ticks
    .map((value) => {
      const x = scaleX(value, bounds, frame);
      return `<line class="ak-chart-grid" x1="${x}" y1="${frame.top}" x2="${x}" y2="${
        frame.height - frame.bottom
      }"/><text class="ak-chart-label" x="${x}" y="${frame.height - frame.bottom + drop}" text-anchor="middle">${escapeText(
        format(value),
      )}</text>`;
    })
    .join('');
}

/**
 * At most about eight evenly spaced label positions. The first and the last
 * category are always labelled, so a series never reads as ending early; when
 * the last would crowd the previous kept label, that one gives way.
 */
export function thinnedLabelIndexes(count: number): number[] {
  const step = Math.max(1, Math.ceil(count / 8));
  const indexes: number[] = [];
  for (let index = 0; index < count; index += step) indexes.push(index);
  const last = count - 1;
  const previous = indexes.at(-1);
  if (previous !== undefined && previous !== last) {
    if (indexes.length > 1 && last - previous < step) indexes.pop();
    indexes.push(last);
  }
  return indexes;
}

// Width of one tick character of the mono label face, in viewBox units.
const LABEL_ADVANCE = 6.3;

/**
 * How many characters the labels of a pair that would run into each other may
 * keep; the shorter one keeps what it needs. Labels that reach no neighbour
 * are not listed and stay whole. The data table holds them all.
 */
function labelRooms(
  labels: readonly string[],
  shown: readonly number[],
  position: (index: number) => number,
  width: number,
): ReadonlyMap<number, number> {
  const rooms = new Map<number, number>();
  // Decomposed text counts each mark; a reader sees one letter.
  const length = (index: number) =>
    rooms.get(index) ?? columns((labels[index] ?? '').normalize('NFC'), MONO_WIDE);
  for (let at = 1; at < shown.length; at += 1) {
    const [before, after] = [shown[at - 1] as number, shown[at] as number];
    const gap = position(after) - position(before);
    const [first, second] = [length(before), length(after)];
    if (((first + second) / 2) * LABEL_ADVANCE <= gap) continue;
    const both = Math.floor((2 * (gap - 8)) / LABEL_ADVANCE);
    const half = Math.floor(both / 2);
    for (const [index, own, other] of [
      [before, first, second],
      [after, second, first],
    ] as const) {
      // What a short neighbour leaves over is used only inside the drawing.
      const x = position(index);
      const inside = Math.floor((2 * Math.min(x, width - x)) / LABEL_ADVANCE);
      const keep = Math.max(3, half, Math.min(Math.floor(both - other), inside));
      if (keep < own) rooms.set(index, keep);
    }
  }
  return rooms;
}

export function categoryLabels(
  labels: string[],
  position: (index: number) => number,
  frame: Frame,
  named?: number,
): string {
  const parts: string[] = [];
  const shown = thinnedLabelIndexes(labels.length);
  const rooms = labelRooms(labels, shown, position, frame.width);
  for (const index of shown) {
    const label = labels[index] ?? '';
    const room = rooms.get(index);
    parts.push(
      `<text class="ak-chart-label${index === named ? ' ak-chart-hi' : ''}" x="${position(index)}" y="${frame.height - frame.bottom + 20}" text-anchor="middle">${escapeText(
        room === undefined ? label : clipText(label, room, MONO_WIDE),
      )}</text>`,
    );
  }
  return parts.join('');
}

export function pointTitle(
  label: string,
  series: ChartSeries,
  index: number,
  marks?: NumberMarks,
): string {
  return `${label}: ${series.label} ${withMarks(String(series.values[index] ?? 0), marks)}`;
}

/**
 * A value label drawn directly after its mark. The stylesheet reveals it while
 * the mark is hovered or focused (`mark:hover + .ak-chart-value`), so the exact
 * number is one pointer move away without a tooltip script.
 */
export function valueLabel(x: number, y: number, value: number): string {
  return textValueLabel(x, y, formatNumber(value));
}

/**
 * A hover value label with preformatted text. `halo` outlines it in the
 * surface colour, for labels drawn over a filled mark.
 */
export function textValueLabel(x: number, y: number, text: string, halo = false): string {
  return `<text class="ak-chart-value${halo ? ' ak-chart-value--halo' : ''}" x="${round(x)}" y="${round(y)}" text-anchor="middle" aria-hidden="true">${escapeText(
    text,
  )}</text>`;
}

/**
 * Axis titles: the y title above the value ticks, starting at the left edge so
 * a long title grows over the plot rather than out of the SVG; the x title
 * centred under the categories.
 */
export function axisTitles(frame: Frame, x: string | undefined, y: string | undefined): string {
  const parts: string[] = [];
  if (y !== undefined && y !== '') {
    parts.push(
      `<text class="ak-chart-axis-title" x="0" y="${frame.top - 14}" text-anchor="start">${escapeText(y)}</text>`,
    );
  }
  if (x !== undefined && x !== '') {
    parts.push(
      `<text class="ak-chart-axis-title" x="${round(frame.left + (frame.width - frame.left - frame.right) / 2)}" y="${
        frame.height - 6
      }" text-anchor="middle">${escapeText(x)}</text>`,
    );
  }
  return parts.join('');
}

/** A rectangle as a path, so golden tests can pin its geometry in one attribute. */
export function rectPath(x: number, y: number, width: number, height: number): string {
  return `M${round(x)},${round(y)} h${round(width)} v${round(height)} h${round(-width)} Z`;
}

/** Bars wider than this read as slabs rather than marks. */
export const MAX_BAR_WIDTH = 56;

/** The index of a category label, or undefined when the axis has no such category. */
export function categoryIndex(labels: readonly string[], x: string | number): number | undefined {
  const index = labels.indexOf(String(x));
  return index < 0 ? undefined : index;
}

/** Overlay coordinates for a cartesian plot. */
export function plotFor(
  frame: Frame,
  bounds: TickBounds,
  xAt: (x: string | number) => number | undefined,
): NonNullable<KindRender['plot']> {
  return {
    top: frame.top,
    bottom: frame.height - frame.bottom,
    right: frame.width - frame.right,
    xAt,
    yAt: (y) => scaleY(clampTo(y, bounds), bounds, frame),
  };
}

/** Shorten text to `max` columns with an ellipsis, cut between whole graphemes. */
export function clipText(text: string, max: number, wide = 2): string {
  // Measured composed, so decomposed Vietnamese is not cut for its marks.
  const whole = text.normalize('NFC');
  // A text that exactly fills its room is not a rounding hair over it.
  const over = (said: string, room: number) => columns(said, wide) > room + 1e-6;
  if (!over(whole, max)) return text;
  let end = Math.max(1, max - 1);
  while (end > 1 && over(whole.slice(0, end), max - 1)) end -= 1;
  return `${whole.slice(0, snapOffset(graphemeBoundaries(whole), end))}…`;
}
