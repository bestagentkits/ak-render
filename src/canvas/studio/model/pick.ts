/** A spatial index belongs to one resolved scene and disappears with that revision. */
import { type HitOptions, hitAmong } from '../../layout/hit.js';
import { nearby } from '../../render/nearby.js';
import { mapped } from '../../render/painted.js';
import type { ResolvedScene } from '../../render/resolved.js';
import { vectorContains, vectorReach } from '../../vector/bounds-hit.js';
import type { Point } from './view.js';

function index(scene: ResolvedScene) {
  const { nodes } = scene.layout;
  return nearby([...nodes.keys()], (key) => {
    const item = nodes.get(key);
    if (!item || item.hidden) return;
    const { node } = item;
    if (node.type !== 'path' && !(node.type === 'shape' && node.strokes?.length))
      return item.bounds;
    const { left, top, right, bottom } = vectorReach(scene.document, item);
    return mapped(item.matrix, { x: left, y: top, width: right - left, height: bottom - top });
  });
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
