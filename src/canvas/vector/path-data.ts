/**
 * SVG path data to and from editable subpaths. Every command is read; arcs and
 * quadratics become cubics. Writing uses only `M`, `L`, `C` and `Z`, so what is
 * written reads back as the same points (to four decimals).
 */
import type { PathPoint } from '../../design/types.js';
import { tidy } from '../geometry/index.js';
import { segmentsOf } from './path.js';
import type { Point, Subpath } from './types.js';

export const formatNumber = (value: number): string => String(tidy(value, 4));
const pair = (p: Point) => `${formatNumber(p.x)} ${formatNumber(p.y)}`;

export function formatPathData(subpaths: readonly Subpath[]): string {
  const out: string[] = [];
  for (const sub of subpaths) {
    const first = sub.points[0];
    if (!first) continue;
    out.push(`M${pair(first)}`);
    const segments = segmentsOf(sub);
    segments.forEach((s, i) => {
      // `Z` draws a straight closing segment by itself.
      if (s.straight && sub.closed && i === segments.length - 1) return;
      out.push(s.straight ? `L${pair(s.to)}` : `C${pair(s.c1)} ${pair(s.c2)} ${pair(s.to)}`);
    });
    if (sub.closed) out.push('Z');
  }
  return out.join('');
}

export interface PathDataLimits {
  points: number;
  subpaths: number;
}

export interface ParsedPathData {
  subpaths: Subpath[];
  /** Set when reading stopped early; what was read before is kept. */
  error?: 'syntax' | 'too-many-points' | 'too-many-subpaths' | 'not-finite';
}

const COMMANDS = new Set(['M', 'L', 'H', 'V', 'C', 'S', 'Q', 'T', 'A', 'Z']);
const NUMBER = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const SPACE = /[\s,]*/y;

/** Cubic pieces of an elliptical arc (SVG implementation notes, endpoint form). */
export function arcToCubics(
  from: Point,
  rx: number,
  ry: number,
  degrees: number,
  large: boolean,
  sweep: boolean,
  to: Point,
): { c1: Point; c2: Point; to: Point }[] {
  let a = Math.abs(rx);
  let b = Math.abs(ry);
  if (a === 0 || b === 0) return [{ c1: from, c2: to, to }];
  const phi = (degrees * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from.x - to.x) / 2;
  const dy = (from.y - to.y) / 2;
  const x = cos * dx + sin * dy;
  const y = -sin * dx + cos * dy;
  const excess = (x * x) / (a * a) + (y * y) / (b * b);
  if (excess > 1) {
    a *= Math.sqrt(excess);
    b *= Math.sqrt(excess);
  }
  const under = a * a * y * y + b * b * x * x;
  const radicand = under === 0 ? 0 : Math.max(0, (a * a * b * b - under) / under);
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(radicand);
  const cx0 = (factor * a * y) / b;
  const cy0 = (-factor * b * x) / a;
  const cx = cos * cx0 - sin * cy0 + (from.x + to.x) / 2;
  const cy = sin * cx0 + cos * cy0 + (from.y + to.y) / 2;
  const angle = (px: number, py: number) => Math.atan2((py - cy0) / b, (px - cx0) / a);
  const start = angle(x, y);
  let delta = angle(-x, -y) - start;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  const pieces = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-7));
  const step = delta / pieces;
  const k = (4 / 3) * Math.tan(step / 4);
  const map = (u: number, v: number): Point => ({
    x: cx + cos * a * u - sin * b * v,
    y: cy + sin * a * u + cos * b * v,
  });
  return Array.from({ length: pieces }, (_, i) => {
    const t1 = start + i * step;
    const t2 = t1 + step;
    return {
      c1: map(Math.cos(t1) - k * Math.sin(t1), Math.sin(t1) + k * Math.cos(t1)),
      c2: map(Math.cos(t2) + k * Math.sin(t2), Math.sin(t2) - k * Math.cos(t2)),
      to: i === pieces - 1 ? to : map(Math.cos(t2), Math.sin(t2)),
    };
  });
}

class Stop {
  constructor(readonly why: NonNullable<ParsedPathData['error']>) {}
}

export function parsePathData(
  data: string,
  limits: PathDataLimits = { points: 20_000, subpaths: 1_000 },
): ParsedPathData {
  const subpaths: Subpath[] = [];
  let points = 0;
  let open: Subpath | undefined;
  let start: Point = { x: 0, y: 0 };
  let here: Point = { x: 0, y: 0 };
  /** The second control of the last cubic, or the control of the last quadratic. */
  let cubic: Point | undefined;
  let quadratic: Point | undefined;
  let position = 0;
  let command = '';

  const skip = () => {
    SPACE.lastIndex = position;
    SPACE.exec(data);
    position = SPACE.lastIndex;
  };
  const number = (): number => {
    skip();
    NUMBER.lastIndex = position;
    const found = NUMBER.exec(data);
    if (!found) throw new Stop('syntax');
    position = NUMBER.lastIndex;
    const value = Number(found[0]);
    if (!Number.isFinite(value)) throw new Stop('not-finite');
    return value;
  };
  // Arc flags are single digits and may be written without separators.
  const flag = (): boolean => {
    skip();
    const c = data[position];
    if (c !== '0' && c !== '1') throw new Stop('syntax');
    position += 1;
    return c === '1';
  };
  const add = (point: PathPoint) => {
    points += 1;
    if (points > limits.points) throw new Stop('too-many-points');
    (open as Subpath).points.push(point);
  };
  const begin = (at: Point) => {
    if (subpaths.length >= limits.subpaths) throw new Stop('too-many-subpaths');
    open = { closed: false, points: [] };
    subpaths.push(open);
    start = at;
    add({ x: at.x, y: at.y });
  };
  const line = (to: Point) => {
    if (!open) begin(here);
    add({ x: to.x, y: to.y });
    here = to;
  };
  const curve = (c1: Point, c2: Point, to: Point) => {
    if (!open) begin(here);
    const last = (open as Subpath).points.at(-1) as PathPoint;
    if (c1.x !== last.x || c1.y !== last.y) last.out = c1;
    const next: PathPoint = { x: to.x, y: to.y };
    if (c2.x !== to.x || c2.y !== to.y) next.in = c2;
    add(next);
    here = to;
  };
  const close = () => {
    if (!open) return;
    open.closed = true;
    const first = open.points[0] as PathPoint;
    const last = open.points.at(-1) as PathPoint;
    // A drawn return to the start is the closing segment, not another point.
    // A loop made of one curve keeps both ends: one point has no segment.
    if (
      (open.points.length > 2 || (open.points.length === 2 && !first.out && !last.in)) &&
      Math.abs(last.x - first.x) < 1e-6 &&
      Math.abs(last.y - first.y) < 1e-6
    ) {
      open.points.pop();
      points -= 1;
      if (last.in) first.in = last.in;
    }
    open = undefined;
    here = start;
  };

  try {
    for (;;) {
      skip();
      if (position >= data.length) break;
      const letter = data[position] as string;
      if (COMMANDS.has(letter.toUpperCase())) {
        command = letter;
        position += 1;
      } else if (!command || command.toUpperCase() === 'Z') throw new Stop('syntax');
      const kind = command.toUpperCase();
      if (subpaths.length === 0 && kind !== 'M') throw new Stop('syntax');
      const relative = command !== kind;
      const from = here;
      const xy = (): Point => {
        const x = number();
        const y = number();
        return relative ? { x: from.x + x, y: from.y + y } : { x, y };
      };
      const mirrored = (control: Point | undefined): Point =>
        control ? { x: 2 * from.x - control.x, y: 2 * from.y - control.y } : from;
      let nextCubic: Point | undefined;
      let nextQuadratic: Point | undefined;
      const quad = (control: Point, to: Point) => {
        const toward = (p: Point) => ({
          x: p.x + ((control.x - p.x) * 2) / 3,
          y: p.y + ((control.y - p.y) * 2) / 3,
        });
        curve(toward(from), toward(to), to);
        nextQuadratic = control;
      };
      if (kind === 'M') {
        const to = xy();
        open = undefined;
        here = to;
        begin(to);
        // Further pairs after a move are lines.
        command = relative ? 'l' : 'L';
      } else if (kind === 'Z') close();
      else if (kind === 'L') line(xy());
      else if (kind === 'H') {
        const x = number();
        line({ x: relative ? from.x + x : x, y: from.y });
      } else if (kind === 'V') {
        const y = number();
        line({ x: from.x, y: relative ? from.y + y : y });
      } else if (kind === 'C') {
        const c1 = xy();
        const c2 = xy();
        curve(c1, c2, xy());
        nextCubic = c2;
      } else if (kind === 'S') {
        const c1 = mirrored(cubic);
        const c2 = xy();
        curve(c1, c2, xy());
        nextCubic = c2;
      } else if (kind === 'Q') {
        const control = xy();
        quad(control, xy());
      } else if (kind === 'T') {
        const control = mirrored(quadratic);
        quad(control, xy());
      } else {
        const rx = number();
        const ry = number();
        const degrees = number();
        const large = flag();
        const sweep = flag();
        const to = xy();
        if (to.x !== from.x || to.y !== from.y)
          for (const piece of arcToCubics(from, rx, ry, degrees, large, sweep, to))
            curve(piece.c1, piece.c2, piece.to);
      }
      cubic = nextCubic;
      quadratic = nextQuadratic;
    }
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    return { subpaths: subpaths.filter((s) => s.points.length > 0), error: error.why };
  }
  return { subpaths };
}
