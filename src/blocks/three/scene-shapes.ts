/**
 * The geometry of the scene primitives, in the object's own space and matching
 * the sizes the runtime builds them with (`geometryFor` in `runtime/entry.js`).
 * Pure arithmetic: the still poster projects these points.
 */

import type { Vec3 } from './scene-fallback.js';

const TURN = Math.PI * 2;

/** Points of a circle of `radius` in the plane the two axes name, `steps` around. */
export function circle(radius: number, steps: number, plane: 'xy' | 'xz', offset = 0): Vec3[] {
  return Array.from({ length: steps }, (_, index): Vec3 => {
    const angle = (index / steps) * TURN;
    const a = Math.cos(angle) * radius;
    const b = Math.sin(angle) * radius;
    return plane === 'xy' ? [a, b, offset] : [a, offset, b];
  });
}

/** The centre line of a (2,3) torus knot, the path Three.js sweeps its tube along. */
export function torusKnot(radius: number, steps: number): Vec3[] {
  return Array.from({ length: steps }, (_, index): Vec3 => {
    const u = (index / steps) * 2 * TURN;
    const q = (3 / 2) * u;
    const reach = radius * (2 + Math.cos(q)) * 0.5;
    return [reach * Math.cos(u), reach * Math.sin(u), radius * Math.sin(q) * 0.5];
  });
}

/** One flat face: its corners and the direction it looks. */
export interface Face {
  readonly corners: readonly Vec3[];
  readonly normal: Vec3;
}

const BOX_FACES: readonly Face[] = [
  {
    normal: [0, 1, 0],
    corners: [
      [-1, 1, -1],
      [1, 1, -1],
      [1, 1, 1],
      [-1, 1, 1],
    ],
  },
  {
    normal: [0, -1, 0],
    corners: [
      [-1, -1, -1],
      [-1, -1, 1],
      [1, -1, 1],
      [1, -1, -1],
    ],
  },
  {
    normal: [1, 0, 0],
    corners: [
      [1, -1, -1],
      [1, -1, 1],
      [1, 1, 1],
      [1, 1, -1],
    ],
  },
  {
    normal: [-1, 0, 0],
    corners: [
      [-1, -1, -1],
      [-1, 1, -1],
      [-1, 1, 1],
      [-1, -1, 1],
    ],
  },
  {
    normal: [0, 0, 1],
    corners: [
      [-1, -1, 1],
      [-1, 1, 1],
      [1, 1, 1],
      [1, -1, 1],
    ],
  },
  {
    normal: [0, 0, -1],
    corners: [
      [-1, -1, -1],
      [1, -1, -1],
      [1, 1, -1],
      [-1, 1, -1],
    ],
  },
];

/** The six faces of a box with these half edges. */
export function boxFaces(half: Vec3): Face[] {
  return BOX_FACES.map((face) => ({
    normal: face.normal,
    corners: face.corners.map((c): Vec3 => [c[0] * half[0], c[1] * half[1], c[2] * half[2]]),
  }));
}

const PHI = (1 + Math.sqrt(5)) / 2;
const ICO_POINTS: readonly Vec3[] = [
  [-1, PHI, 0],
  [1, PHI, 0],
  [-1, -PHI, 0],
  [1, -PHI, 0],
  [0, -1, PHI],
  [0, 1, PHI],
  [0, -1, -PHI],
  [0, 1, -PHI],
  [PHI, 0, -1],
  [PHI, 0, 1],
  [-PHI, 0, -1],
  [-PHI, 0, 1],
];
const ICO_FACES =
  '0,11,5 0,5,1 0,1,7 0,7,10 0,10,11 1,5,9 5,11,4 11,10,2 10,7,6 7,1,8 3,9,4 3,4,2 3,2,6 3,6,8 3,8,9 4,9,5 2,4,11 6,2,10 8,6,7 9,8,1';

/** The twenty faces of an icosahedron of this radius. */
export function icosahedronFaces(radius: number): Face[] {
  const scale = radius / Math.sqrt(1 + PHI * PHI);
  return ICO_FACES.split(' ').map((triple) => {
    const corners = triple.split(',').map((index): Vec3 => {
      const p = ICO_POINTS[Number(index)] as Vec3;
      return [p[0] * scale, p[1] * scale, p[2] * scale];
    });
    const sum = ([0, 1, 2] as const).map((axis) =>
      corners.reduce((total, corner) => total + corner[axis], 0),
    ) as Vec3;
    const length = Math.sqrt(sum[0] ** 2 + sum[1] ** 2 + sum[2] ** 2);
    return { corners, normal: [sum[0] / length, sum[1] / length, sum[2] / length] };
  });
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The outline around screen points (monotone chain), counter-clockwise from the leftmost. */
export function hull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const turn = (o: Point, a: Point, b: Point): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: readonly Point[]): Point[] => {
    const chain: Point[] = [];
    for (const point of list) {
      while (chain.length > 1 && turn(chain.at(-2) as Point, chain.at(-1) as Point, point) <= 0)
        chain.pop();
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}
