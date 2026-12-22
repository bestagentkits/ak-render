/**
 * 2D affine maths for the canvas. Matrices are `[a, b, c, d, e, f]` as in SVG
 * and canvas. Pure and browser-safe; the conventions are those of the design
 * model (rotation clockwise in degrees about the box centre, then flips).
 */
import { apply, IDENTITY, localMatrix, type Matrix, multiply } from '../../design/geometry.js';
import type { DesignNode, Point } from '../../design/types.js';

export type { Matrix, Point };
export { apply, IDENTITY, multiply };

/** A node box in its parent's space. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
}

/** No computed coordinate or size leaves this range. */
export const COORDINATE_CAP = 1e9;

/** `value` when it is a finite number, clamped to the cap; else `fallback`. */
export function finite(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value > COORDINATE_CAP
    ? COORDINATE_CAP
    : value < -COORDINATE_CAP
      ? -COORDINATE_CAP
      : value;
}

/** Drops floating-point noise and `-0`, so equal layouts print equal numbers. */
export function tidy(value: number, places = 6): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale + 0;
}

/** Maps a box's own space (origin at its corner) into its parent's space. */
export function boxMatrix(box: Box): Matrix {
  // `localMatrix` reads only the box fields.
  return localMatrix({
    x: finite(box.x),
    y: finite(box.y),
    width: finite(box.width),
    height: finite(box.height),
    rotation: finite(box.rotation),
    flipX: box.flipX === true,
    flipY: box.flipY === true,
  } as DesignNode);
}

/** The inverse, or `undefined` when the matrix cannot be inverted. */
export function invert(m: Matrix): Matrix | undefined {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return undefined;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

/**
 * The `x`, `y` and `rotation` that make a box of this size and these flips have
 * the matrix `m` in its parent's space. `m` must be rigid (rotation, flips and
 * translation), which every chain of node matrices is. A mirrored `m` cannot be
 * expressed with the other flip parity and gives `undefined`.
 */
export function boxFromMatrix(
  m: Matrix,
  size: { width: number; height: number; flipX?: boolean; flipY?: boolean },
): { x: number; y: number; rotation: number } | undefined {
  const sx = size.flipX ? -1 : 1;
  const sy = size.flipY ? -1 : 1;
  if (Math.sign(m[0] * m[3] - m[1] * m[2]) !== sx * sy) return undefined;
  const rotation = (Math.atan2(m[1] * sx, m[0] * sx) * 180) / Math.PI;
  const centre = apply(m, { x: size.width / 2, y: size.height / 2 });
  return {
    x: centre.x - size.width / 2,
    y: centre.y - size.height / 2,
    rotation: rotation + 0,
  };
}
