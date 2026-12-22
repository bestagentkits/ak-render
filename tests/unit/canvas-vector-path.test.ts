import { describe, expect, it } from 'vitest';
import {
  arcToCubics,
  deletePoint,
  ellipseSubpath,
  evaluate,
  formatPathData,
  insertPoint,
  moveHandle,
  movePoint,
  parsePathData,
  pathBounds,
  rectangleSubpath,
  type Subpath,
  segmentsOf,
  setPointKind,
  shapeOutline,
} from '../../src/canvas/vector/index.js';

const limits = { points: 1000, subpaths: 100 };
const parse = (d: string) => parsePathData(d, limits);
const curve: Subpath[] = [
  {
    closed: false,
    points: [
      { x: 0, y: 0, out: { x: 0, y: 40 } },
      { x: 60, y: 0, in: { x: 60, y: 40 } },
    ],
  },
];
const sample = (sub: Subpath) =>
  segmentsOf(sub).flatMap((s) => Array.from({ length: 21 }, (_, i) => evaluate(s, i / 20)));

describe('curves', () => {
  it('bounds the drawn curve, not its handles', () => {
    expect(pathBounds(curve)).toEqual({ x: 0, y: 0, width: 60, height: 30 });
  });

  it('adds a point without changing what is drawn', () => {
    const split = insertPoint(curve, { subpath: 0, segment: 0 }, 0.3);
    expect(split?.point).toEqual({ subpath: 0, point: 1 });
    const parts = segmentsOf(split?.subpaths[0] as Subpath);
    const whole = segmentsOf(curve[0] as Subpath)[0];
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const a = evaluate(parts[0] as never, t);
      const b = evaluate(whole as never, t * 0.3);
      expect(a.x).toBeCloseTo(b.x, 9);
      expect(a.y).toBeCloseTo(b.y, 9);
    }
    expect(
      deletePoint(split?.subpaths as Subpath[], { subpath: 0, point: 1 })[0]?.points,
    ).toHaveLength(2);
    expect(deletePoint(curve, { subpath: 0, point: 0 })).toEqual([]);
    expect(insertPoint(curve, { subpath: 0, segment: 1 }, 0.5)).toBeUndefined();
  });

  it('stops mirroring a handle pair that a new point shortens on one side', () => {
    const ends: Subpath[] = [
      {
        closed: false,
        points: [
          { x: 0, y: 0 },
          { x: 30, y: 0, in: { x: 20, y: 9 }, out: { x: 40, y: -9 }, kind: 'symmetric' },
        ],
      },
    ];
    const split = insertPoint(ends, { subpath: 0, segment: 0 }, 0.5);
    expect(split?.subpaths[0]?.points[2]).toMatchObject({ kind: 'smooth', out: { x: 40, y: -9 } });
  });

  it('keeps smooth and mirrored handles, and breaks them on request', () => {
    const start: Subpath[] = [
      {
        closed: false,
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 0, in: { x: 8, y: 0 }, out: { x: 16, y: 0 }, kind: 'smooth' },
        ],
      },
    ];
    const ref = { subpath: 0, point: 1 };
    const pointOf = (s: Subpath[]) => s[0]?.points[1];
    expect(pointOf(moveHandle(start, ref, 'out', { x: 10, y: 6 }))?.in).toEqual({ x: 10, y: -2 });
    expect(
      pointOf(moveHandle(setPointKind(start, ref, 'symmetric'), ref, 'out', { x: 10, y: 6 }))?.in,
    ).toEqual({ x: 10, y: -6 });
    const broken = pointOf(moveHandle(start, ref, 'out', { x: 10, y: 6 }, { independent: true }));
    expect(broken).toMatchObject({ kind: 'corner', in: { x: 8, y: 0 } });
    expect(pointOf(movePoint(start, ref, { x: 20, y: 5 }))).toMatchObject({
      in: { x: 18, y: 5 },
      out: { x: 26, y: 5 },
    });
    expect(pointOf(setPointKind(start, ref, 'sharp'))).toEqual({ x: 10, y: 0 });
    expect(start[0]?.points[1]?.out).toEqual({ x: 16, y: 0 });
  });
});

describe('path data', () => {
  it('reads every command and writes what it reads', () => {
    const all =
      'm10 10 h20 v20 l-5 5 c1 2 3 4 5 6 s7 8 9 10 q1 2 3 4 t5 6 a5 5 0 0 1 10 0 z M0 0 L1 1';
    const first = parse(all);
    expect(first.error).toBeUndefined();
    const written = formatPathData(first.subpaths);
    expect(written).toMatch(/^[MLCZ0-9 .-]+$/);
    expect(formatPathData(parse(written).subpaths)).toBe(written);
    expect(first.subpaths.map((s) => s.closed)).toEqual([true, false]);
  });

  it('turns an arc into cubics that stay on the circle', () => {
    const parts = arcToCubics({ x: 0, y: 50 }, 50, 50, 0, false, true, { x: 100, y: 50 });
    const sub = parse('M0 50A50 50 0 0 1 100 50').subpaths[0] as Subpath;
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const p of sample(sub))
      expect(Math.abs(Math.hypot(p.x - 50, p.y - 50) - 50)).toBeLessThan(0.02);
    expect(Math.min(...sample(sub).map((p) => p.y))).toBeCloseTo(0, 1);
  });

  it('keeps what came before an error and refuses past a limit', () => {
    expect(parse('M0 0L5 5 L?').error).toBe('syntax');
    expect(parse('M0 0L5 5 L?').subpaths[0]?.points).toHaveLength(2);
    expect(parsePathData(`M0 0${'L1 1'.repeat(10)}`, { points: 5, subpaths: 1 }).error).toBe(
      'too-many-points',
    );
    expect(parsePathData('M0 0L1 1M2 2L3 3', { points: 9, subpaths: 1 }).error).toBe(
      'too-many-subpaths',
    );
    expect(parse('M0 0L1e999 0').error).toBeDefined();
  });
});

describe('primitives', () => {
  const size = { width: 100, height: 60 };
  it('fills the box and shrinks radii that do not fit', () => {
    for (const shape of ['rectangle', 'ellipse'] as const) {
      const box = pathBounds(shapeOutline({ shape, radii: [500, 500, 500, 500] }, size).subpaths);
      expect(box?.width).toBeCloseTo(100, 6);
      expect(box?.height).toBeCloseTo(60, 6);
    }
    expect(rectangleSubpath(size).points).toHaveLength(4);
    expect(ellipseSubpath(size).points).toHaveLength(4);
    const star = shapeOutline({ shape: 'star', radii: [0, 0, 0, 0] }, size).subpaths[0];
    expect(star?.points).toHaveLength(10);
  });
});
