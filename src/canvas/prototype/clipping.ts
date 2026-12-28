/** SVG clips retain the source of everything behind them. Restrict the handoff before serialization. */
import { apply, type Point } from '../geometry/affine.js';
import type { PreparedFrame } from '../io/export-frame.js';
import { paintedBox, type Rect } from '../render/painted.js';
import type { SceneItem } from '../render/resolved.js';
import { itemMatrix } from '../render/scene-svg.js';
import { layerPaint } from '../vector/paint.js';
import { flatten } from '../vector/path.js';
import { rectangleSubpath } from '../vector/primitives.js';

const corners = ({ x, y, width, height }: Rect): Point[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
];

/** Intersect with each inward half-plane of a clockwise convex boundary.
 * For text and hotspots even one cut corner is a refusal. */
function clip(points: Point[], boundary: Point[], whole: boolean, tolerance = 1e-7): Point[] {
  let a = boundary.at(-1);
  if (!a) return [];
  for (const b of boundary) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    a = b;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const depth = (p: Point) => (dx * (p.y - b.y) - dy * (p.x - b.x)) / length;
    if (whole) {
      if (points.some((p) => depth(p) < -tolerance)) return [];
      continue;
    }
    let prev = points.at(-1);
    if (!prev) return [];
    let from = depth(prev);
    const kept: Point[] = [];
    for (const p of points) {
      const to = depth(p);
      if (from < 0 !== to < 0) {
        const t = from / (from - to);
        kept.push({ x: prev.x + t * (p.x - prev.x), y: prev.y + t * (p.y - prev.y) });
      }
      if (to >= 0) kept.push(p);
      prev = p;
      from = to;
    }
    points = kept;
  }
  return points;
}

function visible(frame: PreparedFrame, item: SceneItem, box: Rect, whole: boolean): boolean {
  let polygon = corners(box);
  let current = item;
  // Keep only the surviving polygon as we move to each parent. Intersections
  // with separate clip boxes can all be positive and still have no area in common.
  while (true) {
    const matrix = itemMatrix(current);
    polygon = polygon.map((p) => apply(matrix, p));
    if (!current.shown.parent) {
      // atOrigin rounds the viewport's origin and size independently to
      // four decimals. Only its outer edge can accumulate both half units.
      polygon = clip(polygon, corners(current.shown.bounds), whole, 1e-4);
      break;
    }
    const parent = frame.layers.get(current.shown.parent)?.item;
    if (!parent) return false;
    if (parent.shown.clip) {
      const { width, height } = parent.shown;
      if (!(width > 0 && height > 0)) return false;
      const { radii } = layerPaint(frame.document, parent.node);
      // Chords lie inside the rounded corners. Bound their number even for large radii.
      const boundary = flatten(
        rectangleSubpath(parent.shown, radii),
        Math.max(0.01, Math.max(...radii) / 256),
      );
      polygon = clip(polygon, boundary, whole);
      if (!polygon.length) return false;
    }
    current = parent;
  }
  // An edge or point shared with a clip has no usable area. Shift the origin
  // before taking cross products to avoid cancellation on far-away artboards.
  const base = polygon[0];
  if (!base) return false;
  let area = 0;
  let prev = base;
  for (const p of polygon) {
    area += (prev.x - base.x) * (p.y - base.y) - (prev.y - base.y) * (p.x - base.x);
    prev = p;
  }
  return Math.abs(area) > 1e-6;
}

export function hotspotFits(frame: PreparedFrame, item: SceneItem): boolean {
  const { width, height } = item.shown;
  return visible(frame, item, { x: 0, y: 0, width, height }, true);
}

export function paintReachesScreen(frame: PreparedFrame, item: SceneItem): boolean {
  if (!visible(frame, item, paintedBox(frame.document, item), false)) return false;
  // A text box or shadow can reach the screen while an entire run is hidden.
  if (item.text)
    for (const line of item.text.lines)
      for (const f of line.fragments) {
        if (f.tab || f.gap || !f.shaped.trim()) continue;
        const y = f.ink ? line.baseline - f.ink.above : item.text.ink.top;
        const bottom = f.ink ? line.baseline + f.ink.below : item.text.ink.bottom;
        const lean = f.style.italic ? f.style.fontSize / 4 : 0;
        if (
          !visible(
            frame,
            item,
            { x: f.x - lean, y, width: f.width + 2 * lean, height: bottom - y },
            true,
          )
        )
          return false;
      }
  return true;
}
