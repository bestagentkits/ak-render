/**
 * Keep a layer and everything in it where `before` showed them, after a change
 * to how they are placed. Layers are corrected top down and resolved again
 * until nothing differs: a size is pinned only where content or auto layout
 * would now decide another one.
 */
import { DESIGN_LIMITS } from '../../design/limits.js';
import { nodeOf } from '../../design/tree.js';
import { boxFromMatrix, finite, invert, multiply, rotatedSize } from '../geometry/index.js';
import type { Rect } from './author.js';
import { type Draft, SAME } from './draft.js';
import type { Axis, ResolvedLayout, ResolvedNode } from './types.js';
import { AXES, inRange, pin, place, stretched, unwrap } from './write.js';

const ROUNDS = 12;

/** Where the target has to be in its parent's current space to stay on the canvas. */
function targetBox(draft: Draft, was: ResolvedNode): Rect {
  const now = draft.layout();
  const parent = was.parent === null ? undefined : now.nodes.get(was.parent);
  const inverse = parent && invert(parent.matrix);
  const placed =
    inverse &&
    boxFromMatrix(multiply(inverse, was.matrix), {
      width: was.width,
      height: was.height,
      flipX: was.node.flipX === true,
      flipY: was.node.flipY === true,
    });
  return { x: placed?.x ?? was.x, y: placed?.y ?? was.y, width: was.width, height: was.height };
}

/** Whether a wrapping column on one line would break at this height. */
function wouldWrap(layout: ResolvedLayout, was: ResolvedNode): boolean {
  const flex = was.layout;
  if (flex?.mode !== 'column' || !flex.wrap) return false;
  const flow = was.children.map((k) => layout.nodes.get(k) as ResolvedNode).filter((c) => c.inFlow);
  // One layer makes a line by itself however little room there is.
  if (flow.length < 2 || flow.some((c) => c.line !== 0)) return false;
  const used = flow.reduce((sum, c) => sum + c.height + flex.gap, -flex.gap);
  return used > was.height - flex.padding.top - flex.padding.bottom + SAME;
}

const flowOf = (layout: ResolvedLayout, key: string) =>
  (layout.nodes.get(key)?.children ?? [])
    .map((child) => layout.nodes.get(child) as ResolvedNode)
    .filter((child) => child.inFlow);

function sizesMatch(before: ResolvedLayout, now: ResolvedLayout, parent: string): boolean {
  return flowOf(now, parent).every((is) => {
    const was = before.nodes.get(is.key);
    return !was || AXES.every((axis) => Math.abs(is[axis] - was[axis]) < SAME);
  });
}

/** Stop wrapping, keeping the width the one line of a column was aligned in. */
function unwrapAs(draft: Draft, key: string): boolean {
  const was = draft.before.nodes.get(key) as ResolvedNode;
  const flex = was.layout;
  let line: number | undefined;
  if (flex?.mode === 'column' && flex.align !== 'start') {
    const widths = flowOf(draft.before, key).map(
      (c) => rotatedSize(c.width, c.height, finite(c.node.rotation)).width,
    );
    line = Math.max(0, ...widths);
  }
  return unwrap(draft, key, line);
}

export interface SettleOptions {
  /** Leave the sizes auto layout decides to it, as when a layer returns to the flow. */
  flowDecides: boolean;
}

export function settle(draft: Draft, id: string, options: SettleOptions): void {
  const before = draft.before;
  const top = before.nodes.get(id) as ResolvedNode;
  const lost = new Set<string>();
  for (let round = 0; round < ROUNDS; round += 1) {
    const now = draft.layout();
    let fixed = false;
    const unwrapped = new Set<string>();
    const stack = [{ key: id, depth: 0 }];
    while (stack.length > 0) {
      const { key, depth } = stack.pop() as { key: string; depth: number };
      const was = before.nodes.get(key);
      const is = now.nodes.get(key);
      if (!was || !is || depth > DESIGN_LIMITS.treeDepth) continue;
      const want = key === id ? targetBox(draft, top) : was;
      const size = AXES.filter((axis) => Math.abs(is[axis] - want[axis]) >= SAME);
      const off = AXES.filter(
        (axis) =>
          Math.abs(is[axis === 'width' ? 'x' : 'y'] - want[axis === 'width' ? 'x' : 'y']) >= SAME,
      );
      const authored = key.includes('/') ? undefined : nodeOf(draft.doc, key);
      // Layers drawn by an instance are stored in its component, which is not edited.
      if (!authored) {
        if (size.length + off.length > 0) lost.add(key);
      } else if (is.inFlow) {
        // The position of a layer in the flow follows from sizes, or else from line breaks.
        if (options.flowDecides && key === id && size.length > 0) {
          for (const axis of size) fixed = restore(draft, key, axis, want[axis]) || fixed;
        } else if (size.length > 0) {
          for (const axis of narrowed(is, size))
            fixed = resize(draft, key, axis, want[axis], was) || fixed;
        } else if (off.length > 0 && is.parent !== null && !unwrapped.has(is.parent)) {
          // A sibling of another size moves this one too: that is corrected first.
          if (!sizesMatch(before, now, is.parent)) continue;
          unwrapped.add(is.parent);
          if (!is.parent.includes('/')) fixed = unwrapAs(draft, is.parent) || fixed;
        }
        if (size.length > 0) continue;
      } else if (size.length + off.length > 0) {
        const axes = AXES.filter((axis) => size.includes(axis) || off.includes(axis));
        const keep: Partial<Record<Axis, boolean>> = {};
        for (const axis of axes) {
          keep[axis] = !size.includes(axis);
          if (!size.includes(axis) || is.sizing[axis] !== 'hug') continue;
          // A hugged height is judged again once the width it wraps at is right.
          if (axis === 'height' && size.includes('width')) keep[axis] = true;
          else {
            if (axis === 'height' && wouldWrap(before, was)) unwrapAs(draft, key);
            pin(draft, key, axis);
            draft.warn(key, `the ${axis} no longer hugs, to keep the shown size`, {
              axis,
              applied: 'fixed',
            });
          }
        }
        const stored = draft.node(key);
        place(draft, key, want, axes, keep);
        fixed = draft.node(key) !== stored || size.length > 0 || fixed;
        if (size.length > 0) continue;
      }
      for (let i = is.children.length - 1; i >= 0; i -= 1)
        stack.push({ key: is.children[i] as string, depth: depth + 1 });
    }
    if (!fixed) break;
  }
  for (const key of lost)
    draft.warn(id, `"${key}", drawn by the component, is not shown where it was`);
}

/** A hugged height waits until the width is settled. */
function narrowed(node: ResolvedNode, axes: Axis[]): Axis[] {
  return axes.length > 1 && node.sizing.height === 'hug' ? ['width'] : axes;
}

/**
 * Give a layer returning to the flow the size it is shown at detached. It is
 * only stored where that is enough, and pinned where the flow would not decide
 * the size by itself: filling and stretching stay as they were asked for.
 */
function restore(draft: Draft, key: string, axis: Axis, value: number): boolean {
  if (!inRange([value])) return false;
  const node = draft.node(key);
  if (Math.abs(finite(node[axis]) - value) >= SAME / 100) draft.set(key, { [axis]: value });
  else {
    const is = draft.layout().nodes.get(key) as ResolvedNode;
    if (is.sizing[axis] === 'hug' && !stretched(draft.layout(), is, axis)) pin(draft, key, axis);
  }
  return draft.node(key) !== node;
}

/** Give a layer in the flow a fixed size. `false` when it already stores exactly that. */
function resize(draft: Draft, key: string, axis: Axis, value: number, was: ResolvedNode): boolean {
  const node = draft.node(key);
  const is = draft.layout().nodes.get(key) as ResolvedNode;
  if (!inRange([value])) return false;
  const lostHug = is.sizing[axis] === 'hug';
  if (node.layoutItem?.[axis] === 'fixed' && Math.abs(finite(node[axis]) - value) < SAME / 10)
    return false;
  if (axis === 'height' && wouldWrap(draft.before, was)) unwrapAs(draft, key);
  if (lostHug || is.sizing[axis] === 'fill' || stretched(draft.layout(), is, axis))
    pin(draft, key, axis);
  if (Math.abs(finite(node[axis]) - value) >= SAME / 100) draft.set(key, { [axis]: value });
  if (lostHug)
    draft.warn(key, `the ${axis} no longer hugs, to keep the shown size`, {
      axis,
      applied: 'fixed',
    });
  return draft.node(key) !== node;
}
