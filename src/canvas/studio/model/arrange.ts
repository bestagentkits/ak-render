/**
 * Edits on one or several layers, as command batches: move, align, distribute,
 * restack, group, ungroup and detach. Each returns the whole batch or a reason
 * it cannot be done; nothing is applied here, so one batch is one undo step and
 * several layers are never left half changed.
 */
import { applyCommands } from '../../../design/commands/apply.js';
import type { Command } from '../../../design/commands/types.js';
import { apply, type Bounds, multiply } from '../../../design/geometry.js';
import { childIds, nodeOf } from '../../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../../design/types.js';
import { boxFromMatrix, boxMatrix, invert, type Matrix, tidy } from '../../geometry/affine.js';
import { boundsOf, union } from '../../geometry/bounds.js';
import { resizeCommands } from '../../layout/edit.js';
import { resolveLayout } from '../../layout/resolve.js';
import type { MeasureText, ResolvedLayout, ResolvedNode } from '../../layout/types.js';
import { inPaintOrder, normalizeSelection, sharedParent } from './selection.js';
import type { Point } from './view.js';

export type Arranged = { ok: true; commands: Command[] } | { ok: false; message: ArrangeRefusal };

/** A key of the message table, so the page can say it in the reader's language. */
export type ArrangeRefusal =
  | 'inFlow'
  | 'differentParents'
  | 'locked'
  | 'nothing'
  | 'notGroup'
  | 'wouldMove'
  | 'needThree';

const refuse = (message: ArrangeRefusal): Arranged => ({ ok: false, message });
const done = (commands: Command[]): Arranged => ({ ok: true, commands });

const shownOf = (layout: ResolvedLayout, id: string) => layout.nodes.get(id) as ResolvedNode;

/** A world displacement in the space of a layer's parent. */
export function toParentDelta(layout: ResolvedLayout, id: string, delta: Point): Point {
  const parent = layout.nodes.get(id)?.parent;
  const matrix = parent == null ? undefined : layout.nodes.get(parent)?.matrix;
  const inverse = matrix && invert(matrix);
  if (!inverse) return delta;
  return {
    x: inverse[0] * delta.x + inverse[2] * delta.y,
    y: inverse[1] * delta.x + inverse[3] * delta.y,
  };
}

/** Whether moving the stored position moves the shown one by the same amount. */
function plainPosition(node: DesignNode): boolean {
  const c = node.constraints;
  return (!c?.horizontal || c.horizontal === 'left') && (!c?.vertical || c.vertical === 'top');
}

/** Move each layer by its own world displacement. Layers in an auto layout stay. */
export function moveCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  moves: ReadonlyArray<readonly [string, Point]>,
  measure: MeasureText,
): Arranged {
  const commands: Command[] = [];
  let held = false;
  for (const [id, delta] of moves) {
    const node = nodeOf(doc, id);
    const shown = layout.nodes.get(id);
    if (!node || !shown) continue;
    if (shown.inFlow) {
      held = true;
      continue;
    }
    if (shown.locks.has('geometry')) return refuse('locked');
    const local = toParentDelta(layout, id, delta);
    if (Math.abs(local.x) < 1e-6 && Math.abs(local.y) < 1e-6) continue;
    if (plainPosition(node))
      commands.push({
        type: 'set',
        id,
        props: { x: tidy(node.x + local.x, 3), y: tidy(node.y + local.y, 3) },
      });
    else {
      const to = { x: tidy(shown.x + local.x, 3), y: tidy(shown.y + local.y, 3) };
      const result = resizeCommands(doc, layout, id, to, measure);
      if (!result.ok) return refuse('locked');
      commands.push(...result.commands);
    }
  }
  if (!commands.length && held) return refuse('inFlow');
  return done(commands);
}

export type AlignEdge = 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom';

const EDGE: Record<AlignEdge, [axis: 'x' | 'y', at: number]> = {
  left: ['x', 0],
  centre: ['x', 0.5],
  right: ['x', 1],
  top: ['y', 0],
  middle: ['y', 0.5],
  bottom: ['y', 1],
};

const at = (box: Bounds, axis: 'x' | 'y', f: number) =>
  box[axis] + (axis === 'x' ? box.width : box.height) * f;

/** Align several layers to their common box, or one layer to its parent. */
export function alignCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  ids: readonly string[],
  edge: AlignEdge,
  measure: MeasureText,
): Arranged {
  const chosen = normalizeSelection(doc, ids).filter((id) => layout.nodes.has(id));
  const only = chosen.length === 1 ? shownOf(layout, chosen[0] as string).parent : null;
  const frame =
    only == null
      ? union(chosen.map((id) => shownOf(layout, id).bounds))
      : layout.nodes.get(only)?.bounds;
  if (!frame || (chosen.length === 1 && only == null)) return refuse('nothing');
  const [axis, f] = EDGE[edge];
  const moves = chosen.map((id) => {
    const delta = { x: 0, y: 0 };
    delta[axis] = at(frame, axis, f) - at(shownOf(layout, id).bounds, axis, f);
    return [id, delta] as const;
  });
  return moveCommands(doc, layout, moves, measure);
}

/** Equal gaps between three or more layers; the outermost two stay. */
export function distributeCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  ids: readonly string[],
  axis: 'x' | 'y',
  measure: MeasureText,
): Arranged {
  const chosen = normalizeSelection(doc, ids).filter((id) => layout.nodes.has(id));
  if (chosen.length < 3) return refuse('needThree');
  const size = axis === 'x' ? 'width' : 'height';
  const boxes = chosen
    .map((id) => ({ id, box: shownOf(layout, id).bounds }))
    .sort((a, b) => at(a.box, axis, 0.5) - at(b.box, axis, 0.5));
  const first = boxes[0] as (typeof boxes)[number];
  const last = boxes[boxes.length - 1] as (typeof boxes)[number];
  const span = last.box[axis] + last.box[size] - first.box[axis];
  const gap = (span - boxes.reduce((sum, b) => sum + b.box[size], 0)) / (boxes.length - 1);
  let next = first.box[axis];
  const moves = boxes.map(({ id, box }) => {
    const delta = { x: 0, y: 0 };
    delta[axis] = next - box[axis];
    next += box[size] + gap;
    return [id, delta] as const;
  });
  return moveCommands(doc, layout, moves, measure);
}

export type Restack = 'front' | 'forward' | 'backward' | 'back';

/** Change the drawing order of layers among their siblings. */
export function restackCommands(
  doc: DesignDocument,
  ids: readonly string[],
  how: Restack,
): Arranged {
  const chosen = normalizeSelection(doc, ids);
  if (!chosen.length) return refuse('nothing');
  const parent = sharedParent(doc, chosen);
  if (parent === undefined) return refuse('differentParents');
  const siblings = parent === null ? doc.children : childIds(nodeOf(doc, parent) as DesignNode);
  const order = [...siblings];
  const marked = new Set(chosen);
  if (how === 'front' || how === 'back') {
    const rest = order.filter((id) => !marked.has(id));
    const moved = order.filter((id) => marked.has(id));
    order.splice(0, order.length, ...(how === 'front' ? [...rest, ...moved] : [...moved, ...rest]));
  } else {
    // One step past the next layer that is not selected, keeping their order.
    const step = how === 'forward' ? 1 : -1;
    const from = how === 'forward' ? order.length - 2 : 1;
    for (let i = from; i >= 0 && i < order.length; i -= step) {
      const id = order[i] as string;
      const other = order[i + step] as string;
      if (marked.has(id) && !marked.has(other)) {
        order[i + step] = id;
        order[i] = other;
      }
    }
  }
  const commands: Command[] = [];
  const now = [...siblings];
  for (const [index, id] of order.entries()) {
    if (now[index] === id) continue;
    now.splice(now.indexOf(id), 1);
    now.splice(index, 0, id);
    commands.push({ type: 'move', id, parent, index });
  }
  return done(commands);
}

/** The layer types that can hold other layers. */
export const HOLDERS: ReadonlySet<string> = new Set(['artboard', 'frame', 'component', 'group']);

/**
 * Put layers into another container, each staying where it is shown, or, with
 * `delta`, that far from it on the canvas. A container with auto layout places
 * them itself, at `index` in its flow.
 */
export function reparentCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  ids: readonly string[],
  parent: string | null,
  index: number,
  measure: MeasureText,
  delta: Point = { x: 0, y: 0 },
): Arranged {
  const picked = normalizeSelection(doc, ids).filter((id) => layout.nodes.has(id));
  const chosen = inPaintOrder(doc, picked);
  if (!chosen.length) return refuse('nothing');
  const holder = parent === null ? undefined : layout.nodes.get(parent);
  if (parent !== null && (!holder || !HOLDERS.has(holder.node.type))) return refuse('nothing');
  const inverse = holder ? invert(holder.matrix) : ([1, 0, 0, 1, 0, 0] as Matrix);
  if (!inverse) return refuse('wouldMove');
  const commands: Command[] = [];
  const wanted: Array<[string, Matrix]> = [];
  for (const [i, id] of chosen.entries()) {
    const shown = shownOf(layout, id);
    if (shown.locks.has('geometry')) return refuse('locked');
    const world = multiply([1, 0, 0, 1, delta.x, delta.y], shown.matrix);
    const local = multiply(inverse, world);
    let flipX = shown.node.flipX === true;
    const flipY = shown.node.flipY === true;
    const mirrored = local[0] * local[3] - local[1] * local[2] < 0;
    if (mirrored !== (flipX !== flipY)) flipX = !flipX;
    const size = { width: shown.width, height: shown.height, flipX, flipY };
    const box = boxFromMatrix(local, size);
    if (!box) return refuse('wouldMove');
    const rotation = tidy(box.rotation, 6);
    const props: Record<string, unknown> = {
      x: tidy(box.x, 6),
      y: tidy(box.y, 6),
      width: shown.width,
      height: shown.height,
    };
    if (rotation !== (shown.node.rotation ?? 0)) props.rotation = rotation;
    if (flipX !== (shown.node.flipX === true)) props.flipX = flipX;
    // Anchors were to the old parent.
    if (shown.node.constraints) props.constraints = null;
    // Joining a flow, a layer is placed by it.
    if (holder?.layout && shown.node.layoutItem?.absolute) {
      const { absolute: _, ...item } = shown.node.layoutItem;
      props.layoutItem = Object.keys(item).length ? item : null;
    }
    commands.push({ type: 'move', id, parent, index: index + i });
    commands.push({ type: 'set', id, props });
    wanted.push([id, world]);
  }
  const applied = applyCommands(doc, commands);
  if (!applied.ok) return refuse('locked');
  const after = resolveLayout(applied.document, measure);
  // A flow moves what joins it, and what was there; only a lock forbids that.
  if (holder?.layout) {
    const moved = [...layout.nodes].some(([key, was]) => {
      const is = after.nodes.get(key);
      if (!is || chosen.includes(key) || !was.locks.has('geometry')) return false;
      return was.matrix.some((v, i) => Math.abs(v - (is.matrix[i] as number)) > 0.02);
    });
    return moved ? refuse('locked') : done(commands);
  }
  const off = wanted.some(([id, world]) =>
    world.some((v, i) => Math.abs(v - (after.nodes.get(id)?.matrix[i] as number)) > 0.02),
  );
  return off ? refuse('wouldMove') : done(commands);
}

/**
 * Where in an auto layout's layers one dropped at `point`, in that frame's
 * space, goes: an index of the `move` command.
 */
export function flowIndex(
  layout: ResolvedLayout,
  parent: string,
  point: Point,
  moving: readonly string[],
): number {
  const holder = shownOf(layout, parent);
  const row = holder.layout?.mode === 'row';
  const main = row ? point.x : point.y;
  const cross = row ? point.y : point.x;
  const rest = holder.children.filter((key) => !moving.includes(key));
  const flow = rest.map((key) => shownOf(layout, key)).filter((node) => node.inFlow);
  const away = (node: ResolvedNode) => {
    const at = row ? node.y : node.x;
    return Math.max(0, at - cross, cross - at - (row ? node.height : node.width));
  };
  // The line of a wrapped flow that is nearest the pointer.
  let line = 0;
  let nearest = Number.POSITIVE_INFINITY;
  for (const node of flow)
    if (away(node) < nearest) {
      nearest = away(node);
      line = node.line ?? 0;
    }
  const next = flow.find((node) => {
    const own = node.line ?? 0;
    const middle = row ? node.x + node.width / 2 : node.y + node.height / 2;
    return own > line || (own === line && main <= middle);
  });
  const last = flow[flow.length - 1];
  return next ? rest.indexOf(next.key) : last ? rest.indexOf(last.key) + 1 : rest.length;
}

/** Every layer that stays, and is `watched`, is shown where and as large as before. */
function keepsPicture(
  doc: DesignDocument,
  layout: ResolvedLayout,
  commands: readonly Command[],
  measure: MeasureText,
  watched: (key: string, was: ResolvedNode) => boolean,
): boolean | 'refused' {
  const applied = applyCommands(doc, commands);
  if (!applied.ok) return 'refused';
  const after = resolveLayout(applied.document, measure);
  for (const [key, was] of layout.nodes) {
    const is = after.nodes.get(key);
    if (!is || !watched(key, was)) continue;
    const then = [...was.matrix, was.width, was.height];
    const now = [...is.matrix, is.width, is.height];
    if (then.some((v, i) => Math.abs(v - (now[i] as number)) > 0.02)) return false;
  }
  return true;
}

function checked(
  doc: DesignDocument,
  layout: ResolvedLayout,
  commands: Command[],
  measure: MeasureText,
  watched: (key: string, was: ResolvedNode) => boolean = () => true,
): Arranged {
  const kept = keepsPicture(doc, layout, commands, measure, watched);
  if (kept === 'refused') return refuse('locked');
  return kept ? done(commands) : refuse('wouldMove');
}

const freeId = (doc: DesignDocument, stem: string): string => {
  let n = 1;
  while (nodeOf(doc, `${stem}-${n}`)) n += 1;
  return `${stem}-${n}`;
};

/** A group around sibling layers, which keep their place on the canvas. */
export function groupCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  ids: readonly string[],
  measure: MeasureText,
): Arranged & { id?: string } {
  const chosen = normalizeSelection(doc, ids).filter((id) => layout.nodes.has(id));
  if (!chosen.length) return refuse('nothing');
  const parent = sharedParent(doc, chosen);
  if (parent === undefined) return refuse('differentParents');
  if (chosen.some((id) => shownOf(layout, id).inFlow)) return refuse('inFlow');
  const siblings = parent === null ? doc.children : childIds(nodeOf(doc, parent) as DesignNode);
  const ordered = siblings.filter((id) => chosen.includes(id));
  const box = union(
    ordered.map((id) => {
      const shown = shownOf(layout, id);
      return boundsOf(boxMatrix(boxOf(shown)), shown.width, shown.height);
    }),
  ) as Bounds;
  const id = freeId(doc, 'group');
  const group = {
    id,
    type: 'group',
    x: tidy(box.x, 3),
    y: tidy(box.y, 3),
    width: tidy(box.width, 3),
    height: tidy(box.height, 3),
    children: [],
  } as unknown as DesignNode;
  const top = siblings.indexOf(ordered[ordered.length - 1] as string) + 1;
  const commands: Command[] = [{ type: 'insert', parent, index: top, nodes: [group] }];
  for (const [index, member] of ordered.entries()) {
    const shown = shownOf(layout, member);
    const props: Record<string, unknown> = {
      x: tidy(shown.x - group.x, 6),
      y: tidy(shown.y - group.y, 6),
      width: shown.width,
      height: shown.height,
    };
    // Anchors were to the old parent.
    if (shown.node.constraints) props.constraints = null;
    commands.push({ type: 'move', id: member, parent: id, index });
    commands.push({ type: 'set', id: member, props });
  }
  return { ...checked(doc, layout, commands, measure), id };
}

export const boxOf = (shown: ResolvedNode) => ({
  ...shown.node,
  x: shown.x,
  y: shown.y,
  width: shown.width,
  height: shown.height,
});

/** Take the layers out of a group, keeping each where it is on the canvas. */
export function ungroupCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  id: string,
  measure: MeasureText,
): Arranged & { ids?: string[] } {
  const group = nodeOf(doc, id);
  const shown = layout.nodes.get(id);
  if (group?.type !== 'group' || !shown) return refuse('notGroup');
  if (shown.inFlow) return refuse('inFlow');
  const parent = shown.parent;
  const siblings = parent === null ? doc.children : childIds(nodeOf(doc, parent) as DesignNode);
  const start = siblings.indexOf(id);
  const outer: Matrix = boxMatrix(boxOf(shown));
  const commands: Command[] = [];
  const members = childIds(group);
  for (const [i, member] of members.entries()) {
    const child = shownOf(layout, member);
    const flipX = !!child.node.flipX !== !!group.flipX;
    const flipY = !!child.node.flipY !== !!group.flipY;
    const size = { width: child.width, height: child.height, flipX, flipY };
    const box = boxFromMatrix(multiply(outer, boxMatrix(boxOf(child))), size);
    if (!box) return refuse('wouldMove');
    const props: Record<string, unknown> = {
      x: tidy(box.x, 6),
      y: tidy(box.y, 6),
      width: child.width,
      height: child.height,
      rotation: tidy(box.rotation, 6),
      flipX,
      flipY,
    };
    const opacity = (child.node.opacity ?? 1) * (group.opacity ?? 1);
    if (opacity !== (child.node.opacity ?? 1)) props.opacity = tidy(opacity, 4);
    if (group.hidden) props.hidden = true;
    if (child.node.constraints) props.constraints = null;
    commands.push({ type: 'move', id: member, parent, index: start + i });
    commands.push({ type: 'set', id: member, props });
  }
  commands.push({ type: 'delete', id });
  return { ...checked(doc, layout, commands, measure), ids: [...members] };
}

/**
 * Take layers out of their auto layouts together, each staying where it is
 * shown. All positions are read from the layout before any of them leaves, so
 * they do not shift under each other, and a parent that would shrink keeps its
 * size. The layers left in the flow close up; a geometry-locked one that would
 * move refuses the batch.
 */
export function detachManyCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  ids: readonly string[],
  measure: MeasureText,
): Arranged {
  const chosen = normalizeSelection(doc, ids).filter((id) => layout.nodes.get(id)?.inFlow);
  if (!chosen.length) return refuse('nothing');
  const commands: Command[] = [];
  const parents = new Set<string>();
  for (const id of chosen) {
    const shown = shownOf(layout, id);
    if (shown.locks.has('geometry')) return refuse('locked');
    parents.add(shown.parent as string);
    const node = shown.node;
    const props: Record<string, unknown> = {
      x: tidy(shown.x, 6),
      y: tidy(shown.y, 6),
      width: shown.width,
      height: shown.height,
      layoutItem: { ...node.layoutItem, absolute: true, width: 'fixed', height: 'fixed' },
    };
    if (node.constraints) props.constraints = null;
    commands.push({ type: 'set', id, props });
  }
  // A hugging parent would resize once its layers leave the flow.
  for (const id of parents) {
    const shown = shownOf(layout, id);
    if (shown.sizing.width !== 'hug' && shown.sizing.height !== 'hug') continue;
    commands.push({
      type: 'set',
      id,
      props: {
        width: shown.width,
        height: shown.height,
        layoutItem: { ...shown.node.layoutItem, width: 'fixed', height: 'fixed' },
      },
    });
  }
  // The layers that leave, everything inside them and around them, and locked ones.
  const around = new Set<string>(chosen);
  for (const id of chosen)
    for (let up = shownOf(layout, id).parent; up !== null; up = shownOf(layout, up).parent)
      around.add(up);
  const watched = (key: string, was: ResolvedNode) => {
    if (around.has(key) || was.locks.has('geometry')) return true;
    for (let up = was.parent; up !== null; up = shownOf(layout, up).parent)
      if (chosen.includes(up)) return true;
    return false;
  };
  return checked(doc, layout, commands, measure, watched);
}

/** A canvas point in a layer's parent space. */
export function toParentPoint(layout: ResolvedLayout, id: string, point: Point): Point {
  const parent = layout.nodes.get(id)?.parent;
  const matrix = parent == null ? undefined : layout.nodes.get(parent)?.matrix;
  const inverse = matrix && invert(matrix);
  return inverse ? apply(inverse, point) : point;
}
