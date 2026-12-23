/** Box arithmetic for the resize and rotate handles, in the parent's space. */
import { apply } from '../../../design/geometry.js';
import { boxMatrix, invert, tidy } from '../../geometry/affine.js';
import type { Point } from './view.js';

export interface FrameBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
}

/** A handle as fractions of the box: `{0, 0}` is its top left corner. */
export interface Handle {
  fx: 0 | 0.5 | 1;
  fy: 0 | 0.5 | 1;
}

export const HANDLES: Record<string, Handle> = {
  nw: { fx: 0, fy: 0 },
  n: { fx: 0.5, fy: 0 },
  ne: { fx: 1, fy: 0 },
  e: { fx: 1, fy: 0.5 },
  se: { fx: 1, fy: 1 },
  s: { fx: 0.5, fy: 1 },
  sw: { fx: 0, fy: 1 },
  w: { fx: 0, fy: 0.5 },
};

export const MIN_SIZE = 1;

/** `value`, or `was` itself when the two differ only by arithmetic noise. */
const same = (value: number, was: number) => (Math.abs(value - was) < 1e-9 ? was : tidy(value, 3));

/**
 * The box after dragging `handle` to `pointer`. The opposite side stays where
 * it is, or the centre does; rotation and flips are kept.
 */
export function resizeBox(
  box: FrameBox,
  handle: Handle,
  pointer: Point,
  options: {
    keepAspect?: boolean;
    centred?: boolean;
    /** Dimensions that no handle may change. */
    fixed?: { width?: boolean; height?: boolean };
    /** Round a dimension that the handle changes to whole units. */
    whole?: { width?: boolean; height?: boolean };
  } = {},
): { x: number; y: number; width: number; height: number } {
  const matrix = boxMatrix(box);
  const inverse = invert(matrix);
  const unchanged = { x: box.x, y: box.y, width: box.width, height: box.height };
  if (!inverse) return unchanged;
  const local = apply(inverse, pointer);
  const fx = options.fixed?.width ? 0.5 : handle.fx;
  const fy = options.fixed?.height ? 0.5 : handle.fy;
  // A flat line stays flat until its flat side is dragged open.
  const least = (size: number) => (size === 0 ? 0 : MIN_SIZE);
  const axis = (f: number, at: number, size: number): number => {
    if (f === 0.5) return size;
    const moved = f === 1 ? at : size - at;
    // About the centre, both sides move.
    return Math.max(least(size), options.centred ? moved * 2 - size : moved);
  };
  let width = axis(fx, local.x, box.width);
  let height = axis(fy, local.y, box.height);
  if (options.keepAspect && box.width > 0 && box.height > 0) {
    const kx = width / box.width;
    const ky = height / box.height;
    const k = fx === 0.5 ? ky : fy === 0.5 ? kx : Math.max(kx, ky);
    width = Math.max(MIN_SIZE, box.width * k);
    height = Math.max(MIN_SIZE, box.height * k);
  }
  const whole = (size: number, was: number, asked: boolean | undefined) =>
    asked && size !== was ? Math.max(least(was), Math.round(size)) : size;
  width = whole(width, box.width, options.whole?.width);
  height = whole(height, box.height, options.whole?.height);
  // Where the centre goes, in the box's own frame.
  const along = (f: number, size: number, next: number) =>
    options.centred || f === 0.5 ? size / 2 : f === 1 ? next / 2 : size - next / 2;
  const centre = apply(matrix, {
    x: along(fx, box.width, width),
    y: along(fy, box.height, height),
  });
  return {
    x: same(centre.x - width / 2, box.x),
    y: same(centre.y - height / 2, box.y),
    width: same(width, box.width),
    height: same(height, box.height),
  };
}

/** Degrees in (-180, 180]. */
export function normalizeAngle(degrees: number): number {
  const d = ((degrees % 360) + 360) % 360;
  return tidy(d > 180 ? d - 360 : d, 3);
}

/** The rotation after dragging from `from` to `to` around `centre`. */
export function rotationFor(
  centre: Point,
  from: Point,
  to: Point,
  start: number,
  step = 0,
): number {
  const angle = (p: Point) => (Math.atan2(p.y - centre.y, p.x - centre.x) * 180) / Math.PI;
  const turned = start + angle(to) - angle(from);
  return normalizeAngle(step > 0 ? Math.round(turned / step) * step : turned);
}
