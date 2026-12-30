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
  }
  return hints;
}
