/**
 * The one rule for chart value labels, used by the web deck and the PowerPoint
 * export: a label that would leave its area, print over another label, a mark,
 * an axis number or a series line is left out.
 */

export interface Box {
  l: number;
  r: number;
  t: number;
  b: number;
}

export interface Point {
  x: number;
  y: number;
}

const boxesMeet = (a: Box, b: Box): boolean => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;

/** Whether the segment passes through the box (Liang-Barsky clipping). */
export function lineMeets(from: Point, to: Point, box: Box): boolean {
  let enter = 0;
  let leave = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q > 0;
    const at = q / p;
    if (p < 0) enter = Math.max(enter, at);
    else leave = Math.min(leave, at);
    return enter < leave;
  };
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return (
    clip(-dx, from.x - box.l) &&
    clip(dx, box.r - from.x) &&
    clip(-dy, from.y - box.t) &&
    clip(dy, box.b - from.y)
  );
}

export interface LabelSpace {
  /** Something a label may not cover. */
  block(box: Box): void;
  /** Words already in the drawing, such as an axis number. */
  write(box: Box): void;
  /** A series line or a tie through these points. */
  blockLine(points: readonly Point[]): void;
  /** Returns whether the label is clear, and if so takes its place. */
  claim(box: Box): boolean;
  /** Whether a segment would be drawn through words written or claimed. */
  strikes(from: Point, to: Point): boolean;
  /** Returns how to give up every place claimed from here on. */
  checkpoint(): () => void;
}

/** Labels are placed inside `area`. */
export function labelSpace(area: Box): LabelSpace {
  const blocked: Box[] = [];
  const lines: (readonly Point[])[] = [];
  const words: Box[] = [];
  return {
    checkpoint: () => {
      const taken = blocked.length;
      const written = words.length;
      const drawn = lines.length;
      return () => {
        blocked.length = taken;
        words.length = written;
        lines.length = drawn;
      };
    },
    block: (box) => {
      blocked.push(box);
    },
    write: (box) => {
      blocked.push(box);
      words.push(box);
    },
    blockLine: (points) => {
      lines.push(points);
    },
    strikes: (from, to) => words.some((box) => lineMeets(from, to, box)),
    claim: (box) => {
      const clear =
        box.l >= area.l &&
        box.r <= area.r &&
        box.t >= area.t &&
        box.b <= area.b &&
        !blocked.some((other) => boxesMeet(box, other)) &&
        !lines.some((points) =>
          points.some((to, i) => i > 0 && lineMeets(points[i - 1] as Point, to, box)),
        );
      // Neighbouring labels keep a small gap, so two numbers never read as one.
      if (clear) {
        blocked.push({ l: box.l - 2, r: box.r + 2, t: box.t, b: box.b });
        words.push(box);
      }
      return clear;
    },
  };
}

export type Side = 't' | 'b' | 'r' | 'l';

/**
 * Where the label of a line point may go, in order of preference. A spot that
 * is nearer to another point than to its own would read as that point's value
 * and is not offered.
 */
export function pointSpots(
  point: Point,
  width: number,
  height: number,
  others: readonly Point[],
): { side: Side; box: Box }[] {
  const { x, y } = point;
  const beside = (l: number): Box => ({ l, r: l + width, t: y - height / 2, b: y + height / 2 });
  const stacked = (t: number): Box => ({ l: x - width / 2, r: x + width / 2, t, b: t + height });
  const spots: { side: Side; box: Box }[] = [
    { side: 't', box: stacked(y - 6 - height) },
    { side: 'b', box: stacked(y + 6) },
    { side: 'r', box: beside(x + 8) },
    { side: 'l', box: beside(x - 8 - width) },
  ];
  return spots.filter(({ box }) => isOwn(box, point, others));
}

/** How far the middle of a box is from a point. */
export const distanceTo = (box: Box, point: Point): number =>
  Math.hypot((box.l + box.r) / 2 - point.x, (box.t + box.b) / 2 - point.y);

/** How many times nearer its own point a label is than a point of another series. */
const MARGIN = 1.25;

/**
 * Whether a label clearly reads as its own point's, not another series' one.
 * A rival in the same category needs no margin when the label is across its own
 * point from it: the two points then have their labels on opposite sides, and
 * the label is nearer its own however close the lines run.
 */
export function readsAsOwn(box: Box, own: Point, rivals: readonly Point[]): boolean {
  const distance = distanceTo(box, own);
  const dx = (box.l + box.r) / 2 - own.x;
  const dy = (box.t + box.b) / 2 - own.y;
  return rivals.every((rival) => {
    const across = rival.x === own.x && dx * (own.x - rival.x) + dy * (own.y - rival.y) > 0;
    const other = distanceTo(box, rival);
    return across ? other > distance : other >= MARGIN * distance;
  });
}

/** Nearer to its own point than to any other. */
function isOwn(box: Box, point: Point, others: readonly Point[]): boolean {
  const gap = (p: Point): number =>
    Math.hypot(Math.max(box.l - p.x, 0, p.x - box.r), Math.max(box.t - p.y, 0, p.y - box.b));
  return others.every((p) => gap(p) > gap(point));
}

/**
 * Spots up and to the side of a point, clear of a line that climbs or falls
 * steeply through it. PowerPoint has no such label position.
 */
export function diagonalSpots(
  point: Point,
  width: number,
  height: number,
  others: readonly Point[],
): Box[] {
  const { x, y } = point;
  return [x - 3 - width, x + 3]
    .map((l) => ({ l, r: l + width, t: y - 7 - height, b: y - 7 }))
    .filter((box) => isOwn(box, point, others));
}
