/** Axis-aligned boxes. Shared by layout, hit testing and anything that frames content. */
import type { Bounds } from '../../design/geometry.js';
import { apply, type Matrix, type Point } from './affine.js';

export type { Bounds };

/** Axis-aligned box of a `width` by `height` rectangle mapped through `m`. */
export function boundsOf(m: Matrix, width: number, height: number): Bounds {
  const a = apply(m, { x: 0, y: 0 });
  const b = apply(m, { x: width, y: 0 });
  const c = apply(m, { x: 0, y: height });
  const d = apply(m, { x: width, y: height });
  const x = Math.min(a.x, b.x, c.x, d.x);
  const y = Math.min(a.y, b.y, c.y, d.y);
  return {
    x,
    y,
    width: Math.max(a.x, b.x, c.x, d.x) - x,
    height: Math.max(a.y, b.y, c.y, d.y) - y,
  };
}

/** Whether a rotation leaves the box axis-aligned with its sides unswapped. */
export function isUpright(degrees: number): boolean {
  return Math.abs(degrees % 180) < 1e-9;
}

/** Size of the axis-aligned box of a rotated rectangle. Quarter turns are exact. */
export function rotatedSize(
  width: number,
  height: number,
  degrees: number,
): { width: number; height: number } {
  const turn = ((degrees % 180) + 180) % 180;
  if (turn < 1e-9 || turn > 180 - 1e-9) return { width, height };
  if (Math.abs(turn - 90) < 1e-9) return { width: height, height: width };
  const angle = (turn * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  return { width: width * cos + height * sin, height: width * sin + height * cos };
}

export function union(boxes: Iterable<Bounds>): Bounds | undefined {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const box of boxes) {
    left = Math.min(left, box.x);
    top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  }
  return left > right ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
}

/** Edges count as inside. */
export function containsPoint(box: Bounds, p: Point): boolean {
  return p.x >= box.x && p.y >= box.y && p.x <= box.x + box.width && p.y <= box.y + box.height;
}

export function containsBounds(outer: Bounds, inner: Bounds): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function intersects(a: Bounds, b: Bounds): boolean {
  return (
    a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
  );
}
