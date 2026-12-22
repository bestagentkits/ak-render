/**
 * Layout edits as design commands. Nothing here writes a document: each
 * function returns the batch that does the edit, to apply as one undo step, so
 * locks and revisions are enforced by the command path.
 *
 * During a drag, call with the document and layout from the start of the
 * gesture, not with the last preview: resizing to nothing and back would
 * otherwise lose proportions.
 */
import { applyCommands } from '../../design/commands/apply.js';
import { effectiveLocks } from '../../design/commands/locks.js';
import type { Command } from '../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { childIds, nodeOf } from '../../design/tree.js';
import type { DesignDocument, DesignNode, LayoutItem } from '../../design/types.js';
import {
  apply,
  boxFromMatrix,
  finite,
  invert,
  multiply,
  type Point,
  rotatedSize,
  tidy,
} from '../geometry/index.js';
import {
  type Anchor,
  constrain,
  horizontalAnchor,
  type Span,
  unconstrain,
  verticalAnchor,
} from './constraints.js';
import { EPSILON } from './flex.js';
import { resolveLayout } from './resolve.js';
import type {
  Axis,
  LayoutCode,
  LayoutDiagnostic,
  MeasureText,
  ResolvedLayout,
  ResolvedNode,
} from './types.js';

export type EditResult =
  /** `diagnostics` here are warnings about what the edit had to give up. */
  | { ok: true; commands: Command[]; diagnostics: LayoutDiagnostic[] }
  | { ok: false; diagnostics: LayoutDiagnostic[] };

export interface BoxChange {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

const refuse = (code: LayoutCode, nodeId: string, message: string): EditResult => ({
  ok: false,
  diagnostics: [{ code, severity: 'error', nodeId, message }],
});

/** The layer to edit, or why it cannot be. Layers drawn by an instance belong to its definition. */
function editable(doc: DesignDocument, id: string): DesignNode | EditResult {
  const node = nodeOf(doc, id);
  if (!node) return refuse('LAYOUT_TARGET', id, 'no such layer in this design');
  if (effectiveLocks(doc, id).includes('geometry'))
    return refuse('LAYOUT_LOCKED', id, 'the geometry of this layer is locked');
  return node;
}

const isRefusal = (value: DesignNode | EditResult): value is EditResult => 'ok' in value;

const round = (value: number) => tidy(value, 4);

function inRange(values: number[]): boolean {
  return values.every((v) => Number.isFinite(v) && Math.abs(v) <= DESIGN_LIMITS.coordinate);
}

/** `layoutItem` with changes; `null` when nothing is left, which removes the field. */
function withItem(node: DesignNode, changes: Partial<Record<keyof LayoutItem, unknown>>) {
  const next: Record<string, unknown> = { ...node.layoutItem, ...changes };
  for (const [key, value] of Object.entries(next)) if (value === undefined) delete next[key];
  return Object.keys(next).length === 0 ? null : next;
}

/** The fields of `box` that differ from the node, rounded for storage. */
function changed(node: DesignNode, box: BoxChange): Record<string, number> {
  const props: Record<string, number> = {};
  for (const field of ['x', 'y', 'width', 'height'] as const) {
    const value = box[field];
    if (value !== undefined && Math.abs(value - node[field]) >= EPSILON)
      props[field] = round(value);
  }
  return props;
}

const hasLayout = (node: DesignNode) => !!(node as { layout?: unknown }).layout;
const inFlow = (parent: DesignNode, child: DesignNode) =>
  hasLayout(parent) && child.layoutItem?.absolute !== true && child.hidden !== true;

/**
 * Store what is shown for the layers under `id` that are not placed by auto
 * layout, because their parent's authored size is about to become the shown one.
 */
function bake(
  doc: DesignDocument,
  layout: ResolvedLayout,
  id: string,
  commands: Command[],
  depth = 0,
): void {
  // A file that skipped validation may loop.
  if (depth > DESIGN_LIMITS.treeDepth) return;
  const parent = nodeOf(doc, id) as DesignNode;
  for (const childId of childIds(parent)) {
    const child = nodeOf(doc, childId);
    const shown = layout.nodes.get(childId);
    if (!child || !shown || inFlow(parent, child)) continue;
    const props = changed(child, shown);
    if (Object.keys(props).length > 0) commands.push({ type: 'set', id: childId, props });
    if (props.width !== undefined || props.height !== undefined)
      bake(doc, layout, childId, commands, depth + 1);
  }
}

/**
 * A child cannot fill an axis its parent hugs, so it was drawn hugging or
 * fixed. When the parent stops hugging, store that, or the child would start to
 * fill and move.
 */
function pinFilling(
  doc: DesignDocument,
  layout: ResolvedLayout,
  id: string,
  axes: readonly Axis[],
): Command[] {
  const parent = nodeOf(doc, id) as DesignNode;
  const commands: Command[] = [];
  for (const childId of childIds(parent)) {
    const child = nodeOf(doc, childId);
    const shown = layout.nodes.get(childId);
    if (!child || !shown || !inFlow(parent, child)) continue;
    const filling = axes.filter((axis) => child.layoutItem?.[axis] === 'fill');
    if (filling.length === 0) continue;
    const item: Partial<Record<keyof LayoutItem, unknown>> = {};
    const box: BoxChange = {};
    for (const axis of filling) {
      item[axis] = shown.sizing[axis];
      if (shown.sizing[axis] === 'fixed') box[axis] = shown[axis];
    }
    const props = { ...changed(child, box), layoutItem: withItem(child, item) };
    commands.push({ type: 'set', id: childId, props });
  }
  return commands;
}

/**
 * Take a layer out of its parent's flow and keep it where it is shown, at the
 * size it is shown. Its sizing modes are kept, so `attachCommands` restores them.
 */
export function detachCommands(doc: DesignDocument, id: string, measure: MeasureText): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  const before = resolveLayout(doc, measure);
  const shown = before.nodes.get(id);
  if (!shown?.inFlow) return refuse('LAYOUT_TARGET', id, 'this layer is not in an auto layout');

  const mark: Command = {
    type: 'set',
    id,
    props: { layoutItem: withItem(node, { absolute: true }) },
  };
  // Leaving the flow can resize and move the parent, so solve against the result.
  const trial = applyCommands(doc, [mark]);
  // Auto layout siblings are part of each other's geometry, so their locks refuse it too.
  if (!trial.ok)
    return refuse(trial.code === 'LOCKED' ? 'LAYOUT_LOCKED' : 'LAYOUT_TARGET', id, trial.message);
  const after = resolveLayout(trial.document, measure);
  const moved = after.nodes.get(id) as ResolvedNode;
  const parent = after.nodes.get(shown.parent as string) as ResolvedNode;
  const authoredParent = nodeOf(doc, parent.key) as DesignNode;

  const inverse = invert(parent.matrix);
  const placed =
    inverse &&
    boxFromMatrix(multiply(inverse, shown.matrix), {
      width: shown.width,
      height: shown.height,
      flipX: node.flipX === true,
      flipY: node.flipY === true,
    });
  if (!placed) return refuse('LAYOUT_TARGET', id, 'the position of this layer cannot be solved');

  const warnings: LayoutDiagnostic[] = [];
  const item: Partial<Record<keyof LayoutItem, unknown>> = { absolute: true };
  const constraints = { ...node.constraints };
  let dropped = false;
  const solve = (axis: Axis, anchor: Anchor, target: Span, from: number, to: number): Span => {
    let hugs = moved.sizing[axis] === 'hug';
    // A hug that no longer yields the shown size, such as after a stretch, is fixed.
    if (hugs && Math.abs(moved[axis] - target.size) >= 0.01) {
      item[axis] = 'fixed';
      hugs = false;
      warnings.push({
        code: 'LAYOUT_IGNORED',
        severity: 'warning',
        nodeId: id,
        axis,
        applied: 'fixed',
        message: `the ${axis} no longer hugs, to keep the shown size`,
      });
    }
    // A hugged size ignores the anchor, so only the position is solved.
    const solved = hugs
      ? unconstrain(anchor === 'stretch' ? 'start' : anchor, target, from, to)
      : unconstrain(anchor, target, from, to);
    if (solved) return hugs && anchor === 'scale' ? { ...solved, size: target.size } : solved;
    delete constraints[axis === 'width' ? 'horizontal' : 'vertical'];
    dropped = true;
    warnings.push({
      code: 'LAYOUT_IGNORED',
      severity: 'warning',
      nodeId: id,
      axis,
      applied: 'the constraint was removed',
      message: `no ${axis} constraint value keeps the shown position`,
    });
    return target;
  };
  const x = solve(
    'width',
    horizontalAnchor(node.constraints),
    { position: placed.x, size: shown.width },
    finite(authoredParent.width),
    parent.width,
  );
  const y = solve(
    'height',
    verticalAnchor(node.constraints),
    { position: placed.y, size: shown.height },
    finite(authoredParent.height),
    parent.height,
  );
  if (!inRange([x.position, x.size, y.position, y.size]))
    return refuse('LAYOUT_BOUNDS', id, 'the detached position is past the coordinate limit');

  const props: Record<string, unknown> = {
    ...changed(node, { x: x.position, y: y.position, width: x.size, height: y.size }),
    layoutItem: withItem(node, item),
  };
  if (dropped) props.constraints = Object.keys(constraints).length > 0 ? constraints : null;
  const commands: Command[] = [{ type: 'set', id, props }];
  const fixed = (['width', 'height'] as const).filter(
    (axis) => shown.sizing[axis] === 'hug' && (item[axis] ?? moved.sizing[axis]) === 'fixed',
  );
  commands.push(...pinFilling(doc, before, id, fixed));
  // An instance cannot store that for the layers of its component.
  if (node.type === 'instance')
    for (const axis of fixed)
      if (shown.children.some((key) => before.nodes.get(key)?.node.layoutItem?.[axis] === 'fill'))
        warnings.push({
          code: 'LAYOUT_IGNORED',
          severity: 'warning',
          nodeId: id,
          axis,
          applied: 'fixed',
          message: `layers of the component that fill the ${axis} now fill it`,
        });
  if (props.width !== undefined || props.height !== undefined) bake(doc, before, id, commands);
  return { ok: true, commands, diagnostics: warnings };
}

/** Put a detached layer back into its parent's flow, at its place among its siblings. */
export function attachCommands(doc: DesignDocument, id: string): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  if (node.layoutItem?.absolute !== true) return { ok: true, commands: [], diagnostics: [] };
  const layoutItem = withItem(node, { absolute: undefined });
  return { ok: true, commands: [{ type: 'set', id, props: { layoutItem } }], diagnostics: [] };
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

  const siblings: Array<{ key: string; middle: number; line: number }> = [];
  const lineEnds: number[] = [];
  let previous = Number.NEGATIVE_INFINITY;
  for (const key of parent.children) {
    const node = layout.nodes.get(key) as ResolvedNode;
    if (!node.inFlow) continue;
    const box = rotatedSize(node.width, node.height, finite(node.node.rotation));
    const centre = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
    const size = row ? box.width : box.height;
    const start = (row ? centre.x : centre.y) - size / 2;
    const end = (row ? centre.y : centre.x) + (row ? box.height : box.width) / 2;
    // A wrapped line begins where the main position goes back.
    if (lineEnds.length === 0 || (parent.layout.wrap && start < previous - EPSILON))
      lineEnds.push(end);
    else lineEnds[lineEnds.length - 1] = Math.max(lineEnds[lineEnds.length - 1] as number, end);
    previous = start;
    siblings.push({ key, middle: start + size / 2, line: lineEnds.length - 1 });
  }
  const found = lineEnds.findIndex((end) => cross <= end);
  const target = found < 0 ? lineEnds.length - 1 : found;

  const others = siblings.filter((s) => s.key !== id);
  let before = 0;
  for (const s of others)
    if (s.line < target || (s.line === target && main > s.middle)) before += 1;
    else break;

  const list = parent.children.filter((key) => key !== id);
  const next = others[before];
  const last = others[others.length - 1];
  const current = parent.children.indexOf(id);
  const index = next ? list.indexOf(next.key) : last ? list.indexOf(last.key) + 1 : current;
  // Hidden or detached siblings do not count, so compare the order of the flow.
  const changedOrder = siblings.findIndex((s) => s.key === id) !== before;
  return { parent: parent.key, index, changed: changedOrder };
}

/** Reorder a layer dragged within its auto layout: one `move`, or nothing. */
export function reorderCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  id: string,
  point: Point,
): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  const target = reorderTarget(layout, id, point);
  if (!target) return refuse('LAYOUT_TARGET', id, 'this layer is not in an auto layout');
  const { parent, index, changed: moved } = target;
  return {
    ok: true,
    commands: moved ? [{ type: 'move', id, parent, index }] : [],
    diagnostics: [],
  };
}

/** A canvas point in the space of a layer's children, or `undefined` for an unknown key. */
export function toLocalPoint(layout: ResolvedLayout, key: string, point: Point): Point | undefined {
  const node = layout.nodes.get(key);
  const inverse = node && invert(node.matrix);
  return inverse && apply(inverse, point);
}

/**
 * Move or resize a layer, carrying its constrained children along. An axis
 * that was filling, hugging or stretched becomes fixed when it is resized.
 */
export function resizeCommands(
  doc: DesignDocument,
  layout: ResolvedLayout,
  id: string,
  box: BoxChange,
): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  const shown = layout.nodes.get(id);
  if (!shown) return refuse('LAYOUT_TARGET', id, 'this layer is not in the layout');
  if (!Object.values(box).every((v) => v === undefined || inRange([v])))
    return refuse('LAYOUT_BOUNDS', id, 'the box is not within the coordinate limit');
  const next: BoxChange = {
    ...box,
    ...(box.width === undefined ? {} : { width: Math.max(0, box.width) }),
    ...(box.height === undefined ? {} : { height: Math.max(0, box.height) }),
  };
  // A position typed against a layer that auto layout places would be ignored.
  if (shown.inFlow) {
    delete next.x;
    delete next.y;
  }
  const item: Partial<Record<keyof LayoutItem, unknown>> = {};
  for (const axis of ['width', 'height'] as const) {
    const value = next[axis];
    if (value === undefined || Math.abs(value - shown[axis]) < EPSILON) continue;
    const parent = shown.parent === null ? undefined : layout.nodes.get(shown.parent);
    const cross = parent?.layout?.mode === 'row' ? 'height' : 'width';
    const stretched =
      shown.inFlow && parent?.layout?.align === 'stretch' && axis === cross && shown.auto[axis];
    if (shown.sizing[axis] !== 'fixed' || stretched) item[axis] = 'fixed';
  }
  const props: Record<string, unknown> = changed(node, next);
  if (Object.keys(item).length > 0) props.layoutItem = withItem(node, item);
  const commands: Command[] = [];
  if (Object.keys(props).length > 0) commands.push({ type: 'set', id, props });

  const follow = (parentId: string, width: number, height: number, depth = 0): void => {
    if (depth > DESIGN_LIMITS.treeDepth) return;
    const parent = nodeOf(doc, parentId) as DesignNode;
    if (width === parent.width && height === parent.height) return;
    for (const childId of childIds(parent)) {
      const child = nodeOf(doc, childId);
      if (!child || inFlow(parent, child)) continue;
      const x = constrain(
        horizontalAnchor(child.constraints),
        { position: child.x, size: child.width },
        parent.width,
        width,
      );
      const y = constrain(
        verticalAnchor(child.constraints),
        { position: child.y, size: child.height },
        parent.height,
        height,
      );
      const childProps = changed(child, {
        x: x.position,
        y: y.position,
        width: x.size,
        height: y.size,
      });
      if (!inRange(Object.values(childProps))) continue;
      if (Object.keys(childProps).length > 0)
        commands.push({ type: 'set', id: childId, props: childProps });
      follow(childId, x.size, y.size, depth + 1);
    }
  };
  follow(id, next.width ?? node.width, next.height ?? node.height);
  return { ok: true, commands, diagnostics: [] };
}

/** Remove a layer's layout overrides. Its authored box is left as it is. */
export function resetLayoutCommands(doc: DesignDocument, id: string): EditResult {
  const node = editable(doc, id);
  if (isRefusal(node)) return node;
  const props: Record<string, unknown> = {};
  if (node.layoutItem) props.layoutItem = null;
  if (node.constraints) props.constraints = null;
  if (node.type === 'instance') {
    // An instance's own size is an override of its definition's.
    const definition = nodeOf(doc, node.component as string);
    if (definition)
      Object.assign(props, changed(node, { width: definition.width, height: definition.height }));
  }
  const commands: Command[] = Object.keys(props).length > 0 ? [{ type: 'set', id, props }] : [];
  return { ok: true, commands, diagnostics: [] };
}
