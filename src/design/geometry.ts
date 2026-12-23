/**
 * Coordinates: a node's `x`, `y` place its box in the parent's space; rotation
 * and flips turn it about the box centre. Matrices are `[a, b, c, d, e, f]` as
 * in SVG and canvas.
 */

import { ancestorIds, parentIndex } from './tree.js';
import type { DesignDocument, DesignNode, Point } from './types.js';

export type Matrix = [number, number, number, number, number, number];
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function apply(m: Matrix, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** Maps the node's own space (origin at its box corner) into its parent's. */
export function localMatrix(node: DesignNode): Matrix {
  const angle = ((node.rotation ?? 0) * Math.PI) / 180;
  const sx = node.flipX ? -1 : 1;
  const sy = node.flipY ? -1 : 1;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  const cx = node.width / 2;
  const cy = node.height / 2;
  return [a, b, c, d, node.x + cx - (a * cx + c * cy), node.y + cy - (b * cx + d * cy)];
}

/** Maps the node's own space into canvas coordinates. */
export function worldMatrix(
  doc: DesignDocument,
  id: string,
  parents: Map<string, string | null> = parentIndex(doc),
): Matrix {
  let matrix: Matrix = IDENTITY;
  for (const at of [...ancestorIds(parents, id)].reverse().concat(id)) {
    const node = doc.nodes[at];
    if (node) matrix = multiply(matrix, localMatrix(node));
  }
  return matrix;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Axis-aligned box of the node on the canvas. */
export function worldBounds(
  doc: DesignDocument,
  id: string,
  parents?: Map<string, string | null>,
): Bounds | undefined {
  const node = doc.nodes[id];
  if (!node) return undefined;
  const m = worldMatrix(doc, id, parents);
  const corners = [
    apply(m, { x: 0, y: 0 }),
    apply(m, { x: node.width, y: 0 }),
    apply(m, { x: 0, y: node.height }),
    apply(m, { x: node.width, y: node.height }),
  ];
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
