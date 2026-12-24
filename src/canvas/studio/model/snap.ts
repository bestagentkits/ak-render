/** Snapping to edges, centres and guides. Positions are world units. */
import type { Bounds } from '../../../design/geometry.js';

export interface Guides {
  x: number[];
  y: number[];
}

export interface Snap {
  dx: number;
  dy: number;
  /** The lines snapped to, to draw. */
  lines: Guides;
}

const lines = (from: number, size: number) => [from, from + size / 2, from + size];

function nearest(moving: number[], targets: number[], threshold: number) {
  let delta = 0;
  let best = threshold + 1e-9;
  let line: number | undefined;
  for (const to of targets)
    for (const from of moving) {
      const d = to - from;
      if (Math.abs(d) < best) {
        best = Math.abs(d);
        delta = d;
        line = to;
      }
    }
  return { delta, line };
}

/** The lines something can snap to: the edges and centres of `boxes`, and the guides. */
export function snapTargets(boxes: Iterable<Bounds>, guides: Guides): Guides {
  const x = [...guides.x];
  const y = [...guides.y];
  for (const box of boxes) {
    x.push(...lines(box.x, box.width));
    y.push(...lines(box.y, box.height));
  }
  return { x, y };
}

/** How far to move `box` so that its nearest edge or centre lands on a target. */
export function snapBounds(box: Bounds, targets: Guides, threshold: number): Snap {
  const x = nearest(lines(box.x, box.width), targets.x, threshold);
  const y = nearest(lines(box.y, box.height), targets.y, threshold);
  return {
    dx: x.delta,
    dy: y.delta,
    lines: {
      x: x.line === undefined ? [] : [x.line],
      y: y.line === undefined ? [] : [y.line],
    },
  };
}

/** The same for one dragged point, such as a resize handle. */
export function snapPoint(
  point: { x: number; y: number },
  targets: Guides,
  threshold: number,
): Snap {
  return snapBounds({ x: point.x, y: point.y, width: 0, height: 0 }, targets, threshold);
}
