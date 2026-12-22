/** Writing a shown box into a draft: sizes, sizing modes and constraints. */
import { DESIGN_LIMITS } from '../../design/limits.js';
import { childIds } from '../../design/tree.js';
import type { DesignNode, LayoutContainer, LayoutItem } from '../../design/types.js';
import { finite, isUpright, tidy } from '../geometry/index.js';
import { authorBox, type BoxSize, type Rect } from './author.js';
import { constrain, horizontalAnchor, verticalAnchor } from './constraints.js';
import { type Draft, SAME } from './draft.js';
import { EPSILON } from './flex.js';
import type { Axis, ResolvedLayout, ResolvedNode } from './types.js';

export const AXES: readonly Axis[] = ['width', 'height'];
const round = (value: number) => tidy(value, 4);

export function inRange(values: number[]): boolean {
  return values.every((v) => Number.isFinite(v) && Math.abs(v) <= DESIGN_LIMITS.coordinate);
}

/** `layoutItem` with changes; `null` when nothing is left, which removes the field. */
export function withItem(node: DesignNode, changes: Partial<Record<keyof LayoutItem, unknown>>) {
  const next: Record<string, unknown> = { ...node.layoutItem, ...changes };
  for (const [key, value] of Object.entries(next)) if (value === undefined) delete next[key];
  return Object.keys(next).length === 0 ? null : next;
}

/** The fields of `box` that differ from the node, rounded for storage. */
export function changed(node: DesignNode, box: Partial<Rect>): Record<string, number> {
  const props: Record<string, number> = {};
  for (const field of ['x', 'y', 'width', 'height'] as const) {
    const value = box[field];
    if (value !== undefined && Math.abs(value - node[field]) >= EPSILON)
      props[field] = round(value);
  }
  return props;
}

export const sizeOf = (node: DesignNode | ResolvedNode): BoxSize => ({
  width: Math.max(0, finite(node.width)),
  height: Math.max(0, finite(node.height)),
});

/** Whether a stretching parent, not the layer itself, decides this axis. */
export function stretched(layout: ResolvedLayout, node: ResolvedNode, axis: Axis): boolean {
  const parent = node.parent === null ? undefined : layout.nodes.get(node.parent);
  const cross = parent?.layout?.mode === 'row' ? 'height' : 'width';
  // A rotated layer is a rigid block, which nothing stretches.
  if (!isUpright(finite(node.node.rotation))) return false;
  return node.inFlow && parent?.layout?.align === 'stretch' && axis === cross && node.auto[axis];
}

/** Set a sizing mode to `fixed`. */
export function pin(draft: Draft, id: string, axis: Axis): void {
  draft.set(id, { layoutItem: withItem(draft.node(id), { [axis]: 'fixed' }) });
}

/**
 * Stop a container from wrapping, which its stored layout does and an
 * instance's cannot. A wrapping column aligns across its line and a single
 * column across its width, so `line` becomes that width through the padding.
 */
export function unwrap(draft: Draft, id: string, line?: number): boolean {
  const node = draft.node(id) as DesignNode & { layout?: LayoutContainer };
  if (!node.layout?.wrap) return false;
  const { wrap: _, ...layout } = node.layout;
  const shown = draft.before.nodes.get(id);
  const padding = shown?.layout?.padding;
  if (line !== undefined && shown && padding) {
    const spare = shown.width - padding.left - padding.right - line;
    if (spare >= SAME)
      layout.padding = [padding.top, round(padding.right + spare), padding.bottom, padding.left];
    else if (spare <= -SAME)
      draft.warn(id, 'layers wider than this one move across it without wrapping', {
        axis: 'width',
        applied: 'no wrap',
      });
  }
  draft.set(id, { layout });
  draft.warn(id, 'the layer no longer wraps, to keep its lines where they are shown', {
    applied: 'no wrap',
  });
  return true;
}

/**
 * Store the box of a layer outside auto layout so that the `axes` of `want`
 * show. An axis in `keep` leaves the stored size alone.
 */
export function place(
  draft: Draft,
  key: string,
  want: Rect,
  axes: readonly Axis[],
  keep: Partial<Record<Axis, boolean>>,
  layout: ResolvedLayout = draft.layout(),
): void {
  const shown = layout.nodes.get(key) as ResolvedNode;
  const node = draft.node(key);
  const parent = shown.parent === null ? undefined : layout.nodes.get(shown.parent);
  const none = { width: 0, height: 0 };
  const { box, dropped } = authorBox(
    want,
    {
      from: parent ? sizeOf(draft.node(parent.key)) : none,
      to: parent ? sizeOf(parent) : none,
      constraints: node.constraints,
      stored: { x: finite(node.x), y: finite(node.y), ...sizeOf(node) },
      keep,
    },
    axes,
  );
  const props: Record<string, unknown> = changed(node, box);
  if (dropped.length > 0) {
    const constraints = { ...node.constraints };
    for (const axis of dropped) {
      delete constraints[axis === 'width' ? 'horizontal' : 'vertical'];
      draft.warn(key, `no ${axis} constraint value keeps the shown position`, {
        axis,
        applied: 'the constraint was removed',
      });
    }
    props.constraints = Object.keys(constraints).length > 0 ? constraints : null;
  }
  draft.set(key, props);
}

/**
 * A container's stored size went from `from` to `to`: rewrite the layers it
 * places by constraints so they are still shown as before.
 */
export function rebase(
  draft: Draft,
  id: string,
  from: BoxSize,
  layout: ResolvedLayout,
  depth = 0,
): void {
  // A file that skipped validation may loop.
  if (depth > DESIGN_LIMITS.treeDepth) return;
  const parent = draft.node(id);
  const to = sizeOf(parent);
  if (from.width === to.width && from.height === to.height) return;
  for (const childId of childIds(parent)) {
    const child = draft.node(childId);
    // Which layers a container places does not depend on any size.
    const shown = layout.nodes.get(childId);
    if (!child || !shown || shown.inFlow) continue;
    const old = sizeOf(child);
    const x = constrain(
      horizontalAnchor(child.constraints),
      { position: child.x, size: child.width },
      from.width,
      to.width,
    );
    const y = constrain(
      verticalAnchor(child.constraints),
      { position: child.y, size: child.height },
      from.height,
      to.height,
    );
    const props = changed(child, {
      x: x.position,
      y: y.position,
      width: x.size,
      height: y.size,
    });
    if (!inRange(Object.values(props))) continue;
    draft.set(childId, props);
    rebase(draft, childId, old, layout, depth + 1);
  }
}
