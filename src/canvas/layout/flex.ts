/** The one-dimensional arithmetic of auto layout: clamping, filling and line breaking. */

export interface Limits {
  min: number;
  max: number;
}

/** Slack for sums that should be equal but differ in the last bits. */
export const EPSILON = 1e-6;

/** The minimum wins over a smaller maximum, as in CSS. */
export function clamp(value: number, { min, max }: Limits): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Sizes for the items that share `free`: each gets the same share unless its
 * limits hold it, so the result is `clamp(share)` with the share chosen to add
 * up to `free`. When the limits make that impossible each item sits at the
 * limit nearest to it. This is CSS `flex: 1 1 0`.
 */
export function distribute(free: number, items: readonly Limits[]): number[] {
  if (items.length === 0) return [];
  // The total as a function of the share is piecewise linear; walk its breakpoints.
  const events: Array<[at: number, slope: number]> = [];
  let total = 0;
  for (const item of items) {
    total += item.min;
    events.push([item.min, 1]);
    if (item.max > item.min) events.push([item.max, -1]);
    else events.push([item.min, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let share = 0;
  let slope = 0;
  for (const [at, change] of events) {
    const reach = total + slope * (at - share);
    if (slope > 0 && reach >= free) break;
    total = reach;
    share = at;
    slope += change;
  }
  if (slope > 0) share += Math.max(0, free - total) / slope;
  return items.map((item) => clamp(share, item));
}

/** Greedy line breaking: the index ranges `[start, end)` of each line. */
export function breakLines(
  sizes: readonly number[],
  gap: number,
  limit: number,
): Array<[start: number, end: number]> {
  const lines: Array<[number, number]> = [];
  let start = 0;
  let used = 0;
  sizes.forEach((size, i) => {
    const next = i === start ? size : used + gap + size;
    if (i > start && next > limit + EPSILON) {
      lines.push([start, i]);
      start = i;
      used = size;
    } else used = next;
  });
  if (sizes.length > 0) lines.push([start, sizes.length]);
  return lines;
}

/** Where the first item starts and what separates the items along the main axis. */
export function justifyLine(
  justify: 'start' | 'center' | 'end' | 'space-between',
  free: number,
  count: number,
  gap: number,
): { offset: number; gap: number } {
  // A single item, or an overflowing line, starts at the front under space-between.
  if (justify === 'space-between')
    return { offset: 0, gap: count > 1 && free > 0 ? gap + free / (count - 1) : gap };
  return { offset: justify === 'center' ? free / 2 : justify === 'end' ? free : 0, gap };
}
