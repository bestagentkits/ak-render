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
import { wideCount } from './chart-svg-parts.js';

/** Kinds whose marks carry a label above or inside them on an x axis. */
const LABELLED: readonly string[] = ['bar', 'line', 'area'];
const FITTABLE: readonly string[] = [...LABELLED, 'stacked-bar'];

const MAX_SHOWN = 16;
const MAX_TICK_CHARS = 6;
/** Advance of one mono character, in viewBox units per unit of font size. */
const ADVANCE = 0.6;
const WIDE_SIZE = 12;
/** How far down a sheet moves a figure set under its point; CHART_CSS sets the same figure. */
export const SHEET_UNDER = 34;
/** Where a sheet starts a figure set beside its dot, from the spot above it; CHART_CSS likewise. */
export const SHEET_BESIDE = { x: 10, y: 16 };
/** The type size of a wide drawing where a sheet shows it; CHART_CSS sets the same figure. */
export const SHEET_CHART_FONT = 12;
/** The narrowest canvas, in CSS pixels, that shows the wide drawing on a sheet. */
export const SHEET_CHART_ROOM = 620;
/** The widest view box whose lettering still prints at 9px on that canvas. */
const SHEET_VIEW = (SHEET_CHART_FONT * SHEET_CHART_ROOM) / 9;
/** The type size of row and cell names, which a sheet leaves as it is. */
const ROW_SIZE = 13;
/** Kinds the sheet letters larger; round drawings keep their narrow one. */
const ON_SHEET: readonly string[] = [
  ...FITTABLE,
  'stacked-bar-100',
  'histogram',
  'waterfall',
  'scatter',
  'heatmap',
  'funnel',
  'progress',
];
/** Kinds that may leave a figure to the pointer, as their narrow drawing does. */
const SAMPLED: readonly string[] = ['line', 'area', 'scatter'];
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

/**
 * The width of a label in mono characters: its length, with each wide character
 * counted as the em it takes.
 */
function advances(said: string): number {
  // An entity is one glyph.
  const glyphs = said.replace(/&[#\w]+;/g, '_');
  return [...glyphs].length + wideCount(glyphs) * (1 / ADVANCE - 1);
}

function texts(body: string, className: string, anchor: string): Text[] {
  const pattern = new RegExp(
    `<text class="${className}(?: ak-chart-value--halo)?" x="([-\\d.]+)" y="([-\\d.]+)" text-anchor="${anchor}"[^>]*>([^<]*)</text>`,
    'g',
  );
  return [...body.matchAll(pattern)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2]),
    chars: advances(match[3] ?? ''),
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

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const meets = (a: Box, b: Box): boolean =>
  a.left < b.right + 2 && b.left < a.right + 2 && a.top < b.bottom && b.top < a.bottom;

const WORDS =
  /<text class="([^"]*)" x="([-\d.]+)" y="([-\d.]+)"(?: text-anchor="(\w+)")?[^>]*>([^<]*)<\/text>/g;
const NOTE = /<circle class="ak-chart-note-dot" cx="([-\d.]+)" cy="([-\d.]+)"/g;
const POINT = /<circle class="ak-chart-point[^"]*"[^>]*? cx="([-\d.]+)" cy="([-\d.]+)"/g;
/** A line across the plot: the axis or a gridline. */
const LEVEL =
  /<line class="ak-chart-(?:axis|grid)" x1="[-\d.]+" y1="([-\d.]+)" x2="[-\d.]+" y2="\1"/g;

/**
 * How much nearer its own point than any other a figure stands, in drawing
 * units, where marks are close for its type: a sheet and a slim column.
 */
const OWN_LEAD = 8;

interface Spot {
  x: number;
  y: number;
}

/** Whether a figure whose middle is (x, y) could be read as the figure of another point. */
export const astray = (
  x: number,
  y: number,
  own: Spot,
  others: readonly Spot[],
  lead = OWN_LEAD,
): boolean => {
  const reach = Math.hypot(x - own.x, y - own.y) + lead;
  return others.some((other) => Math.hypot(x - other.x, y - other.y) < reach);
};

/** The lead the nearest edge of a figure's box has over every other point, in units. */
const EDGE_LEAD = 2;

/** How far a spot stands from a box, none at all inside it. */
const away = (spot: Spot, box: Box): number =>
  Math.hypot(
    Math.max(box.left - spot.x, 0, spot.x - box.right),
    Math.max(box.top - spot.y, 0, spot.y - box.bottom),
  );

/**
 * Whether a figure's box comes as near another point as its own: a wide figure
 * can have its middle by its own point and an end over another.
 */
export const reaches = (box: Box, own: Spot, others: readonly Spot[]): boolean => {
  const near = away(own, box) + EDGE_LEAD;
  return others.some((other) => away(other, box) < near);
};

/** The room a round mark takes: a figure may come into the corners round it. */
const round = (match: RegExpMatchArray, radius: number): Box => ({
  left: Number(match[1]) - radius,
  right: Number(match[1]) + radius,
  top: Number(match[2]) - radius,
  bottom: Number(match[2]) + radius,
});

/** The room one piece of wide-drawing text takes on a sheet. */
function room(match: RegExpMatchArray): Box {
  const [, className = '', x, y, anchor, said = ''] = match;
  const size = /label--row|cell-label/.test(className) ? ROW_SIZE : SHEET_CHART_FONT;
  // An axis title is set in spaced capitals.
  const advance = className.includes('axis-title') ? ADVANCE * 1.1 : ADVANCE;
  const width = advances(said) * size * advance;
  const left = Number(x) - (anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0);
  // Names side by side along an axis stand a clear gap apart, or they read as one line.
  const air = anchor === 'middle' && className.startsWith('ak-chart-label') ? size / 2 - 1 : 0;
  return {
    left: left - air,
    right: left + width + air,
    top: Number(y) - size * 0.8,
    bottom: Number(y) + size * 0.2,
  };
}

export interface SheetDrawing {
  /** The marks, with the figures that fit marked to show on a sheet. */
  body: string;
  /** The view box, widened where the larger type reaches past a side. */
  viewBox: string;
}

/**
 * A wide drawing as a sheet letters it; none when the larger type would collide
 * or no longer print at 9px, or would say less than the narrow drawing. A
 * sampled kind gives its ends and extremes the room first, keeps its figures
 * off every point and plainly nearest its own, and may set one under its point
 * (or beside a dot that no line runs through), never under the axis. Points
 * drawn on one another share one figure.
 * `overlays` are the markers and notes drawn over it.
 */
export function sheetDrawing(
  kind: string,
  body: string,
  viewBox: string,
  narrow: string,
  overlays = '',
): SheetDrawing | undefined {
  const [x = 0, y = 0, width = 0, height = 0] = viewBox.split(' ').map(Number);
  if (!ON_SHEET.includes(kind)) return undefined;
  const inside = (box: Box) => box.top >= y - 2 && box.bottom <= y + height;
  const words = [...`${body}${overlays}`.matchAll(WORDS)];
  const isValue = (match: RegExpMatchArray) => /^ak-chart-value( |$)/.test(match[1] ?? '');
  const sampled = SAMPLED.includes(kind);
  const taken: Box[] = [...overlays.matchAll(NOTE)].map((note) => round(note, 9));
  // A note's number stands inside its own dot, which is what takes the room.
  const fixed = words.filter((word) => !isValue(word) && word[1] !== 'ak-chart-note-number');
  for (const box of fixed.map(room)) {
    if (!inside(box) || taken.some((other) => meets(box, other))) return undefined;
    taken.push(box);
  }
  const marks = sampled ? [...body.matchAll(POINT)] : [];
  taken.push(...marks.map((mark) => round(mark, 7)));
  // A point chart writes each point's figure right after it.
  const points = marks.map((mark) => ({ x: Number(mark[1]), y: Number(mark[2]) }));
  const values = words.filter(isValue);
  const heights = values.map((value) => Number(value[3]));
  const first = sampled
    ? [
        0,
        values.length - 1,
        heights.indexOf(Math.min(...heights)),
        heights.indexOf(Math.max(...heights)),
      ]
    : [];
  const shown = new Map<number, string>();
  /** Points that a figure already shown speaks for. */
  let shared = 0;
  const together = (a: number, b: number) =>
    points[a] !== undefined && points[a].x === points[b]?.x && points[a].y === points[b]?.y;
  const free = (box: Box) => inside(box) && !taken.some((other) => meets(box, other));
  const strays = (box: Box, at: number) => {
    const own = points[at];
    if (own === undefined) return false;
    const others = points.filter((_, other) => !together(other, at));
    return (
      astray((box.left + box.right) / 2, (box.top + box.bottom) / 2, own, others) ||
      reaches(box, own, others)
    );
  };
  // Under the lowest line across, a figure would read as a tick of the axis.
  const floor = Math.max(...[...body.matchAll(LEVEL)].map((line) => Number(line[1])));
  for (const at of new Set([...first, ...values.keys()])) {
    const value = values[at];
    if (value === undefined) continue;
    if ([...shown.keys()].some((other) => together(other, at) && values[other]?.[5] === value[5])) {
      shared += 1;
      continue;
    }
    const above = room(value);
    const under = { ...above, top: above.top + SHEET_UNDER, bottom: above.bottom + SHEET_UNDER };
    const left = Number(value[2]) + SHEET_BESIDE.x;
    const beside = {
      left,
      right: left + above.right - above.left,
      top: above.top + SHEET_BESIDE.y,
      bottom: above.bottom + SHEET_BESIDE.y,
    };
    const fits = (box: Box) => free(box) && !strays(box, at);
    const spot = (
      [
        ['on', above, true],
        ['under', under, sampled && under.bottom <= floor],
        ['beside', beside, kind === 'scatter' && beside.bottom <= floor],
      ] as const
    ).find(([, box, open]) => open && fits(box));
    if (spot !== undefined) {
      taken.push(spot[1]);
      shown.set(at, spot[0]);
    } else if (!sampled) return undefined;
  }
  const narrowSays = narrow.match(/ak-chart-value--shown/g)?.length ?? 0;
  if (shown.size + shared < narrowSays) return undefined;
  const start = Math.max(0, Math.ceil(x - 2 - Math.min(...taken.map((box) => box.left))));
  const end = Math.max(0, Math.ceil(Math.max(...taken.map((box) => box.right)) - x - width - 2));
  if (width + start + end > SHEET_VIEW) return undefined;
  let at = -1;
  return {
    viewBox: `${x - start} ${y} ${width + start + end} ${height}`,
    body: body.replace(WORDS, (text: string, className: string) => {
      if (!/^ak-chart-value( |$)/.test(className)) return text;
      at += 1;
      const side = shown.get(at);
      if (side === undefined) return text;
      // An attribute, so a figure keeps the classes the other readers know it by.
      return text.replace('>', ` data-ak-sheet="${side}">`);
    }),
  };
}
