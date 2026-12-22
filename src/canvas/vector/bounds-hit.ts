/**
 * What a shape or path layer covers, in its own box space. Hit testing and
 * drawing take the outline from here, so a click lands where paint is.
 */
import type { DesignDocument, DesignNode } from '../../design/types.js';
import type { ResolvedNode } from '../layout/types.js';
import { type LayerPaint, layerPaint } from './paint.js';
import { flatten, scaleSubpaths } from './path.js';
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

/**
 * Whether a point is on what the layer paints: its fill area, or its stroke
 * band. A layer with no paint at all can still be picked on its outline.
 * Dashes and shadows are not considered.
 */
export function hitOutline(
  outline: Outline,
  paint: Pick<LayerPaint, 'fills' | 'strokes'>,
  p: Point,
  tolerance = 0,
): boolean {
  const filled = paint.fills.length > 0;
  const inside = insideFill(outline, p);
  if (filled && inside) return true;
  const distance = distanceToOutline(outline, p);
  const closed = isClosedOutline(outline);
  if (paint.strokes.length === 0) return distance <= tolerance;
  if (filled && distance <= tolerance) return true;
  return paint.strokes.some(({ width, align }) => {
    if (!closed || align === 'center') return distance <= width / 2 + tolerance;
    const side = align === 'inside' ? inside : !inside;
    return distance <= (side ? width : 0) + tolerance;
  });
}

/**
 * The `contains` option of the layout's `hitTest`: shapes and paths are picked
 * on their paint, everything else keeps the box test.
 */
export function vectorContains(
  doc: DesignDocument,
): (node: ResolvedNode, local: Point, tolerance: number) => boolean | undefined {
  return (resolved, local, tolerance) => {
    const outline = nodeOutline(doc, resolved.node, resolved);
    if (!outline) return undefined;
    return hitOutline(outline, layerPaint(doc, resolved.node), local, tolerance);
  };
}
