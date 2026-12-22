/**
 * What a shape or path layer covers, in its own box space. Hit testing and
 * drawing take the outline from here, so a click lands where paint is.
 */
import type { DesignDocument, DesignNode } from '../../design/types.js';
import type { ResolvedNode } from '../layout/types.js';
import { type LayerPaint, layerPaint, type ResolvedStroke } from './paint.js';
import { evaluate, flatten, scaleSubpaths, segmentsOf, stepsFor } from './path.js';
import { shapeOutline } from './primitives.js';
import type { Outline, Point, Size, Subpath } from './types.js';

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
  const sx = node.width > 0 ? size.width / node.width : 1;
  const sy = node.height > 0 ? size.height / node.height : 1;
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

/** A subpath as chords, with the places where SVG draws a join or a cap. */
interface Contour {
  closed: boolean;
  line: Point[];
  /** The anchors, by index into `line`, with the direction in and out. */
  anchors: { at: number; arrive?: Point; leave?: Point }[];
}

const unit = (from: Point, ...towards: Point[]): Point | undefined => {
  for (const to of towards) {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (length > 1e-9) return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  }
  return undefined;
};
const back = (d: Point | undefined): Point | undefined => d && { x: -d.x, y: -d.y };

/**
 * Curves whose control box, grown by `reach`, holds `p` are flattened. The
 * others are one chord: a curve and its chord lie in that box, so neither the
 * fill test nor the stroke test at `p` can tell them apart.
 */
function contour(sub: Subpath, p: Point, reach: number, limit: number): Contour {
  const segments = segmentsOf(sub).filter(
    (s) => !s.straight || Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y) > 1e-9,
  );
  const first = sub.points[0];
  const line: Point[] = first ? [{ x: first.x, y: first.y }] : [];
  const anchors: Contour['anchors'] = [];
  for (const s of segments) {
    const start = line.length - 1;
    const anchor = anchors.at(-1)?.at === start ? anchors.at(-1) : undefined;
    const leave = unit(s.from, s.c1, s.c2, s.to);
    if (anchor) anchor.leave = leave as Point;
    else anchors.push({ at: start, ...(leave ? { leave } : {}) });
    const near =
      !s.straight &&
      p.x >= Math.min(s.from.x, s.c1.x, s.c2.x, s.to.x) - reach &&
      p.x <= Math.max(s.from.x, s.c1.x, s.c2.x, s.to.x) + reach &&
      p.y >= Math.min(s.from.y, s.c1.y, s.c2.y, s.to.y) - reach &&
      p.y <= Math.max(s.from.y, s.c1.y, s.c2.y, s.to.y) + reach;
    if (near) {
      const steps = stepsFor(s, FLATNESS, limit);
      for (let i = 1; i <= steps; i += 1) line.push(evaluate(s, i / steps));
    } else line.push(s.to);
    const arrive = back(unit(s.to, s.c2, s.c1, s.from));
    anchors.push({ at: line.length - 1, ...(arrive ? { arrive } : {}) });
  }
  // A closed contour joins its end to its start.
  if (sub.closed && anchors.length > 1) {
    const end = anchors.pop() as Contour['anchors'][number];
    const start = anchors[0] as Contour['anchors'][number];
    if (end.arrive) start.arrive = end.arrive;
  }
  return { closed: sub.closed, line, anchors };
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

/** The unit vector from `a` to `b`, if they differ. */
function direction(a: Point, b: Point): Point | undefined {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  return length ? { x: (b.x - a.x) / length, y: (b.y - a.y) / length } : undefined;
}

/** In a convex polygon, or within `slack` of its edge. */
function inPolygon(p: Point, corners: Point[], slack: number): boolean {
  let left = false;
  let right = false;
  for (let i = 0; i < corners.length; i += 1) {
    const a = corners[i] as Point;
    const b = corners[(i + 1) % corners.length] as Point;
    const side = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (side > 0) left = true;
    else if (side < 0) right = true;
    if (slack > 0 && toSegment(p, a, b) <= slack) return true;
  }
  return !(left && right);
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

/** Whether `p` is on a stroke of half width `h`, dashes aside. */
function onStroke(
  contours: Contour[],
  p: Point,
  stroke: Pick<ResolvedStroke, 'cap' | 'join'>,
  h: number,
  slack: number,
): boolean {
  const r = h + slack;
  for (const { closed, line, anchors } of contours) {
    // A closed contour of no length is a dot under a round or square cap.
    const dot = closed && line.length === 1 && stroke.cap !== 'butt' ? line[0] : undefined;
    if (dot && Math.hypot(p.x - dot.x, p.y - dot.y) <= r) return true;
    for (let i = 0; i + 1 < line.length; i += 1) {
      const a = line[i] as Point;
      const b = line[i + 1] as Point;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      const along = ((p.x - a.x) * dx + (p.y - a.y) * dy) / length;
      const across = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / length;
      if (along >= -slack && along <= length + slack && across <= r) return true;
    }
    // Chords of one curve meet at slight angles. A bevel closes the gap on the
    // outer side without reaching past an end; a cusp is round.
    let next = 0;
    for (let i = 1; i + 1 < line.length; i += 1) {
      while (next < anchors.length && (anchors[next] as { at: number }).at < i) next += 1;
      if (anchors[next]?.at === i) continue;
      const v = line[i] as Point;
      if (Math.hypot(p.x - v.x, p.y - v.y) > r) continue;
      const before = direction(line[i - 1] as Point, v);
      const after = direction(v, line[i + 1] as Point);
      const smooth = before && after && before.x * after.x + before.y * after.y > 0.9;
      if (!smooth || onJoin(p, v, before, after, 'bevel', h, slack)) return true;
    }
    for (const { at, arrive, leave } of anchors) {
      const v = line[at] as Point;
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
  const reach = hitReach(closed, paint.strokes, tolerance) + FLATNESS;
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

/** Whether `p` is within `reach` of the box of an outline's points and handles. */
function nearBox(subpaths: readonly Subpath[], sx: number, sy: number, p: Point, reach: number) {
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
  return (
    p.x >= left * sx - reach &&
    p.x <= right * sx + reach &&
    p.y >= top * sy - reach &&
    p.y <= bottom * sy + reach
  );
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
    const subpaths = node.type === 'path' ? (node.subpaths as Subpath[]) : undefined;
    // Caps and joins can only widen this, so an open outline is assumed.
    const reach = Math.max(
      hitReach(false, paint.strokes, tolerance),
      hitReach(true, paint.strokes, tolerance),
    );
    const near = subpaths
      ? nearBox(
          subpaths,
          node.width > 0 ? resolved.width / node.width : 1,
          node.height > 0 ? resolved.height / node.height : 1,
          local,
          reach,
        )
      : local.x >= -reach &&
        local.x <= resolved.width + reach &&
        local.y >= -reach &&
        local.y <= resolved.height + reach;
    if (!near) return false;
    const outline = nodeOutline(doc, node, resolved);
    return outline ? hitOutline(outline, paint, local, tolerance) : undefined;
  };
}
