/**
 * Layout edits as design commands. Nothing here writes a document: each
 * function returns the batch that does the edit, to apply as one undo step.
 * A box given to or taken from these functions is the shown one, in the space
 * of the layer's parent; what gets stored is solved from it.
 *
 * During a drag, call with the document and layout from the start of the
 * gesture, not with the last preview: resizing to nothing and back would
 * otherwise lose proportions.
 */
import { applyCommands } from '../../design/commands/apply.js';
import { nodeOf } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { apply, finite, invert, type Point } from '../geometry/index.js';
import type { BoxSize, Rect } from './author.js';
import { horizontalAnchor, verticalAnchor } from './constraints.js';
import {
  Draft,
  type EditResult,
  editable,
  isRefusal,
  refuse,
  SAME,
  stale,
  unchanged,
} from './draft.js';
import { resolveLayout } from './resolve.js';
import { settle } from './settle.js';
import type { Axis, MeasureText, ResolvedLayout, ResolvedNode } from './types.js';
import {
  AXES,
  changed,
  inRange,
  pin,
  place,
  rebase,
  sizeOf,
  stretched,
  withItem,
} from './write.js';

export type { EditResult };
export type BoxChange = Partial<Rect>;

/**
 * Take a layer out of its parent's flow and keep it, and all it holds, where
 * they are shown. Sizing modes are kept where they still give that picture.
 */
export function detachCommands(doc: DesignDocument, id: string, measure: MeasureText): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  const draft = new Draft(doc, id, measure);
  if (!draft.before.nodes.get(id)?.inFlow)
    return refuse('LAYOUT_TARGET', id, 'this layer is not in an auto layout');
  const plain = detach(draft, node);
  // A wrapped column hugs the lines its stored heights break into, so it can hug
  // more than the sizes shown in it. Where the detach stores another size, such
  // a column around the layer may then not be restored by attaching again: it
  // is held at its shown width, if that does restore it.
  if (!plain.ok || wrappedHugs(draft, node).length === 0) return plain;
  if (restores(draft, plain, measure)) return plain;
  const second = new Draft(doc, id, measure, draft.before);
  const held = detach(second, node, wrappedHugs(draft, node));
  return held.ok && restores(second, held, measure) ? held : plain;
}

function detach(draft: Draft, node: DesignNode, hold: ResolvedNode[] = []): EditResult {
  const id = node.id;
  for (const column of hold) {
    const size = sizeOf(draft.node(column.key));
    pin(draft, column.key, 'width');
    // In the flow only the size is stored; elsewhere the position goes with it.
    if (column.inFlow) draft.set(column.key, { width: column.width });
    else place(draft, column.key, column, ['width'], {});
    rebase(draft, column.key, size, draft.before);
    draft.warn(column.key, 'the width is now fixed, so that attaching again shows the same', {
      axis: 'width',
      applied: 'fixed',
    });
  }
  draft.set(id, { layoutItem: withItem(draft.node(id), { absolute: true }) });
  settle(draft, id, { flowDecides: false });
  const stored = draft.node(id);
  if (!inRange([stored.x, stored.y, stored.width, stored.height]))
    return refuse('LAYOUT_BOUNDS', id, 'the detached position is past the coordinate limit');
  return draft.finish();
}

/** The wrapping columns around a layer that hug their width, when its stored size changes. */
function wrappedHugs(draft: Draft, original: DesignNode): ResolvedNode[] {
  const stored = draft.node(original.id);
  if (AXES.every((axis) => Math.abs(finite(stored[axis]) - finite(original[axis])) < SAME))
    return [];
  const out: ResolvedNode[] = [];
  for (let key = draft.before.nodes.get(original.id)?.parent ?? null; key !== null; ) {
    const node = draft.before.nodes.get(key) as ResolvedNode;
    const hugs = node.layout?.mode === 'column' && node.layout.wrap && node.sizing.width === 'hug';
    if (hugs && !key.includes('/') && inRange([node.width])) out.unshift(node);
    key = node.parent;
  }
  return out;
}

/** Whether attaching again right after a detach shows every layer as before it. */
function restores(draft: Draft, detached: EditResult, measure: MeasureText): boolean {
  if (!detached.ok) return false;
  const first = applyCommands(draft.doc, detached.commands);
  if (!first.ok) return false;
  const back = attachCommands(first.document, draft.id, measure);
  if (!back.ok) return false;
  const second = applyCommands(first.document, back.commands);
  if (!second.ok) return false;
  const after = resolveLayout(second.document, measure);
  return [...draft.before.nodes].every(([key, was]) => {
    const is = after.nodes.get(key);
    return (
      is && (['x', 'y', 'width', 'height'] as const).every((f) => Math.abs(is[f] - was[f]) < SAME)
    );
  });
}

/**
 * Put a detached layer back into its parent's flow, at its place among its
 * siblings. A size the flow does not decide stays as it is shown.
 */
export function attachCommands(doc: DesignDocument, id: string, measure: MeasureText): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  if (node.layoutItem?.absolute !== true) return unchanged();
  const draft = new Draft(doc, id, measure);
  draft.set(id, { layoutItem: withItem(node, { absolute: undefined }) });
  if (draft.layout().nodes.get(id)?.inFlow) settle(draft, id, { flowDecides: true });
  return draft.finish();
}

/** A canvas point in the space of a layer's children, or `undefined` for an unknown key. */
export function toLocalPoint(layout: ResolvedLayout, key: string, point: Point): Point | undefined {
  const node = layout.nodes.get(key);
  const inverse = node && invert(node.matrix);
  return inverse && apply(inverse, point);
}

/**
 * Scale what a group holds with it: a group has no layout of its own, so its
 * layers would otherwise stay put. Text keeps its font size.
 */
function scaleGroup(draft: Draft, id: string, was: BoxSize, depth = 0): void {
  const group = draft.layout().nodes.get(id) as ResolvedNode;
  const kx = was.width > 0 ? group.width / was.width : 1;
  const ky = was.height > 0 ? group.height / was.height : 1;
  if (depth > draft.before.nodes.size) return;
  for (const childId of group.children) {
    const child = draft.before.nodes.get(childId);
    if (!child || !draft.node(childId)) continue;
    // A quarter turn swaps which side of the child lies along which side of the group.
    const turned = Math.abs((finite(child.node.rotation) % 180) - 90) < 1e-9;
    const turnedBack = Math.abs((finite(child.node.rotation) % 180) + 90) < 1e-9;
    const swapped = turned || turnedBack;
    const width = child.width * (swapped ? ky : kx);
    const height = child.height * (swapped ? kx : ky);
    const want = {
      x: (child.x + child.width / 2) * kx - width / 2,
      y: (child.y + child.height / 2) * ky - height / 2,
      width,
      height,
    };
    for (const axis of AXES)
      if (child.sizing[axis] === 'hug' && Math.abs(want[axis] - child[axis]) >= SAME)
        pin(draft, childId, axis);
    const stored = sizeOf(draft.node(childId));
    place(draft, childId, want, AXES, {});
    if (child.node.type === 'group') scaleGroup(draft, childId, child, depth + 1);
    else rebase(draft, childId, stored, draft.before);
  }
}

/**
 * Move or resize a layer so that it is shown at the requested box. An axis that
 * was filling, hugging or stretched becomes fixed when it is resized, and a
 * size past the layer's limits stops at them. Constrained layers inside follow;
 * what a group holds is scaled. A layer in an auto layout cannot be moved.
 */
export function resizeCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  id: string,
  box: BoxChange,
  measure: MeasureText,
): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  const shown = layout.nodes.get(id);
  if (!shown) return refuse('LAYOUT_TARGET', id, 'this layer is not in the layout');
  const outdated = stale(doc, layout, id);
  if (outdated) return outdated;
  if (!Object.values(box).every((v) => v === undefined || inRange([v])))
    return refuse('LAYOUT_BOUNDS', id, 'the box is not within the coordinate limit');

  const asked: BoxChange = { ...box };
  // A position typed against a layer that auto layout places would be ignored.
  if (shown.inFlow) {
    delete asked.x;
    delete asked.y;
  }
  const limited: Axis[] = [];
  for (const axis of AXES) {
    const value = asked[axis];
    if (value === undefined) continue;
    const { min, max } = shown.limits[axis];
    asked[axis] = Math.max(min, Math.min(max, Math.max(0, value)));
    if (asked[axis] !== Math.max(0, value)) limited.push(axis);
  }
  const differs = (['x', 'y', 'width', 'height'] as const).filter(
    (f) => asked[f] !== undefined && Math.abs((asked[f] as number) - shown[f]) >= 1e-4,
  );
  if (differs.length === 0) return unchanged();

  const draft = new Draft(doc, id, measure, layout);
  for (const axis of limited)
    draft.warn(id, `the ${axis} stops at the limit of the layer`, { axis, applied: 'the limit' });
  const want: Rect = { x: shown.x, y: shown.y, width: shown.width, height: shown.height, ...asked };
  const resized = AXES.filter((axis) => differs.includes(axis));
  for (const axis of resized)
    if (shown.sizing[axis] !== 'fixed' || stretched(layout, shown, axis)) pin(draft, id, axis);

  // A fixed size is what is stored, so its box is solved directly. Content or
  // auto layout can still decide another axis: then look again and correct.
  const exact = AXES.every((axis) => {
    if (resized.includes(axis)) return true;
    if (shown.sizing[axis] === 'fixed') return !stretched(layout, shown, axis);
    if (shown.sizing[axis] !== 'hug' || asked[axis] !== undefined) return false;
    // A hugged size may change freely unless an anchor would move the layer with it.
    const anchor =
      axis === 'width' ? horizontalAnchor(node.constraints) : verticalAnchor(node.constraints);
    return shown.inFlow || (anchor !== 'end' && anchor !== 'center');
  });
  for (let round = 0; round < (exact ? 1 : 3); round += 1) {
    const now = round === 0 ? shown : (draft.layout().nodes.get(id) as ResolvedNode);
    const off: Axis[] = [];
    const keep: Partial<Record<Axis, boolean>> = {};
    for (const axis of AXES) {
      const position = axis === 'width' ? 'x' : 'y';
      const free = asked[axis] === undefined && now.sizing[axis] === 'hug';
      const sized = !free && Math.abs(now[axis] - want[axis]) >= SAME;
      const placed = !now.inFlow && Math.abs(now[position] - want[position]) >= SAME;
      const asks = round === 0 && (differs.includes(axis) || differs.includes(position));
      if (!sized && !placed && !asks) continue;
      const writes = sized || (round === 0 && differs.includes(axis));
      if (sized && now.sizing[axis] !== 'fixed') pin(draft, id, axis);
      keep[axis] = !writes;
      off.push(axis);
    }
    if (off.length === 0) break;
    if (shown.inFlow) {
      const sizes: BoxChange = {};
      for (const axis of off) if (!keep[axis]) sizes[axis] = want[axis];
      draft.set(id, changed(draft.node(id), sizes));
    } else {
      // A hugged size is what it is now, whatever was stored.
      const target = { ...want };
      for (const axis of off) if (keep[axis]) target[axis] = now[axis];
      place(draft, id, target, off, keep, layout);
    }
  }
  const stored = draft.node(id);
  if (!inRange([stored.x, stored.y, stored.width, stored.height]))
    return refuse('LAYOUT_BOUNDS', id, 'the box is not within the coordinate limit');

  if (shown.node.type === 'group') {
    if (resized.length > 0) scaleGroup(draft, id, shown);
  } else if (shown.node.type !== 'instance') rebase(draft, id, sizeOf(node), layout);
  return draft.finish();
}

/**
 * Remove a layer's layout overrides. A layer outside auto layout stays where it
 * is shown; an instance returns to the size of its component.
 */
export function resetLayoutCommands(
  doc: DesignDocument,
  id: string,
  measure: MeasureText,
): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  const definition = node.type === 'instance' ? nodeOf(doc, node.component as string) : undefined;
  const props: Record<string, unknown> = definition
    ? changed(node, { width: definition.width, height: definition.height })
    : {};
  if (node.layoutItem) props.layoutItem = null;
  if (node.constraints) props.constraints = null;
  if (Object.keys(props).length === 0) return unchanged();

  const draft = new Draft(doc, id, measure);
  const was = draft.before.nodes.get(id);
  draft.set(id, props);
  const is = draft.layout().nodes.get(id);
  if (was && is && !was.inFlow && !is.inFlow) {
    const stored = sizeOf(draft.node(id));
    // The size of an instance is what was just reset.
    place(draft, id, was, AXES, node.type === 'instance' ? { width: true, height: true } : {});
    if (node.type !== 'instance') rebase(draft, id, stored, draft.before);
  }
  return draft.finish();
}
