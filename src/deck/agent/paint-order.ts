/**
 * The paint order a geometry lock protects: a locked object stays over or
 * under each object it overlaps. Objects it does not overlap may move freely.
 * Every write path uses this rule.
 */

import { canonicalStringify, type JsonValue } from '../../json.js';
import type { Frame } from '../stage.js';

export interface Layer {
  id: string;
  /** Carries a geometry lock. */
  locked: boolean;
  /** Undefined when the place is unknown, which counts as overlapping. */
  frame: Frame | undefined;
  object: object;
}

export interface Repaint {
  /** The geometry-locked object. */
  locked: string;
  /** The object now on its other side. */
  other: string;
}

/** The box a frame covers, rotation included. */
function bounds({ x, y, w, h, rotation = 0 }: Frame) {
  const turn = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))];
  const width = Math.max(w * cos + h * sin, 1);
  const height = Math.max(w * sin + h * cos, 1);
  const left = x + (w - width) / 2;
  const top = y + (h - height) / 2;
  return { left, top, right: left + width, bottom: top + height };
}

function overlap(a: Frame | undefined, b: Frame | undefined): boolean {
  if (a === undefined || b === undefined) return true;
  const [p, q] = [bounds(a), bounds(b)];
  return p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom;
}

const PLACEMENT = new Set(['id', 'slot', 'frame', 'step', 'animation', 'locks', 'hidden']);
const said = (object: object): string =>
  canonicalStringify(
    Object.fromEntries(
      Object.entries(object).filter(([name]) => !PLACEMENT.has(name)),
    ) as JsonValue,
  );

/** The pairs of one slide that changed sides while overlapping. */
export function repaints(before: readonly Layer[], after: readonly Layer[]): Repaint[] {
  const at = new Map(after.map((layer, index) => [layer.id, index]));
  // One removed and added again with the same content is the same object moved.
  const known = new Set(before.map((layer) => layer.id));
  const added = after.filter((layer) => !known.has(layer.id));
  for (const layer of before) {
    if (at.has(layer.id)) continue;
    const found = added.findIndex((candidate) => said(candidate.object) === said(layer.object));
    if (found < 0) continue;
    at.set(layer.id, after.indexOf(added[found] as Layer));
    added.splice(found, 1);
  }
  const out: Repaint[] = [];
  before.forEach((locked, i) => {
    const mine = at.get(locked.id);
    if (!locked.locked || mine === undefined) return;
    before.forEach((other, j) => {
      const theirs = at.get(other.id);
      if (i === j || theirs === undefined || j < i === theirs < mine) return;
      const now = after[theirs] as Layer;
      if (!overlap(locked.frame, other.frame) && !overlap(after[mine]?.frame, now.frame)) return;
      out.push({ locked: locked.id, other: now.id });
    });
  });
  return out;
}

export const repaintMessage = (moved: string, { locked, other }: Repaint): string =>
  `moving object "${moved}" would change what paints over or under "${locked}", which has a geometry lock; keep "${locked}" and "${other}" in their order`;
