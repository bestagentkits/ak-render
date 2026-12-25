/**
 * The arithmetic of placing objects by hand: snapping, resizing a turned box,
 * turning, and keeping a move on the stage. Pure and in stage units, so the
 * editor's preview and the operation that writes the result cannot disagree.
 */

import { type Box, type Frame, round2, STAGE } from './stage.js';

/** The smallest side a resize by hand leaves. */
export const MIN_HAND_SIDE = 16;

export function unionBox(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}

/** The delta that keeps a box on the stage; a box already over an edge may go back. */
export function onStage(box: Box, dx: number, dy: number): { dx: number; dy: number } {
  const limit = (delta: number, start: number, size: number, stage: number): number =>
    Math.max(Math.min(0, -start), Math.min(delta, Math.max(0, stage - start - size)));
  return { dx: limit(dx, box.x, box.w, STAGE.width), dy: limit(dy, box.y, box.h, STAGE.height) };
}

/** A line the moved box lines up with: `axis` x is vertical, y horizontal. */
export interface Guide {
  axis: 'x' | 'y';
  at: number;
}

/** The edges and middle of the stage and of every box in `others`. */
function targets(others: readonly Box[], axis: 'x' | 'y'): number[] {
  const size = axis === 'x' ? 'w' : 'h';
  const stage = axis === 'x' ? STAGE.width : STAGE.height;
  return [
    0,
    stage / 2,
    stage,
    ...others.flatMap((b) => [b[axis], b[axis] + b[size] / 2, b[axis] + b[size]]),
  ];
}

/** The smallest shift, within `threshold`, that puts one of `points` on a target. */
export function snapPoints(
  points: readonly number[],
  others: readonly Box[],
  axis: 'x' | 'y',
  threshold: number,
): { shift: number; at?: number } {
  let best: { shift: number; at?: number } = { shift: 0 };
  let near = threshold;
  for (const at of targets(others, axis)) {
    for (const point of points) {
      const shift = at - point;
      if (Math.abs(shift) <= near && (best.at === undefined || Math.abs(shift) < near)) {
        best = { shift, at };
        near = Math.abs(shift);
      }
    }
  }
  return best;
}

/** Move `box` by a delta, then onto the nearest edge or middle of the others. */
export function snapMove(
  box: Box,
  dx: number,
  dy: number,
  others: readonly Box[],
  threshold: number,
): { dx: number; dy: number; guides: Guide[] } {
  const guides: Guide[] = [];
  const along = (axis: 'x' | 'y', delta: number): number => {
    const start = box[axis] + delta;
    const size = axis === 'x' ? box.w : box.h;
    const found = snapPoints([start, start + size / 2, start + size], others, axis, threshold);
    if (found.at !== undefined) guides.push({ axis, at: found.at });
    return round2(delta + found.shift);
  };
  return { dx: along('x', dx), dy: along('y', dy), guides };
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** `(x, y)` turned clockwise by `degrees`, on a stage whose y grows downwards. */
export function turnPoint(x: number, y: number, degrees: number): { x: number; y: number } {
  const [cos, sin] = [Math.cos(radians(degrees)), Math.sin(radians(degrees))];
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

/** Degrees as the source holds them: 0 to 359.99, two decimals. */
export function normalizeDegrees(degrees: number): number {
  const turned = round2(((degrees % 360) + 360) % 360);
  return turned >= 360 ? 0 : turned;
}

/**
 * The angle a turn by hand lands on: whole degrees, a multiple of 15 when asked,
 * and a quarter turn when within three degrees of one.
 */
export function snapAngle(degrees: number, mode: 'soft' | 'steps' | 'free'): number {
  if (mode === 'free') return normalizeDegrees(degrees);
  if (mode === 'steps') return normalizeDegrees(Math.round(degrees / 15) * 15);
  const quarter = Math.round(degrees / 90) * 90;
  return normalizeDegrees(Math.abs(degrees - quarter) <= 3 ? quarter : Math.round(degrees));
}

/** Whether the source can hold the frame: the unturned box lies on the stage. */
export const fitsStage = ({ x, y, w, h }: Box): boolean =>
  x >= 0 && y >= 0 && x + w <= STAGE.width && y + h <= STAGE.height;

/** Which side of each axis a resize handle pulls: -1 near, 1 far, 0 neither. */
export interface Pull {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

function pulled(frame: Frame, pull: Pull, dx: number, dy: number, ratio: boolean): Frame {
  const local = turnPoint(dx, dy, -frame.rotation);
  // The minimum holds for a pulled side, and never grows one already under it.
  const side = (size: number, way: number, by: number): number =>
    way === 0 ? size : Math.max(Math.min(MIN_HAND_SIDE, size), size + way * by);
  let w = side(frame.w, pull.x, local.x);
  let h = side(frame.h, pull.y, local.y);
  if (ratio && pull.x !== 0 && pull.y !== 0) {
    const scale = Math.max(w / frame.w, h / frame.h);
    w = frame.w * scale;
    h = frame.h * scale;
  }
  w = round2(w);
  h = round2(h);
  // The side or corner opposite the handle stays where it is on the slide.
  const shift = turnPoint(
    (pull.x * (w - frame.w)) / 2,
    (pull.y * (h - frame.h)) / 2,
    frame.rotation,
  );
  return {
    x: round2(frame.x + (frame.w - w) / 2 + shift.x),
    y: round2(frame.y + (frame.h - h) / 2 + shift.y),
    w,
    h,
    rotation: frame.rotation,
  };
}

/**
 * `frame` after one of its handles moved by `(dx, dy)` on the slide. The drag
 * stops where the source could no longer hold the box.
 */
export function resizeFrame(
  frame: Frame,
  pull: Pull,
  dx: number,
  dy: number,
  ratio = false,
): Frame {
  const full = pulled(frame, pull, dx, dy, ratio);
  if (fitsStage(full)) return full;
  let [low, high] = [0, 1];
  for (let i = 0; i < 24; i += 1) {
    const mid = (low + high) / 2;
    if (fitsStage(pulled(frame, pull, dx * mid, dy * mid, ratio))) low = mid;
    else high = mid;
  }
  return low === 0 ? frame : pulled(frame, pull, dx * low, dy * low, ratio);
}
