/**
 * What a drawn chart can show without a pointer, decided from its own markup.
 *
 * `data-ak-labels` keeps every value label on screen when none would collide,
 * so a screenshot, a printout and a touch screen read the numbers. `data-ak-fit`
 * lets a sparse chart scale to a phone with larger type instead of scrolling;
 * `labels` also keeps its value labels there. Dense charts get neither and stay
 * as they were: hover values, and a sideways scroll on narrow screens.
 */

import { CARTESIAN } from './chart-scales.js';

/** Kinds whose marks carry a label above or inside them on an x axis. */
const LABELLED: readonly string[] = ['bar', 'line', 'area'];
const FITTABLE: readonly string[] = [...LABELLED, 'stacked-bar'];

const MAX_SHOWN = 16;
const MAX_TICK_CHARS = 6;
/** Advance of one mono character, in viewBox units per unit of font size. */
const ADVANCE = 0.6;
const WIDE_SIZE = 12;
/** The phone type size; CHART_CSS sets the same figure. */
export const PHONE_CHART_FONT = 26;
/** How far CHART_CSS raises the value ticks on a phone, off the first category. */
export const PHONE_TICK_LIFT = 10;
/** The type size of ticks and category labels on a wide drawing. */
const LABEL_SIZE = 10.5;
/** One step of the room a phone drawing adds beside itself, in viewBox units. */
export const ROOM_STEP = 16;
export const ROOM_STEPS = 12;

interface Text {
  x: number;
  y: number;
  chars: number;
}

function texts(body: string, className: string, anchor: string): Text[] {
  const pattern = new RegExp(
    `<text class="${className}(?: ak-chart-value--halo)?" x="([-\\d.]+)" y="([-\\d.]+)" text-anchor="${anchor}"[^>]*>([^<]*)</text>`,
    'g',
  );
  return [...body.matchAll(pattern)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2]),
    // An entity is one glyph.
    chars: [...(match[3] ?? '').replace(/&[#\w]+;/g, '_')].length,
  }));
}

function collide(items: readonly Text[], size: number): boolean {
  return items.some((a, index) =>
    items
      .slice(index + 1)
      .some(
        (b) =>
          Math.abs(a.y - b.y) < size + 2 &&
          Math.abs(a.x - b.x) < ((a.chars + b.chars) / 2) * size * ADVANCE + size / 3,
      ),
  );
}

export interface ChartHints {
  'data-ak-labels'?: 'shown';
  'data-ak-fit'?: 'labels' | 'axis';
  /** Phone-only room, in `ROOM_STEP`s, for text the larger type pushes past an edge. */
  'data-ak-room-start'?: number;
  'data-ak-room-end'?: number;
}

/**
 * How far value ticks, category labels and value labels reach past the left and
 * right edges of a drawing, given the advance of one character of each.
 */
function overhang(
  body: string,
  width: number,
  label: number,
  value: number,
): { start: number; end: number } {
  let start = 0;
  let end = 0;
  for (const tick of texts(body, 'ak-chart-label', 'end')) {
    start = Math.max(start, tick.chars * label - tick.x);
  }
  for (const [className, advance] of [
    ['ak-chart-label', label],
    ['ak-chart-value', value],
  ] as const) {
    for (const text of texts(body, className, 'middle')) {
      const half = (text.chars * advance) / 2;
      start = Math.max(start, half - text.x);
      end = Math.max(end, text.x + half - width);
    }
  }
  return { start: Math.ceil(start), end: Math.ceil(end) };
}

/**
 * The view box of a drawing: widened when a long figure on the value axis, or a
 * label at an edge, would otherwise be cut off.
 */
export function chartViewBox(body: string, width: number, height: number): string {
  const { start, end } = overhang(body, width, LABEL_SIZE * ADVANCE, WIDE_SIZE * ADVANCE);
  return `${start === 0 ? 0 : -start} 0 ${width + start + end} ${height}`;
}

export function chartHints(
  kind: string,
  series: number,
  body: string,
  width: number,
  overlaid: boolean,
): ChartHints {
  if (overlaid || width !== CARTESIAN.width || !FITTABLE.includes(kind)) return {};
  const hints: ChartHints = {};
  const values = texts(body, 'ak-chart-value', 'middle');
  // Lines that share a plot cross each other's labels, so only one line is labelled.
  const labelled =
    LABELLED.includes(kind) &&
    (kind === 'bar' || series === 1) &&
    values.length > 0 &&
    values.length <= MAX_SHOWN;
  const categories = texts(body, 'ak-chart-label', 'middle');
  const ticks = texts(body, 'ak-chart-label', 'end');
  // A value label must also clear the value ticks, which hang left of their x.
  // On a phone the ticks sit higher, and a glyph box is taller than its size.
  const clear = (size: number, lift = 0, box = size) =>
    !collide(values, size) &&
    !values.some((value) =>
      ticks.some(
        (tick) =>
          Math.abs(value.y - (tick.y - lift)) < box &&
          value.x - (value.chars * size * ADVANCE) / 2 < tick.x,
      ),
    );
  if (labelled && clear(WIDE_SIZE)) hints['data-ak-labels'] = 'shown';
  if (
    categories.length > 0 &&
    !collide(categories, PHONE_CHART_FONT) &&
    ticks.every((tick) => tick.chars <= MAX_TICK_CHARS)
  ) {
    hints['data-ak-fit'] =
      hints['data-ak-labels'] === 'shown' &&
      clear(PHONE_CHART_FONT, PHONE_TICK_LIFT, PHONE_CHART_FONT * 1.35)
        ? 'labels'
        : 'axis';
    const drawn = overhang(body, width, LABEL_SIZE * ADVANCE, WIDE_SIZE * ADVANCE);
    const phone = overhang(body, width, PHONE_CHART_FONT * ADVANCE, PHONE_CHART_FONT * ADVANCE);
    const steps = (units: number) =>
      Math.min(ROOM_STEPS, Math.ceil(Math.max(0, units) / ROOM_STEP));
    const start = steps(phone.start - drawn.start);
    const end = steps(phone.end - drawn.end);
    if (start > 0) hints['data-ak-room-start'] = start;
    if (end > 0) hints['data-ak-room-end'] = end;
  }
  return hints;
}
