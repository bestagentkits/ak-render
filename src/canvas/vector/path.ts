/**
 * Geometry of editable paths. Handles are in the same space as their point (the
 * node box), not relative to it. Every function returns new data and leaves its
 * input alone, so an editor can preview a drag and commit once.
 */
import type { PathPoint } from '../../design/types.js';
import type { Bounds } from '../geometry/index.js';
import type { Point, PointRef, Segment, SegmentRef, Subpath } from './types.js';

const EPSILON = 1e-9;

const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < EPSILON && Math.abs(a.y - b.y) < EPSILON;
const at = (p: Point): Point => ({ x: p.x, y: p.y });

export function segmentCount(sub: Subpath): number {
  const n = sub.points.length;
  return n < 2 ? 0 : sub.closed ? n : n - 1;
}

export function segmentAt(sub: Subpath, index: number): Segment {
  const a = sub.points[index] as PathPoint;
  const b = sub.points[(index + 1) % sub.points.length] as PathPoint;
  return {
    from: at(a),
    c1: at(a.out ?? a),
    c2: at(b.in ?? b),
    to: at(b),
    straight: !a.out && !b.in,
  };
}

export function segmentsOf(sub: Subpath): Segment[] {
  return Array.from({ length: segmentCount(sub) }, (_, i) => segmentAt(sub, i));
}

export function evaluate(s: Segment, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * s.from.x + b * s.c1.x + c * s.c2.x + d * s.to.x,
    y: a * s.from.y + b * s.c1.y + c * s.c2.y + d * s.to.y,
  };
}

/** Parameters inside (0, 1) where one coordinate of a cubic turns. */
function turns(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const out: number[] = [];
  if (Math.abs(a) < EPSILON) {
    if (Math.abs(b) > EPSILON) out.push(-c / b);
  } else {
    const d = b * b - 4 * a * c;
    if (d >= 0) {
      const root = Math.sqrt(d);
      out.push((-b + root) / (2 * a), (-b - root) / (2 * a));
    }
  }
  return out.filter((t) => t > 0 && t < 1);
}

/** Exact box of the drawn curves (not of the handles); `undefined` without points. */
export function pathBounds(subpaths: readonly Subpath[]): Bounds | undefined {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  const add = (p: Point) => {
    left = Math.min(left, p.x);
    top = Math.min(top, p.y);
    right = Math.max(right, p.x);
    bottom = Math.max(bottom, p.y);
  };
  for (const sub of subpaths) {
    for (const p of sub.points) add(p);
    for (const s of segmentsOf(sub)) {
      if (s.straight) continue;
      for (const t of [
        ...turns(s.from.x, s.c1.x, s.c2.x, s.to.x),
        ...turns(s.from.y, s.c1.y, s.c2.y, s.to.y),
      ])
        add(evaluate(s, t));
    }
  }
  return left > right ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
}

/** A copy with every point and handle passed through `map`, which must be affine. */
export function mapSubpaths(subpaths: readonly Subpath[], map: (p: Point) => Point): Subpath[] {
  return subpaths.map((sub) => ({
    ...sub,
    points: sub.points.map((p) => {
      const next: PathPoint = { ...p, ...map(p) };
      if (p.in) next.in = { ...p.in, ...map(p.in) };
      if (p.out) next.out = { ...p.out, ...map(p.out) };
      return next;
    }),
  }));
}

export function scaleSubpaths(subpaths: readonly Subpath[], sx: number, sy: number): Subpath[] {
  return mapSubpaths(subpaths, (p) => ({ x: p.x * sx, y: p.y * sy }));
}

export function pointCount(subpaths: readonly Subpath[]): number {
  return subpaths.reduce((n, sub) => n + sub.points.length, 0);
}

export function pointAt(subpaths: readonly Subpath[], ref: PointRef): PathPoint | undefined {
  return subpaths[ref.subpath]?.points[ref.point];
}

function withSubpath(subpaths: readonly Subpath[], index: number, next: Subpath): Subpath[] {
  return subpaths.map((sub, i) => (i === index ? next : sub));
}

function withPoint(subpaths: readonly Subpath[], ref: PointRef, point: PathPoint): Subpath[] {
  const sub = subpaths[ref.subpath] as Subpath;
  return withSubpath(subpaths, ref.subpath, {
    ...sub,
    points: sub.points.map((p, i) => (i === ref.point ? point : p)),
  });
}

/** Move a point; its handles travel with it. Returns the input when `ref` names nothing. */
export function movePoint(subpaths: Subpath[], ref: PointRef, to: Point): Subpath[] {
  const p = pointAt(subpaths, ref);
  if (!p) return subpaths;
  const dx = to.x - p.x;
  const dy = to.y - p.y;
  const shift = (h: Point) => ({ ...h, x: h.x + dx, y: h.y + dy });
  const next: PathPoint = { ...p, x: to.x, y: to.y };
  if (p.in) next.in = shift(p.in);
  if (p.out) next.out = shift(p.out);
  return withPoint(subpaths, ref, next);
}

/**
 * Drag one handle. A `smooth` point keeps the other handle on the opposite side
 * at its own length, a `symmetric` one mirrors it; `independent` (a modifier
 * drag) turns the point into a corner. A handle dropped on its point is removed.
 */
export function moveHandle(
  subpaths: Subpath[],
  ref: PointRef,
  which: 'in' | 'out',
  to: Point,
  options: { independent?: boolean } = {},
): Subpath[] {
  const p = pointAt(subpaths, ref);
  if (!p) return subpaths;
  const other = which === 'in' ? 'out' : 'in';
  const next: PathPoint = { ...p };
  if (options.independent) next.kind = 'corner';
  if (same(to, p)) delete next[which];
  else next[which] = { ...p[which], ...at(to) };
  const kind = next.kind ?? 'corner';
  if (kind !== 'corner' && next[which]) {
    const length = Math.hypot(to.x - p.x, to.y - p.y);
    const held = p[other];
    const keep = kind === 'symmetric' ? length : held ? Math.hypot(held.x - p.x, held.y - p.y) : 0;
    if (keep > EPSILON)
      next[other] = {
        ...held,
        x: p.x - ((to.x - p.x) * keep) / length,
        y: p.y - ((to.y - p.y) * keep) / length,
      };
  }
  return withPoint(subpaths, ref, next);
}

/**
 * Change how a point's handles are kept. `smooth` and `symmetric` line up the
 * handles the point has, or make them from its neighbours; `sharp` removes both.
 */
export function setPointKind(
  subpaths: Subpath[],
  ref: PointRef,
  kind: 'corner' | 'smooth' | 'symmetric' | 'sharp',
): Subpath[] {
  const p = pointAt(subpaths, ref);
  if (!p) return subpaths;
  const next: PathPoint = { ...p };
  if (kind === 'sharp') {
    delete next.in;
    delete next.out;
    delete next.kind;
    return withPoint(subpaths, ref, next);
  }
  next.kind = kind;
  if (kind === 'corner') return withPoint(subpaths, ref, next);
  const sub = subpaths[ref.subpath] as Subpath;
  const n = sub.points.length;
  const near = (offset: number): PathPoint | undefined => {
    const i = ref.point + offset;
    return sub.closed ? sub.points[(i + n) % n] : sub.points[i];
  };
  const before = near(-1);
  const after = near(1);
  // The direction through the point: its handles when it has them, else its neighbours.
  const a = p.in ?? before ?? p;
  const b = p.out ?? after ?? p;
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  const size = Math.hypot(dx, dy);
  if (size < EPSILON) return withPoint(subpaths, ref, next);
  dx /= size;
  dy /= size;
  const reach = (handle: Point | undefined, neighbour: Point | undefined) =>
    handle
      ? Math.hypot(handle.x - p.x, handle.y - p.y)
      : neighbour
        ? Math.hypot(neighbour.x - p.x, neighbour.y - p.y) / 3
        : 0;
  let back = reach(p.in, before);
  let ahead = reach(p.out, after);
  if (kind === 'symmetric') {
    const shared = back && ahead ? (back + ahead) / 2 : back || ahead;
    back = shared;
    ahead = shared;
  }
  if (back > EPSILON) next.in = { ...p.in, x: p.x - dx * back, y: p.y - dy * back };
  if (ahead > EPSILON) next.out = { ...p.out, x: p.x + dx * ahead, y: p.y + dy * ahead };
  return withPoint(subpaths, ref, next);
}

/** Split a segment at `t` without changing the drawn curve. */
export function insertPoint(
  subpaths: Subpath[],
  ref: SegmentRef,
  t: number,
): { subpaths: Subpath[]; point: PointRef } | undefined {
  const sub = subpaths[ref.subpath];
  if (!sub || ref.segment < 0 || ref.segment >= segmentCount(sub) || !(t > 0 && t < 1))
    return undefined;
  const s = segmentAt(sub, ref.segment);
  const end = (ref.segment + 1) % sub.points.length;
  const points = [...sub.points];
  let added: PathPoint;
  if (s.straight) added = lerp(s.from, s.to, t);
  else {
    const p01 = lerp(s.from, s.c1, t);
    const p12 = lerp(s.c1, s.c2, t);
    const p23 = lerp(s.c2, s.to, t);
    const left = lerp(p01, p12, t);
    const right = lerp(p12, p23, t);
    added = { ...lerp(left, right, t), in: left, out: right, kind: 'smooth' };
    const shorten = (point: PathPoint, which: 'in' | 'out', to: Point): PathPoint => {
      const next: PathPoint = { ...point };
      // Shortening one handle ends a mirrored pair; the direction stays.
      if (next.kind === 'symmetric') next.kind = 'smooth';
      if (same(to, point)) delete next[which];
      else next[which] = { ...point[which], ...to };
      return next;
    };
    const first = points[ref.segment] as PathPoint;
    if (first.out) points[ref.segment] = shorten(first, 'out', p01);
    const last = points[end] as PathPoint;
    if (last.in) points[end] = shorten(last, 'in', p23);
  }
  points.splice(ref.segment + 1, 0, added);
  return {
    subpaths: withSubpath(subpaths, ref.subpath, { ...sub, points }),
    point: { subpath: ref.subpath, point: ref.segment + 1 },
  };
}

/** Remove a point. A subpath left with fewer than two points goes with it. */
export function deletePoint(subpaths: Subpath[], ref: PointRef): Subpath[] {
  const sub = subpaths[ref.subpath];
  if (!sub?.points[ref.point]) return subpaths;
  const points = sub.points.filter((_, i) => i !== ref.point);
  return points.length < 2
    ? subpaths.filter((_, i) => i !== ref.subpath)
    : withSubpath(subpaths, ref.subpath, { ...sub, points });
}

export function setClosed(subpaths: Subpath[], index: number, closed: boolean): Subpath[] {
  const sub = subpaths[index];
  return sub ? withSubpath(subpaths, index, { ...sub, closed }) : subpaths;
}

/**
 * The most chords for one curve. It holds 0.1 units of tolerance for curves of
 * the coordinate limit.
 */
export const MAX_STEPS = 8192;

/** The chords that keep a curve within `tolerance`, at least one and at most `limit`. */
export function stepsFor(s: Segment, tolerance: number, limit = MAX_STEPS): number {
  // The bound on a cubic's distance from its chords gives the number of steps.
  const bend = Math.max(
    Math.hypot(s.from.x - 2 * s.c1.x + s.c2.x, s.from.y - 2 * s.c1.y + s.c2.y),
    Math.hypot(s.c1.x - 2 * s.c2.x + s.to.x, s.c1.y - 2 * s.c2.y + s.to.y),
  );
  return Math.min(limit, Math.max(1, Math.ceil(Math.sqrt((0.75 * bend) / tolerance))));
}

/** A polyline within `tolerance` of the subpath. A closed one ends where it began. */
export function flatten(sub: Subpath, tolerance = 0.1): Point[] {
  const first = sub.points[0];
  if (!first) return [];
  const out: Point[] = [at(first)];
  for (const s of segmentsOf(sub)) {
    if (s.straight) out.push(s.to);
    else {
      const steps = stepsFor(s, tolerance);
      for (let i = 1; i <= steps; i += 1) out.push(evaluate(s, i / steps));
    }
  }
  return out;
}

export interface Nearest extends SegmentRef {
  t: number;
  point: Point;
  distance: number;
}

/** The closest place on the curves to `p`. */
export function nearestOnPath(subpaths: readonly Subpath[], p: Point): Nearest | undefined {
  let best: Nearest | undefined;
  subpaths.forEach((sub, subpath) => {
    segmentsOf(sub).forEach((s, segment) => {
      // The curve lies within the box of its controls, so a far segment is skipped.
      if (best) {
        const xs = [s.from.x, s.c1.x, s.c2.x, s.to.x];
        const ys = [s.from.y, s.c1.y, s.c2.y, s.to.y];
        const dx = Math.max(Math.min(...xs) - p.x, 0, p.x - Math.max(...xs));
        const dy = Math.max(Math.min(...ys) - p.y, 0, p.y - Math.max(...ys));
        if (Math.hypot(dx, dy) >= best.distance) return;
      }
      const measure = (t: number) => {
        const q = s.straight ? lerp(s.from, s.to, t) : evaluate(s, t);
        const distance = Math.hypot(q.x - p.x, q.y - p.y);
        if (!best || distance < best.distance) best = { subpath, segment, t, point: q, distance };
        return distance;
      };
      if (s.straight) {
        const dx = s.to.x - s.from.x;
        const dy = s.to.y - s.from.y;
        const length = dx * dx + dy * dy;
        const t = length ? ((p.x - s.from.x) * dx + (p.y - s.from.y) * dy) / length : 0;
        measure(Math.min(1, Math.max(0, t)));
        return;
      }
      let found = 0;
      let closest = Number.POSITIVE_INFINITY;
      for (let i = 0; i <= 32; i += 1) {
        const d = measure(i / 32);
        if (d < closest) [closest, found] = [d, i / 32];
      }
      for (let step = 1 / 64; step > 0.0001; step /= 2)
        for (const t of [found - step, found + step]) {
          if (t < 0 || t > 1) continue;
          const d = measure(t);
          if (d < closest) [closest, found] = [d, t];
        }
    });
  });
  return best;
}
