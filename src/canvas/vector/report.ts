/**
 * What a design asks for that this engine does not draw, named by layer id, so
 * that a preview or export can say so instead of losing it silently.
 */
import type { DesignDocument, DesignNode, InstanceNode, PathNode } from '../../design/types.js';
import { isKnownType } from '../../design/validate.js';
import { type LayerPaint, layerPaint, SHADOW_SPREAD_LIMIT } from './paint.js';
import { evaluate, segmentsOf } from './path.js';
import { PICTURE_SPREAD_LIMIT } from './svg.js';
import type { Point, Subpath } from './types.js';

export interface UnsupportedFeature {
  nodeId: string;
  /** The field or problem, such as `mask` or `token "brand" has no value`. */
  what: string;
}

/** Paint features of other design tools. A file may carry them; nothing draws them. */
const NOT_DRAWN = ['mask', 'masks', 'clipPath', 'effects', 'filter', 'blur', 'blendMode'];

function notDrawn(entry: unknown, path: string, say: (what: string) => void): void {
  if (typeof entry !== 'object' || entry === null) return;
  // A shadow's own blur is drawn.
  for (const field of NOT_DRAWN)
    if (Object.hasOwn(entry, field) && !(field === 'blur' && path.startsWith('shadows')))
      say(`${path}.${field}`);
}

type Entries = Partial<Record<'fills' | 'strokes' | 'shadows', unknown>>;

/** Paint features of a layer, or of what an instance overrides in one. */
function paintNotDrawn(layer: object, say: (what: string) => void): void {
  for (const field of NOT_DRAWN) if (Object.hasOwn(layer, field)) say(field);
  for (const list of ['fills', 'strokes', 'shadows'] as const) {
    const entries = (layer as Entries)[list];
    if (!Array.isArray(entries)) continue;
    entries.forEach((entry, i) => {
      notDrawn(entry, `${list}[${i}]`, say);
      notDrawn(entry?.paint, `${list}[${i}].paint`, say);
    });
  }
}

/** Chords a path is cut into to look for crossings; past this it is not decided. */
const CROSSING_CHORDS = 512;
const CHORDS_PER_CURVE = 8;

const turn = (a: Point, b: Point, c: Point) =>
  Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));

const spans = (a: number, b: number, c: number, d: number) =>
  Math.max(Math.min(a, b), Math.min(c, d)) <= Math.min(Math.max(a, b), Math.max(c, d));

/**
 * Whether a nonzero outline may have edges inside its filled area: it has more
 * than one subpath, crosses or touches itself, or is too long to tell.
 */
function mayCross(subpaths: readonly Subpath[]): boolean {
  if (subpaths.length > 1) return true;
  const sub = subpaths[0];
  if (!sub) return false;
  const points: Point[] = [];
  for (const segment of segmentsOf(sub)) {
    const steps = segment.straight ? 1 : CHORDS_PER_CURVE;
    if (!points.length) points.push(segment.from);
    for (let i = 1; i <= steps; i += 1) {
      const to = i === steps ? segment.to : evaluate(segment, i / steps);
      const last = points.at(-1) as Point;
      if (Math.hypot(to.x - last.x, to.y - last.y) > 1e-6) points.push(to);
    }
    if (points.length > CROSSING_CHORDS) return true;
  }
  // Filling closes it.
  const [first, last] = [points[0] as Point, points.at(-1) as Point];
  if (Math.hypot(first.x - last.x, first.y - last.y) > 1e-6) points.push(first);
  const count = points.length - 1;
  for (let i = 0; i < count; i += 1)
    for (let j = i + 2; j < count; j += 1) {
      if (i === 0 && j === count - 1) continue;
      const [a, b, c, d] = [points[i], points[i + 1], points[j], points[j + 1]] as Point[] as [
        Point,
        Point,
        Point,
        Point,
      ];
      if (
        spans(a.x, b.x, c.x, d.x) &&
        spans(a.y, b.y, c.y, d.y) &&
        turn(a, b, c) * turn(a, b, d) <= 0 &&
        turn(c, d, a) * turn(c, d, b) <= 0
      )
        return true;
    }
  return false;
}

/** A shadow drawn by shrinking takes a band off every edge, inner ones included. */
function mayShowSlits(node: PathNode, paint: LayerPaint): boolean {
  if (node.fillRule === 'evenodd' || !Array.isArray(node.subpaths)) return false;
  // An inside or outside stroke of a closed outline shrinks from every edge too.
  const banded =
    node.subpaths.every((sub) => sub.closed) && paint.strokes.some((s) => s.align !== 'center');
  if (!paint.fills.length && !banded) return false;
  const shrinks = paint.shadows.some((s) => (s.inset ? s.spread > 0 : s.spread < 0));
  return shrinks && mayCross(node.subpaths);
}

export function unsupportedFeatures(doc: DesignDocument): UnsupportedFeature[] {
  const out: UnsupportedFeature[] = [];
  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    const say = (what: string) => out.push({ nodeId, what });
    paintNotDrawn(node, say);
    if (!isKnownType(node.type)) say(`unknown layer type "${String(node.type).slice(0, 40)}"`);
    const paint = layerPaint(doc, node as DesignNode);
    // A layer with no paint of its own casts from what is drawn in it, as a picture does.
    const byPixels =
      node.type === 'image' ||
      (node.type !== 'shape' &&
        node.type !== 'path' &&
        !paint.fills.length &&
        !paint.strokes.length);
    const limit = byPixels ? PICTURE_SPREAD_LIMIT : SHADOW_SPREAD_LIMIT;
    if (paint.shadows.some((s) => Math.abs(s.spread) > limit)) say(`shadow spread above ${limit}`);
    if (node.type === 'path' && mayShowSlits(node as PathNode, paint))
      say('shrunk or inset shadow may show slits where the outline crosses or overlaps itself');
    for (const what of paint.unresolved) say(what);
    if (node.type !== 'instance') continue;
    const { overrides, nested } = node as InstanceNode;
    const patches = [
      ...Object.entries(overrides ?? {}).map(([target, o]) => ['overrides', target, o] as const),
      ...(nested ?? []).map((entry) => ['nested', entry.at, entry.override] as const),
    ];
    for (const [field, target, override] of patches) {
      const at = `${field}.${target.slice(0, 64)}`;
      paintNotDrawn(override, (what) => say(`${at}.${what}`));
      for (const what of layerPaint(doc, override as unknown as DesignNode).unresolved)
        say(`${at}: ${what}`);
    }
  }
  return out;
}
