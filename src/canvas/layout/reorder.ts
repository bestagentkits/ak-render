/** Where a layer dragged within its auto layout belongs, and the `move` that puts it there. */
import { childIds, nodeOf, parentIndex } from '../../design/tree.js';
import type { DesignDocument } from '../../design/types.js';
import { finite, type Point, rotatedSize } from '../geometry/index.js';
import { Draft, type EditResult, editable, isRefusal, refuse, unchanged } from './draft.js';
import { EPSILON } from './flex.js';
import type { MeasureText, ResolvedLayout, ResolvedNode } from './types.js';

interface Sibling {
  key: string;
  middle: number;
  line: number;
  from: number;
  to: number;
}

/**
 * Where a layer dragged within its auto layout belongs. `point` is the pointer
 * in the parent's space; `index` is that of the `move` command.
 */
export function reorderTarget(
  layout: ResolvedLayout,
  id: string,
  point: Point,
): { parent: string; index: number; changed: boolean } | undefined {
  const moving = layout.nodes.get(id);
  const parent = moving?.parent == null ? undefined : layout.nodes.get(moving.parent);
  if (!moving?.inFlow || !parent?.layout) return undefined;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;
  const row = parent.layout.mode === 'row';
  const main = row ? point.x : point.y;
  const cross = row ? point.y : point.x;

  const siblings: Sibling[] = [];
  for (const key of parent.children) {
    const node = layout.nodes.get(key) as ResolvedNode;
    if (!node.inFlow) continue;
    const box = rotatedSize(node.width, node.height, finite(node.node.rotation));
    const x = node.x + node.width / 2;
    const y = node.y + node.height / 2;
    const half = (row ? box.height : box.width) / 2;
    const at = row ? y : x;
    siblings.push({
      key,
      middle: row ? x : y,
      line: node.line ?? 0,
      from: at - half,
      to: at + half,
    });
  }
  const own = siblings.findIndex((s) => s.key === id);
  const lines = new Map<number, { from: number; to: number }>();
  for (const s of siblings) {
    const line = lines.get(s.line);
    lines.set(s.line, {
      from: Math.min(line?.from ?? s.from, s.from),
      to: Math.max(line?.to ?? s.to, s.to),
    });
  }
  // The nearest line; the layer's own line wins a tie.
  let target = (siblings[own] as Sibling).line;
  const distance = (line: number) => {
    const { from, to } = lines.get(line) as { from: number; to: number };
    return Math.max(0, from - cross, cross - to);
  };
  for (const line of lines.keys()) if (distance(line) < distance(target) - EPSILON) target = line;

  let before = 0;
  for (const [i, s] of siblings.entries()) {
    if (i === own) continue;
    // A pointer level with a sibling keeps the present order of the two.
    const past = Math.abs(main - s.middle) < EPSILON ? i < own : main > s.middle;
    if (s.line < target || (s.line === target && past)) before += 1;
    else break;
  }

  const others = siblings.filter((s) => s.key !== id);
  const list = parent.children.filter((key) => key !== id);
  const next = others[before];
  const last = others[others.length - 1];
  const current = parent.children.indexOf(id);
  const index = next ? list.indexOf(next.key) : last ? list.indexOf(last.key) + 1 : current;
  // Hidden or detached siblings do not count, so compare the order of the flow.
  return { parent: parent.key, index, changed: own !== before };
}

/** Reorder a layer dragged within its auto layout: one `move`, or nothing. */
export function reorderCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  id: string,
  point: Point,
  measure: MeasureText,
): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  const target = reorderTarget(layout, id, point);
  if (!target) return refuse('LAYOUT_TARGET', id, 'this layer is not in an auto layout');
  const { parent, index, changed: moved } = target;
  const holder = nodeOf(doc, parent);
  const listed = layout.nodes.get(parent)?.children;
  if (
    parentIndex(doc).get(id) !== parent ||
    !holder ||
    childIds(holder).join('\n') !== listed?.join('\n')
  )
    return refuse('LAYOUT_TARGET', id, 'the layout is older than the design; resolve it again');
  if (!moved) return unchanged();
  const move = { type: 'move' as const, id, parent, index };
  return new Draft(doc, id, measure).verify(move);
}
