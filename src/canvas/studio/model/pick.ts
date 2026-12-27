/** A spatial index belongs to one resolved scene and disappears with that revision. */
import { type HitOptions, hitAmong } from '../../layout/hit.js';
import { nearby } from '../../render/nearby.js';
import { mapped, type Rect } from '../../render/painted.js';
import type { ResolvedScene } from '../../render/resolved.js';
import { vectorContains, vectorReach } from '../../vector/bounds-hit.js';
import type { Point } from './view.js';

function index(scene: ResolvedScene) {
  const { nodes } = scene.layout;
  const keys = [...nodes.keys()];
  let exhaustive = false;
  const near = nearby(keys, (key) => {
    const item = nodes.get(key);
    if (!item || item.hidden) return;
    const { node } = item;
    let bounds = item.bounds;
    if (node.type === 'path' || (node.type === 'shape' && node.strokes?.length)) {
      const box = vectorReach(scene.document, item);
      if (!box) return;
      const { left, top, right, bottom } = box;
      bounds = mapped(item.matrix, { x: left, y: top, width: right - left, height: bottom - top });
    }
    // A very small authored path resized by layout can overflow its scale.
    // Never let a non-finite edge invalidate the rest of a branch.
    const { x, y, width, height } = bounds;
    if (![x, y, x + width, y + height].every(Number.isFinite)) {
      exhaustive = true;
      return;
    }
    return bounds;
  });
  return (area: Rect) => {
    if (exhaustive) return keys;
    const found = near(area); // Bounds are evaluated lazily on the first query.
    return exhaustive ? keys : found;
  };
}

const indexes = new WeakMap<ResolvedScene, ReturnType<typeof index>>();

export function pick(
  scene: ResolvedScene,
  point: Point,
  options: Omit<HitOptions, 'contains'> = {},
) {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;
  let near = indexes.get(scene);
  if (!near) {
    near = index(scene);
    indexes.set(scene, near);
  }
  // The transform can turn the corners of the local tolerance square out by
  // sqrt(2). Include numerical slack even at zero tolerance. The exact test
  // still decides clipping, paint order, instance boundaries and locks.
  const pad = Math.SQRT2 * Math.max(0, options.tolerance ?? 0) + 0.00001;
  const keys = near({ x: point.x - pad, y: point.y - pad, width: 2 * pad, height: 2 * pad });
  return hitAmong(
    scene.layout,
    point,
    { ...options, contains: vectorContains(scene.document) },
    keys,
  );
}
