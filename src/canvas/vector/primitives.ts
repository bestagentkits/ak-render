/**
 * Parametric shapes as outlines. A shape stays parametric in the document; this
 * is what it draws, and what it becomes when converted to a path.
 */
import type { PathPoint } from '../../design/types.js';
import type { Outline, Size, Subpath } from './types.js';

/** Control distance of a quarter ellipse drawn as one cubic. */
export const KAPPA = 0.5522847498307936;
export const DEFAULT_SIDES = { polygon: 3, star: 5 } as const;
export const DEFAULT_STAR_RATIO = 0.5;

export type Radii = [number, number, number, number];

/** Corner radii as drawn: clockwise from top left, scaled down together when they overlap. */
export function fitRadii(radii: Radii, { width, height }: Size): Radii {
  const [tl, tr, br, bl] = radii.map((r) => Math.max(0, r)) as Radii;
  const sides: [number, number][] = [
    [width, tl + tr],
    [height, tr + br],
    [width, br + bl],
    [height, bl + tl],
  ];
  const f = Math.min(1, ...sides.map(([side, sum]) => (sum > 0 ? Math.max(0, side) / sum : 1)));
  return [tl * f, tr * f, br * f, bl * f];
}

function closed(points: PathPoint[]): Subpath {
  return { closed: true, points };
}

export function rectangleSubpath(size: Size, radii: Radii = [0, 0, 0, 0]): Subpath {
  const { width: w, height: h } = size;
  const [tl, tr, br, bl] = fitRadii(radii, size);
  const k = 1 - KAPPA;
  const points: PathPoint[] = [];
  // Each rounded corner is two points joined by one cubic; a square one is one point.
  const corner = (r: number, a: PathPoint, b: PathPoint, square: PathPoint) => {
    if (r > 0) points.push(a, b);
    else points.push(square);
  };
  corner(
    tl,
    { x: 0, y: tl, out: { x: 0, y: tl * k } },
    { x: tl, y: 0, in: { x: tl * k, y: 0 } },
    { x: 0, y: 0 },
  );
  corner(
    tr,
    { x: w - tr, y: 0, out: { x: w - tr * k, y: 0 } },
    { x: w, y: tr, in: { x: w, y: tr * k } },
    { x: w, y: 0 },
  );
  corner(
    br,
    { x: w, y: h - br, out: { x: w, y: h - br * k } },
    { x: w - br, y: h, in: { x: w - br * k, y: h } },
    { x: w, y: h },
  );
  corner(
    bl,
    { x: bl, y: h, out: { x: bl * k, y: h } },
    { x: 0, y: h - bl, in: { x: 0, y: h - bl * k } },
    { x: 0, y: h },
  );
  return closed(points);
}

export function ellipseSubpath({ width: w, height: h }: Size): Subpath {
  const cx = w / 2;
  const cy = h / 2;
  const kx = cx * KAPPA;
  const ky = cy * KAPPA;
  const kind = 'symmetric' as const;
  return closed([
    { x: cx, y: 0, in: { x: cx - kx, y: 0 }, out: { x: cx + kx, y: 0 }, kind },
    { x: w, y: cy, in: { x: w, y: cy - ky }, out: { x: w, y: cy + ky }, kind },
    { x: cx, y: h, in: { x: cx + kx, y: h }, out: { x: cx - kx, y: h }, kind },
    { x: 0, y: cy, in: { x: 0, y: cy + ky }, out: { x: 0, y: cy - ky }, kind },
  ]);
}

/** Vertices on the ellipse of the box, from the top, clockwise. */
function ring({ width, height }: Size, count: number, radius: (i: number) => number): Subpath {
  return closed(
    Array.from({ length: count }, (_, i) => {
      const angle = (i * 2 * Math.PI) / count;
      return {
        x: (width / 2) * (1 + radius(i) * Math.sin(angle)),
        y: (height / 2) * (1 - radius(i) * Math.cos(angle)),
      };
    }),
  );
}

export interface ShapeParameters {
  shape: 'rectangle' | 'ellipse' | 'line' | 'polygon' | 'star';
  radii?: Radii;
  sides?: number;
  ratio?: number;
}

/** A `line` runs from the top left corner of its box to the bottom right one. */
export function shapeOutline(shape: ShapeParameters, size: Size): Outline {
  const sides = (fallback: number) =>
    Math.min(100, Math.max(3, Math.round(shape.sides ?? fallback)));
  let sub: Subpath;
  if (shape.shape === 'ellipse') sub = ellipseSubpath(size);
  else if (shape.shape === 'line')
    sub = {
      closed: false,
      points: [
        { x: 0, y: 0 },
        { x: size.width, y: size.height },
      ],
    };
  else if (shape.shape === 'polygon') sub = ring(size, sides(DEFAULT_SIDES.polygon), () => 1);
  else if (shape.shape === 'star') {
    const inner = Math.min(1, Math.max(0, shape.ratio ?? DEFAULT_STAR_RATIO));
    sub = ring(size, sides(DEFAULT_SIDES.star) * 2, (i) => (i % 2 ? inner : 1));
  } else sub = rectangleSubpath(size, shape.radii);
  return { subpaths: [sub], fillRule: 'nonzero' };
}
