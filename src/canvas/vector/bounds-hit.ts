/**
 * What a shape or path layer covers, in its own box space. Hit testing and
 * drawing take the outline from here, so a click lands where paint is.
 */
import type { DesignDocument, DesignNode } from '../../design/types.js';
import type { ResolvedNode } from '../layout/types.js';
import { type LayerPaint, layerPaint, type ResolvedStroke } from './paint.js';
import { evaluate, flatten, scaleSubpaths, segmentsOf, stepsFor } from './path.js';
import { shapeOutline } from './primitives.js';
import type { Outline, Point, Segment, Size, Subpath } from './types.js';

/**
 * How path points are scaled along one side. A layer shown with no size there
 * collapses onto the other side; one authored with no size has no scale.
 */
const drawnScale = (authored: number, shown: number) => (authored > 0 ? shown / authored : 1);

/**
 * The outline of a shape or path drawn at `size`; `undefined` for other layers.
 * Path points are authored in the node's own width and height, so a layer that
 * is shown at another size (auto layout, constraints) is drawn scaled.
 */
export function nodeOutline(
  doc: DesignDocument,
  node: DesignNode,
  size: Size,
): Outline | undefined {
  if (node.type === 'shape') {
    const { radii } = layerPaint(doc, node);
    return shapeOutline(
      {
        shape: node.shape as 'rectangle',
        radii,
        ...(typeof node.sides === 'number' ? { sides: node.sides } : {}),
        ...(typeof node.ratio === 'number' ? { ratio: node.ratio } : {}),
      },
      size,
    );
  }
  if (node.type !== 'path') return undefined;
  const subpaths = node.subpaths as Subpath[];
  const sx = drawnScale(node.width, size.width);
  const sy = drawnScale(node.height, size.height);
  return {
    subpaths: sx === 1 && sy === 1 ? subpaths : scaleSubpaths(subpaths, sx, sy),
    fillRule: node.fillRule === 'evenodd' ? 'evenodd' : 'nonzero',
  };
}

/** Whether every subpath is closed; only then do inside and outside strokes apply. */
export const isClosedOutline = (outline: Outline): boolean =>
  outline.subpaths.every((sub) => sub.closed);

/** Fill test on the flattened outline. Open subpaths are filled as if closed, as SVG does. */
export function insideFill(outline: Outline, p: Point, tolerance = 0.1): boolean {
  let winding = 0;
  let crossings = 0;
  for (const sub of outline.subpaths) {
    const line = flatten(sub, tolerance);
    for (let i = 0; i < line.length; i += 1) {
      const a = line[i] as Point;
      const b = line[(i + 1) % line.length] as Point;
      if (a.y <= p.y === b.y <= p.y) continue;
      const x = a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x);
      if (x <= p.x) continue;
      crossings += 1;
      winding += b.y > a.y ? 1 : -1;
    }
  }
  return outline.fillRule === 'evenodd' ? crossings % 2 === 1 : winding !== 0;
}

/** Distance from `p` to the outline as drawn (closing segments of open subpaths excluded). */
export function distanceToOutline(outline: Outline, p: Point, tolerance = 0.1): number {
  let best = Number.POSITIVE_INFINITY;
  for (const sub of outline.subpaths) {
    const line = flatten(sub, tolerance);
    if (line.length === 1) {
      const only = line[0] as Point;
      best = Math.min(best, Math.hypot(p.x - only.x, p.y - only.y));
    }
    for (let i = 0; i + 1 < line.length; i += 1) {
      const a = line[i] as Point;
      const b = line[i + 1] as Point;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = dx * dx + dy * dy;
      const t = length
        ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
        : 0;
      best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
    }
  }
  return best;
}

/** The SVG default, which the engine's strokes keep. */
const MITER_LIMIT = 4;
/** How far from the pointer's tolerance a flattened curve may be. */
const FLATNESS = 0.1;
/** Chords for the curves of one hit test, shared out when there are very many. */
const HIT_STEPS = 200_000;

/** A point of a segment with the direction the path runs through it. */
interface Sample {
  t: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
}

/** A subpath, with what the fill and the stroke test need of it. */
interface Contour {
  closed: boolean;
  /** Chords, for the fill. */
  line: Point[];
  /** Samples of each segment near enough for its stroke to matter. */
  runs: { segment: Segment; samples: Sample[] }[];
  /** Where SVG draws a join or a cap, with the direction in and out. */
  anchors: { v: Point; arrive?: Point; leave?: Point }[];
}

const unit = (from: Point, ...towards: Point[]): Point | undefined => {
  for (const to of towards) {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (length > 1e-9) return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  }
  return undefined;
};
const back = (d: Point | undefined): Point | undefined => d && { x: -d.x, y: -d.y };
const leaving = (s: Segment) => unit(s.from, s.c1, s.c2, s.to);
const arriving = (s: Segment) => back(unit(s.to, s.c2, s.c1, s.from));

/** The exact direction of a curve at `t`, or `undefined` where it stands still. */
function tangent(s: Segment, t: number): Point | undefined {
  if (s.straight) return leaving(s);
  if (t <= 0) return leaving(s);
  if (t >= 1) return arriving(s);
  const u = 1 - t;
  const at = (a: number, b: number, c: number, d: number) =>
    u * u * (b - a) + 2 * u * t * (c - b) + t * t * (d - c);
  return unit(
    { x: 0, y: 0 },
    { x: at(s.from.x, s.c1.x, s.c2.x, s.to.x), y: at(s.from.y, s.c1.y, s.c2.y, s.to.y) },
  );
}
/**
 * How far the sharpest miter join reaches, in half stroke widths. 1 where no
 * join reaches past the width; `closing` also counts the lines that fill closes
 * open parts with.
 */
export function miterRatio(subpaths: readonly Subpath[], closing: boolean): number {
  let most = 1;
  for (const sub of subpaths) {
    const segments = segmentsOf(sub).filter((s) => leaving(s));
    const first = segments[0]?.from;
    const last = segments.at(-1)?.to;
    if (closing && !sub.closed && first && last && (first.x !== last.x || first.y !== last.y))
      segments.push({ from: last, c1: last, c2: first, to: first, straight: true });
    const joints = sub.closed || closing ? segments.length : segments.length - 1;
    for (let i = 0; i < joints; i += 1) {
      const into = arriving(segments[i] as Segment);
      const out = leaving(segments[(i + 1) % segments.length] as Segment);
      if (!into || !out) continue;
      const square = 2 / (1 + into.x * out.x + into.y * out.y);
      // Past the limit the join is cut to a bevel.
      if (square <= MITER_LIMIT * MITER_LIMIT) most = Math.max(most, Math.sqrt(square));
    }
  }
  return most;
}

/** How far the control polygon turns, in radians: a bound on how far the curve does. */
function turning(s: Segment): number {
  let total = 0;
  let last: Point | undefined;
  for (const [a, b] of [
    [s.from, s.c1],
    [s.c1, s.c2],
    [s.c2, s.to],
  ] as const) {
    const next = unit(a, b);
    if (!next) continue;
    if (last)
      total += Math.abs(
        Math.atan2(last.x * next.y - last.y * next.x, last.x * next.x + last.y * next.y),
      );
    last = next;
  }
  return total;
}

/** The most the path turns between two samples, in radians. */
const SAMPLE_TURN = 0.15;

function samplesOf(s: Segment, limit: number): Sample[] {
  const steps = s.straight
    ? 1
    : Math.min(limit, Math.max(stepsFor(s, FLATNESS, limit), Math.ceil(turning(s) / SAMPLE_TURN)));
  const out: Sample[] = [];
  let before: Point = s.from;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const at = i === 0 ? s.from : i === steps ? s.to : evaluate(s, t);
    const d = tangent(s, t) ?? unit(before, at, s.to) ?? { x: 1, y: 0 };
    out.push({ t, x: at.x, y: at.y, dx: d.x, dy: d.y });
    before = at;
  }
  return out;
}

/**
 * Curves whose control box, grown by `reach`, holds `p` are sampled. The others
 * are one chord: a curve and its chord lie in that box, so the fill test at `p`
 * cannot tell them apart, and no stroke of theirs gets that far.
 */
function contour(sub: Subpath, p: Point, reach: number, limit: number): Contour {
  const segments = segmentsOf(sub).filter(
    (s) => !s.straight || Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y) > 1e-9,
  );
  const first = sub.points[0];
  const line: Point[] = first ? [{ x: first.x, y: first.y }] : [];
  const runs: Contour['runs'] = [];
  const anchors: Contour['anchors'] = [];
  for (const s of segments) {
    const leave = leaving(s);
    const anchor = anchors.at(-1);
    if (anchor) anchor.leave = leave as Point;
    else anchors.push({ v: s.from, ...(leave ? { leave } : {}) });
    const near =
      p.x >= Math.min(s.from.x, s.c1.x, s.c2.x, s.to.x) - reach &&
      p.x <= Math.max(s.from.x, s.c1.x, s.c2.x, s.to.x) + reach &&
      p.y >= Math.min(s.from.y, s.c1.y, s.c2.y, s.to.y) - reach &&
      p.y <= Math.max(s.from.y, s.c1.y, s.c2.y, s.to.y) + reach;
    if (near) {
      const samples = samplesOf(s, limit);
      runs.push({ segment: s, samples });
      for (let i = 1; i < samples.length; i += 1) line.push(samples[i] as Sample);
    } else line.push(s.to);
    const arrive = arriving(s);
    anchors.push({ v: s.to, ...(arrive ? { arrive } : {}) });
  }
  // A closed contour joins its end to its start.
  if (sub.closed && anchors.length > 1) {
    const end = anchors.pop() as Contour['anchors'][number];
    const start = anchors[0] as Contour['anchors'][number];
    if (end.arrive) start.arrive = end.arrive;
  }
  return { closed: sub.closed, line, runs, anchors };
}

function contourFill(contours: Contour[], rule: Outline['fillRule'], p: Point): boolean {
  let winding = 0;
  let crossings = 0;
  for (const { line } of contours)
    for (let i = 0; i < line.length; i += 1) {
      const a = line[i] as Point;
      const b = line[(i + 1) % line.length] as Point;
      if (a.y <= p.y === b.y <= p.y) continue;
      const x = a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x);
      if (x <= p.x) continue;
      crossings += 1;
      winding += b.y > a.y ? 1 : -1;
    }
  return rule === 'evenodd' ? crossings % 2 === 1 : winding !== 0;
}

/** Distance from `p` to the segment `a` to `b`. */
function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** In a convex polygon, or within `slack` of its edge. One of no area holds nothing. */
function inPolygon(p: Point, corners: Point[], slack: number): boolean {
  let area = 0;
  let left = false;
  let right = false;
  let near = false;
  for (let i = 0; i < corners.length; i += 1) {
    const a = corners[i] as Point;
    const b = corners[(i + 1) % corners.length] as Point;
    area += a.x * b.y - b.x * a.y;
    const side = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (side > 0) left = true;
    else if (side < 0) right = true;
    if (slack > 0 && toSegment(p, a, b) <= slack) near = true;
  }
  return Math.abs(area) > 1e-9 && (near || !(left && right));
}

/** The corner a join adds on the outer side of a turn. */
function onJoin(
  p: Point,
  v: Point,
  arrive: Point,
  leave: Point,
  join: ResolvedStroke['join'],
  h: number,
  slack: number,
): boolean {
  if (join === 'round') return Math.hypot(p.x - v.x, p.y - v.y) <= h + slack;
  const turn = arrive.x * leave.y - arrive.y * leave.x;
  // No turn leaves no gap. Neither does turning straight back: a bevel across it
  // has no area, and its miter is past any limit.
  if (Math.abs(turn) < 1e-6) return false;
  const side = turn > 0 ? 1 : -1;
  const a = { x: v.x + arrive.y * side * h, y: v.y - arrive.x * side * h };
  const b = { x: v.x + leave.y * side * h, y: v.y - leave.x * side * h };
  const dot = arrive.x * leave.x + arrive.y * leave.y;
  // The miter is `h * sqrt(2 / (1 + dot))` long; past the limit it is cut to a bevel.
  if (join === 'miter' && 2 / (1 + dot) <= MITER_LIMIT * MITER_LIMIT) {
    const tip = {
      x: v.x + (a.x - v.x + (b.x - v.x)) / (1 + dot),
      y: v.y + (a.y - v.y + (b.y - v.y)) / (1 + dot),
    };
    return inPolygon(p, [v, a, tip, b], slack);
  }
  return inPolygon(p, [v, a, b], slack);
}

/**
 * Whether `p` is within `r` of a segment along one of its normals: what a stroke
 * with butt ends covers, however tightly the segment curves.
 */
function onRun(p: Point, run: Contour['runs'][number], r: number, slack: number): boolean {
  let last: Sample | undefined;
  let along = 0;
  for (const sample of run.samples) {
    const x = p.x - sample.x;
    const y = p.y - sample.y;
    const next = x * sample.dx + y * sample.dy;
    if (Math.abs(next) <= slack && Math.abs(x * sample.dy - y * sample.dx) <= r) return true;
    if (last) {
      // A normal between the two samples passes through `p`.
      if (along * next < 0) {
        const t = last.t + ((sample.t - last.t) * along) / (along - next);
        const { from, to, straight } = run.segment;
        // A straight segment's cubic is not linear in its parameter.
        const at = straight
          ? { x: from.x + t * (to.x - from.x), y: from.y + t * (to.y - from.y) }
          : evaluate(run.segment, t);
        if (Math.hypot(p.x - at.x, p.y - at.y) <= r) return true;
      }
      // The path turns back between them; browsers round such a cusp.
      if (last.dx * sample.dx + last.dy * sample.dy <= 0)
        if (Math.hypot(x, y) <= r || Math.hypot(p.x - last.x, p.y - last.y) <= r) return true;
    }
    last = sample;
    along = next;
  }
  return false;
}

/** Whether `p` is on a stroke of half width `h`, dashes aside. */
function onStroke(
  contours: Contour[],
  p: Point,
  stroke: Pick<ResolvedStroke, 'cap' | 'join'>,
  h: number,
  slack: number,
): boolean {
  const r = h + slack;
  for (const { closed, line, runs, anchors } of contours) {
    // A closed contour of no length is a dot under a round or square cap.
    const dot = closed && line.length === 1 && stroke.cap !== 'butt' ? line[0] : undefined;
    if (dot && Math.hypot(p.x - dot.x, p.y - dot.y) <= r) return true;
    if (runs.some((run) => onRun(p, run, r, slack))) return true;
    for (const { v, arrive, leave } of anchors) {
      if (arrive && leave) {
        if (onJoin(p, v, arrive, leave, stroke.join, h, slack)) return true;
        continue;
      }
      // An end of an open contour.
      const out = closed ? undefined : (arrive ?? back(leave));
      if (!out || stroke.cap === 'butt') continue;
      const along = (p.x - v.x) * out.x + (p.y - v.y) * out.y;
      const across = Math.abs((p.x - v.x) * out.y - (p.y - v.y) * out.x);
      if (stroke.cap === 'round') {
        if (Math.hypot(p.x - v.x, p.y - v.y) <= r) return true;
      } else if (along >= -slack && along <= r && across <= r) return true;
    }
  }
  return false;
}

/** How far outside the outline a layer can be picked. */
function hitReach(closed: boolean, strokes: LayerPaint['strokes'], tolerance: number): number {
  let reach = 0;
  for (const { width, align, join, cap } of strokes) {
    if (closed && align === 'inside') continue;
    const h = closed && align === 'outside' ? width : width / 2;
    const corner = join === 'miter' ? MITER_LIMIT : 1;
    reach = Math.max(reach, h * Math.max(corner, !closed && cap === 'square' ? Math.SQRT2 : 1));
  }
  return reach + Math.max(0, tolerance);
}

/**
 * Whether a point is on what the layer paints: its fill area, or its stroke
 * band with its joins and caps. A layer with no paint at all can still be
 * picked on its outline. Dashes and shadows are not considered.
 */
export function hitOutline(
  outline: Outline,
  paint: Pick<LayerPaint, 'fills' | 'strokes'>,
  p: Point,
  tolerance = 0,
): boolean {
  const closed = isClosedOutline(outline);
  // A stroke reaches this far from its path, an aligned one inwards too.
  const band = paint.strokes.map((s) => (closed && s.align !== 'center' ? s.width : s.width / 2));
  const reach = Math.max(0, ...band) + Math.max(0, tolerance) + FLATNESS;
  const curves = outline.subpaths.reduce((n, sub) => n + sub.points.length, 0);
  const limit = Math.max(16, Math.floor(HIT_STEPS / Math.max(1, curves)));
  const contours = outline.subpaths.map((sub) => contour(sub, p, reach, limit));
  const filled = paint.fills.length > 0;
  const inside = contourFill(contours, outline.fillRule, p);
  if (filled && inside) return true;
  const round = { cap: 'round', join: 'round' } as const;
  const edge = () => onStroke(contours, p, round, 0, tolerance);
  if (paint.strokes.length === 0) return edge();
  if (filled && edge()) return true;
  return paint.strokes.some((stroke) => {
    if (!closed || stroke.align === 'center')
      return onStroke(contours, p, stroke, stroke.width / 2, tolerance);
    // An aligned stroke is a double-width one, cut to one side of the outline.
    const side = stroke.align === 'inside' ? inside : !inside;
    return side ? onStroke(contours, p, stroke, stroke.width, tolerance) : edge();
  });
}

/** The control hull contains every point of the curves, even beyond the layer box. */
function controlBox(subpaths: readonly Subpath[], sx: number, sy: number) {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const sub of subpaths)
    for (const point of sub.points)
      for (const q of [point, point.in, point.out]) {
        if (!q) continue;
        left = Math.min(left, q.x);
        top = Math.min(top, q.y);
        right = Math.max(right, q.x);
        bottom = Math.max(bottom, q.y);
      }
  // An empty path has no hull. Its initial infinities must never reach the
  // transform or the spatial index, even when it has a non-empty layer box.
  if (left > right) return;
  return { left: left * sx, right: right * sx, top: top * sy, bottom: bottom * sy };
}

/** The same conservative local box for indexing and the exact picker's early exit. */
function strokeBox(resolved: ResolvedNode, strokes: LayerPaint['strokes'], tolerance: number) {
  const { node, width, height } = resolved;
  const reach = Math.max(hitReach(false, strokes, tolerance), hitReach(true, strokes, tolerance));
  const hull =
    node.type === 'path'
      ? controlBox(
          node.subpaths as Subpath[],
          drawnScale(node.width, width),
          drawnScale(node.height, height),
        )
      : { left: 0, top: 0, right: width, bottom: height };
  if (!hull) return;
  return {
    left: hull.left - reach,
    top: hull.top - reach,
    right: hull.right + reach,
    bottom: hull.bottom + reach,
  };
}

export function vectorReach(doc: DesignDocument, resolved: ResolvedNode) {
  return strokeBox(resolved, layerPaint(doc, resolved.node).strokes, 0);
}

/**
 * The `contains` option of the layout's `hitTest`: shapes and paths are picked
 * on their paint, everything else keeps the box test. A point out of reach of
 * the layer's box is answered before any curve is looked at.
 */
export function vectorContains(
  doc: DesignDocument,
): (node: ResolvedNode, local: Point, tolerance: number) => boolean | undefined {
  return (resolved, local, tolerance) => {
    const { node } = resolved;
    if (node.type !== 'shape' && node.type !== 'path') return undefined;
    const paint = layerPaint(doc, node);
    const box = strokeBox(resolved, paint.strokes, tolerance);
    if (!box) return false;
    const { left, right, top, bottom } = box;
    if (!(local.x >= left && local.x <= right && local.y >= top && local.y <= bottom)) return false;
    const outline = nodeOutline(doc, node, resolved);
    return outline ? hitOutline(outline, paint, local, tolerance) : undefined;
  };
}
