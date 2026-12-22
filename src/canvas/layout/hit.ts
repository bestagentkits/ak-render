/**
 * Which layer is under a point or inside a marquee, on a resolved layout.
 * Points and rectangles are in canvas coordinates. Hidden layers are never
 * hit; layers with a geometry lock are skipped unless asked for.
 */
import { apply, type Bounds, containsBounds, invert, type Point } from '../geometry/index.js';
import type { ResolvedLayout, ResolvedNode } from './types.js';

export interface HitOptions {
  /** Slack around each box, in canvas units. */
  tolerance?: number;
  /**
   * Select within a container the user has entered: the result is its direct
   * child. `null` selects top-level layers. Omitted selects the deepest layer,
   * with an instance counting as one layer.
   */
  scope?: string | null;
  includeLocked?: boolean;
  /**
   * A finer test for shapes that do not fill their box, in the layer's own
   * space. `undefined` falls back to the box.
   */
  contains?: (node: ResolvedNode, local: Point, tolerance: number) => boolean | undefined;
}

export interface Hit {
  /** The layer to select. */
  key: string;
  /** The deepest layer under the point. */
  leaf: string;
  /** Keys from the top level to `leaf`. */
  path: string[];
}

export function pathOf(layout: ResolvedLayout, key: string): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  for (let at: string | null = key; at !== null && !seen.has(at); ) {
    const node = layout.nodes.get(at);
    if (!node) break;
    seen.add(at);
    path.push(at);
    at = node.parent;
  }
  return path.reverse();
}

function localPoint(node: ResolvedNode, p: Point): Point | undefined {
  const inverse = invert(node.matrix);
  return inverse && apply(inverse, p);
}

function inBox(node: ResolvedNode, p: Point, tolerance: number): boolean {
  return (
    p.x >= -tolerance &&
    p.y >= -tolerance &&
    p.x <= node.width + tolerance &&
    p.y <= node.height + tolerance
  );
}

const PAINTED = new Set([
  'artboard',
  'frame',
  'component',
  'text',
  'shape',
  'path',
  'image',
  'instance',
  'widget',
]);
const isUnknown = (type: string) => type !== 'group' && !PAINTED.has(type);

/** Layers that are only their children: clicking between them hits nothing. */
function hollow(node: ResolvedNode): boolean {
  const { type } = node.node;
  return type === 'group' || (isUnknown(type) && node.children.length > 0);
}

function covers(node: ResolvedNode, p: Point, options: HitOptions): boolean {
  const tolerance = Math.max(0, options.tolerance ?? 0);
  const local = localPoint(node, p);
  if (!local) return false;
  const finer = options.contains?.(node, local, tolerance);
  if (finer !== undefined) return finer;
  if (!inBox(node, local, tolerance)) return false;
  if (node.node.type !== 'shape' || node.node.shape !== 'ellipse') return true;
  const rx = node.width / 2 + tolerance;
  const ry = node.height / 2 + tolerance;
  if (rx === 0 || ry === 0) return true;
  return ((local.x - node.width / 2) / rx) ** 2 + ((local.y - node.height / 2) / ry) ** 2 <= 1;
}

/** Outermost instance on the path, as far as the entered scope allows. */
function atomic(layout: ResolvedLayout, path: string[], from: number): string {
  for (let i = from; i < path.length; i += 1)
    if (layout.nodes.get(path[i] as string)?.node.type === 'instance') return path[i] as string;
  return path[path.length - 1] as string;
}

/** The topmost layer at `point`. */
export function hitTest(
  layout: ResolvedLayout,
  point: Point,
  options: HitOptions = {},
): Hit | undefined {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;
  const keys = [...layout.nodes.keys()];
  const { scope } = options;
  // Tree order is paint order, so the last layer is on top.
  for (let i = keys.length - 1; i >= 0; i -= 1) {
    const node = layout.nodes.get(keys[i] as string) as ResolvedNode;
    if (node.hidden || hollow(node) || !covers(node, point, options)) continue;
    const path = pathOf(layout, node.key);
    const clipped = path.slice(0, -1).some((key) => {
      const ancestor = layout.nodes.get(key) as ResolvedNode;
      if (!ancestor.clip) return false;
      const local = localPoint(ancestor, point);
      return !local || !inBox(ancestor, local, 0);
    });
    if (clipped) continue;
    let target: string;
    if (scope === undefined) target = atomic(layout, path, 0);
    else {
      const at = scope === null ? -1 : path.indexOf(scope);
      if ((scope !== null && at < 0) || at + 1 >= path.length) continue;
      target = path[at + 1] as string;
    }
    if (!options.includeLocked && layout.nodes.get(target)?.locks.has('geometry')) continue;
    return { key: target, leaf: node.key, path };
  }
  return undefined;
}

/** Whether the box of `node`, however turned, overlaps the rectangle (separating axes). */
function overlaps(node: ResolvedNode, rect: Bounds): boolean {
  const corners = [
    { x: 0, y: 0 },
    { x: node.width, y: 0 },
    { x: node.width, y: node.height },
    { x: 0, y: node.height },
  ].map((p) => apply(node.matrix, p));
  const other = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height },
  ];
  const [a, b, c, d] = node.matrix;
  const axes: Point[] = [
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: a, y: b },
    { x: c, y: d },
  ];
  return axes.every((axis) => {
    const project = (points: Point[]) => points.map((p) => p.x * axis.x + p.y * axis.y);
    const one = project(corners);
    const two = project(other);
    return Math.min(...one) <= Math.max(...two) && Math.min(...two) <= Math.max(...one);
  });
}

export interface MarqueeOptions {
  /** Children of this layer are candidates; `null` or omitted means top-level layers. */
  scope?: string | null;
  mode?: 'intersect' | 'contain';
  includeLocked?: boolean;
}

/** Keys of the layers a marquee selects, back to front. */
export function marqueeSelect(
  layout: ResolvedLayout,
  rect: Bounds,
  options: MarqueeOptions = {},
): string[] {
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return [];
  const box = {
    x: Math.min(rect.x, rect.x + rect.width),
    y: Math.min(rect.y, rect.y + rect.height),
    width: Math.abs(rect.width),
    height: Math.abs(rect.height),
  };
  const scope = options.scope ?? null;
  const candidates = scope === null ? layout.roots : (layout.nodes.get(scope)?.children ?? []);
  return candidates.filter((key) => {
    const node = layout.nodes.get(key);
    if (!node || node.hidden) return false;
    if (!options.includeLocked && node.locks.has('geometry')) return false;
    return options.mode === 'contain' ? containsBounds(box, node.bounds) : overlaps(node, box);
  });
}
