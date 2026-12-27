import type { Rect } from './painted.js';

/**
 * A broad phase for paint comparisons. Split the longer side at the median
 * centre, and skip a branch only if its entire extent misses the query. Keep
 * the original order for the exact tests, the work budget and diagnostics.
 */
export function nearby<T>(items: readonly T[], box: (item: T) => Rect | undefined) {
  const entries = () =>
    items.flatMap((item, index) => {
      const rect = box(item);
      return rect
        ? [{ item, index, l: rect.x, t: rect.y, r: rect.x + rect.width, b: rect.y + rect.height }]
        : [];
    });
  type Entry = ReturnType<typeof entries>[number];
  type Bounds = Pick<Entry, 'l' | 't' | 'r' | 'b'>;
  type Visit = (query: Bounds, output: Entry[]) => void;
  const hits = (a: Bounds, b: Bounds) => a.l <= b.r && a.r >= b.l && a.t <= b.b && a.b >= b.t;
  function build(group: Entry[]): Visit {
    if (group.length <= 12)
      return (query, output) => {
        for (const entry of group) if (hits(entry, query)) output.push(entry);
      };
    const bounds = { ...(group[0] as Entry) };
    for (const entry of group) {
      bounds.l = Math.min(bounds.l, entry.l);
      bounds.t = Math.min(bounds.t, entry.t);
      bounds.r = Math.max(bounds.r, entry.r);
      bounds.b = Math.max(bounds.b, entry.b);
    }
    const middle =
      bounds.r - bounds.l >= bounds.b - bounds.t
        ? (a: Entry) => a.l + a.r
        : (a: Entry) => a.t + a.b;
    group.sort((a, b) => middle(a) - middle(b));
    const half = Math.floor(group.length / 2);
    const first = build(group.slice(0, half));
    const last = build(group.slice(half));
    return (query, output) => {
      if (!hits(bounds, query)) return;
      first(query, output);
      last(query, output);
    };
  }
  let listed: Entry[] | undefined;
  let visit: Visit | undefined;
  return ({ x, y, width, height }: Rect) => {
    const found: Entry[] = [];
    const query = { l: x, t: y, r: x + width, b: y + height };
    // A single changed layer needs just one query. Avoid sorting the
    // whole scene unless there is a second one.
    if (!listed) {
      listed = entries();
      return listed.filter((entry) => hits(entry, query)).map((entry) => entry.item);
    }
    visit ??= build(listed);
    visit(query, found);
    return found.sort((a, b) => a.index - b.index).map((entry) => entry.item);
  };
}
