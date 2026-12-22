/**
 * Vector edits as design commands. Nothing here writes a document: each
 * function returns the batch that does the edit, to apply as one undo step.
 * The `path` functions preview a drag; commit once, when the gesture ends.
 *
 * Path points are in the layer's authored box units. A layer shown at another
 * size is drawn scaled, so turn pointer positions into points with
 * `toPathPoint`. Edits that depend on that size take the resolved layout of the
 * document they edit.
 */
import { freshId } from '../../design/clone.js';
import { effectiveLocks } from '../../design/commands/locks.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { childIds, nodeOf, parentIndex } from '../../design/tree.js';
import type {
  DesignDocument,
  DesignNode,
  LockAspect,
  PathNode,
  PathPoint,
  ShapeNode,
} from '../../design/types.js';
import { apply, boxFromMatrix, boxMatrix, invert, multiply, tidy } from '../geometry/index.js';
import { sourceOf } from '../layout/resolve.js';
import type { ResolvedLayout, ResolvedNode } from '../layout/types.js';
import { nodeOutline } from './bounds-hit.js';
import {
  deletePoint,
  insertPoint,
  mapSubpaths,
  moveHandle,
  movePoint,
  nearestOnPath,
  pathBounds,
  pointCount,
  scaleSubpaths,
  setClosed,
  setPointKind,
} from './path.js';
import type {
  Command,
  Point,
  PointRef,
  SegmentRef,
  Subpath,
  VectorEditResult,
  VectorProblem,
} from './types.js';

const round = (value: number) => tidy(value, 4);
const rounded = (subpaths: readonly Subpath[]) =>
  mapSubpaths(subpaths, (p) => ({ x: round(p.x), y: round(p.y) }));

const refuse = (
  code: VectorProblem['code'],
  nodeId: string,
  message: string,
): VectorEditResult => ({ ok: false, code, nodeId, message });
const done = (commands: Command[], notes: string[] = [], id?: string): VectorEditResult => ({
  ok: true,
  commands,
  notes,
  ...(id === undefined ? {} : { id }),
});

function locked(doc: DesignDocument, id: string, aspects: LockAspect[]): LockAspect | undefined {
  const held = effectiveLocks(doc, id);
  return aspects.find((a) => held.includes(a));
}

/** Why these subpaths cannot be stored, if they cannot. */
function unstorable(subpaths: readonly Subpath[]): string | undefined {
  if (subpaths.length > DESIGN_LIMITS.pathParts)
    return `a path holds at most ${DESIGN_LIMITS.pathParts} parts`;
  if (subpaths.some((s) => s.points.length > DESIGN_LIMITS.pathPoints))
    return `a part of a path holds at most ${DESIGN_LIMITS.pathPoints} points`;
  const fits = (p: Point | undefined) =>
    !p || [p.x, p.y].every((v) => Number.isFinite(v) && Math.abs(v) <= DESIGN_LIMITS.coordinate);
  for (const sub of subpaths)
    for (const p of sub.points)
      if (!fits(p) || !fits(p.in) || !fits(p.out)) return 'a point is outside the coordinate limit';
  return undefined;
}

export interface Placement {
  /** `null` or omitted is the canvas. */
  parent?: string | null;
  index?: number;
  id?: string;
  name?: string;
}

function insert(node: DesignNode, at: Placement): Command {
  return {
    type: 'insert',
    parent: at.parent ?? null,
    ...(at.index === undefined ? {} : { index: at.index }),
    nodes: [node],
  };
}

/** `stem` itself when no entry of `taken` has it, else a numbered copy of it. */
export const unusedId = (taken: object | undefined, stem: string): string =>
  Object.hasOwn(taken ?? {}, stem) ? freshId(stem, (c) => Object.hasOwn(taken ?? {}, c)) : stem;

const DEFAULT_FILL = { kind: 'solid' as const, color: '#d9d9d9' };
const DEFAULT_STROKE = { paint: { kind: 'solid' as const, color: '#111111' }, width: 2 };

export type ShapeSpec = Placement &
  Pick<ShapeNode, 'shape' | 'x' | 'y' | 'width' | 'height'> &
  Partial<Pick<ShapeNode, 'sides' | 'ratio' | 'radius' | 'fills' | 'strokes' | 'rotation'>>;

/** A new shape. Without paint it gets a grey fill, a line a dark stroke. */
export function insertShapeCommands(doc: DesignDocument, spec: ShapeSpec): VectorEditResult {
  const { parent, index, id: given, ...fields } = spec;
  const id = given ?? unusedId(doc.nodes, spec.shape);
  if (Object.hasOwn(doc.nodes, id)) return refuse('VECTOR_INPUT', id, 'the id is taken');
  const paint =
    spec.fills || spec.strokes
      ? {}
      : spec.shape === 'line'
        ? { strokes: [DEFAULT_STROKE] }
        : { fills: [DEFAULT_FILL] };
  const node = { ...fields, ...paint, id, type: 'shape' } as ShapeNode;
  const at: Placement = {
    ...(parent === undefined ? {} : { parent }),
    ...(index === undefined ? {} : { index }),
  };
  return done([insert(node, at)], [], id);
}

export type PathSpec = Placement &
  Partial<Pick<PathNode, 'fillRule' | 'fills' | 'strokes'>> & {
    /** In the parent's space, as a pen draws them. The box is made to fit. */
    subpaths: Subpath[];
  };

export function createPathCommands(doc: DesignDocument, spec: PathSpec): VectorEditResult {
  const id = spec.id ?? unusedId(doc.nodes, 'path');
  if (Object.hasOwn(doc.nodes, id)) return refuse('VECTOR_INPUT', id, 'the id is taken');
  const subpaths = spec.subpaths.filter((s) => s.points.length >= 2);
  const box = pathBounds(subpaths);
  if (!box) return refuse('VECTOR_INPUT', id, 'a path needs at least two points');
  const local = rounded(mapSubpaths(subpaths, (p) => ({ x: p.x - box.x, y: p.y - box.y })));
  const problem = unstorable(local);
  if (problem) return refuse('VECTOR_BOUNDS', id, problem);
  const node: PathNode = {
    id,
    type: 'path',
    ...(spec.name === undefined ? {} : { name: spec.name }),
    x: round(box.x),
    y: round(box.y),
    width: round(box.width),
    height: round(box.height),
    subpaths: local,
    ...(spec.fillRule ? { fillRule: spec.fillRule } : {}),
    ...(spec.fills ? { fills: spec.fills } : {}),
    ...(spec.strokes || spec.fills ? {} : { strokes: [DEFAULT_STROKE] }),
    ...(spec.strokes ? { strokes: spec.strokes } : {}),
  };
  return done([insert(node, spec)], [], id);
}

/** How `layout` shows a layer of this document, or a refusal of an old layout. */
function shownLayer(
  doc: DesignDocument,
  id: string,
  layout: ResolvedLayout,
): ResolvedNode | undefined {
  // A parent can change where a layer is shown while its own object stays.
  return sourceOf(layout) === doc ? layout.nodes.get(id) : undefined;
}

const staleLayout = (id: string) =>
  refuse('VECTOR_INPUT', id, 'the layout is not the one of this document; resolve it again');

/**
 * Replace a shape with a path that draws the same, under the same id and place.
 * `layout` is the resolved layout of `doc`: the outline is taken at the size the
 * layer is shown at and stored in its authored units, so round corners keep
 * their shape on a stretched layer.
 */
export function convertToPathCommands(
  doc: DesignDocument,
  id: string,
  layout: ResolvedLayout,
): VectorEditResult {
  const node = nodeOf(doc, id);
  if (node?.type !== 'shape')
    return refuse('VECTOR_TARGET', id, 'only a shape layer of this design can be converted');
  const held = locked(doc, id, ['content', 'style', 'geometry', 'motion']);
  if (held) return refuse('VECTOR_LOCKED', id, `the ${held} of this layer is locked`);
  const shown = shownLayer(doc, id, layout);
  if (!shown) return staleLayout(id);
  // A layer shown with no size has no outline to keep; build the authored one.
  const size = { width: shown.width || node.width, height: shown.height || node.height };
  const outline = nodeOutline(doc, node, size);
  if (!outline) return refuse('VECTOR_TARGET', id, 'this shape has no outline');
  const sx = node.width > 0 && size.width > 0 ? node.width / size.width : 1;
  const sy = node.height > 0 && size.height > 0 ? node.height / size.height : 1;
  // Finer than other edits, so that scaling back gives the same drawing.
  const subpaths = mapSubpaths(outline.subpaths, (p) => ({
    x: tidy(p.x * sx, 8),
    y: tidy(p.y * sy, 8),
  }));
  const problem = unstorable(subpaths);
  if (problem) return refuse('VECTOR_BOUNDS', id, problem);
  const { shape: _s, sides: _n, ratio: _r, radius: _c, ...kept } = node as ShapeNode;
  const next = { ...kept, type: 'path', subpaths } as PathNode;
  const parent = parentIndex(doc).get(id) ?? null;
  const siblings = parent === null ? doc.children : childIds(nodeOf(doc, parent) as DesignNode);
  return done(
    [{ type: 'delete', id }, insert(next, { parent, index: siblings.indexOf(id) })],
    [],
    id,
  );
}

/**
 * Store edited points. The box is refitted to the new curves without moving
 * them on screen, under any rotation or flip. It is left as it is when the
 * geometry is locked, or when `layout` (the resolved layout of `doc`) places the
 * layer in a flow or shows it at another size than authored.
 */
export function setPathCommands(
  doc: DesignDocument,
  id: string,
  subpaths: Subpath[],
  layout: ResolvedLayout,
): VectorEditResult {
  const node = nodeOf(doc, id) as PathNode | undefined;
  if (node?.type !== 'path')
    return refuse(
      'VECTOR_TARGET',
      id,
      id.includes('/')
        ? 'a layer inside an instance is edited in its component'
        : 'only a path layer of this design has points',
    );
  if (locked(doc, id, ['content']))
    return refuse('VECTOR_LOCKED', id, 'the content of this layer is locked');
  const box = pathBounds(subpaths);
  if (!box) {
    if (locked(doc, id, ['geometry', 'style', 'motion']))
      return refuse('VECTOR_LOCKED', id, 'a locked layer cannot be removed');
    return done([{ type: 'delete', id }], ['the path had no points left and was removed']);
  }
  const notes: string[] = [];
  const shown = shownLayer(doc, id, layout);
  if (!shown) return staleLayout(id);
  const asAuthored =
    !shown.inFlow &&
    Math.abs(shown.width - node.width) < 0.01 &&
    Math.abs(shown.height - node.height) < 0.01;
  let points = subpaths;
  const props: Record<string, unknown> = {};
  if (asAuthored && !locked(doc, id, ['geometry'])) {
    const placed = boxFromMatrix(multiply(boxMatrix(node), [1, 0, 0, 1, box.x, box.y]), {
      ...node,
      width: box.width,
      height: box.height,
    });
    if (placed) {
      points = mapSubpaths(subpaths, (p) => ({ x: p.x - box.x, y: p.y - box.y }));
      for (const [field, value] of [
        ['x', placed.x],
        ['y', placed.y],
        ['width', box.width],
        ['height', box.height],
      ] as const)
        if (Math.abs(value - node[field]) >= 0.0001) props[field] = round(value);
    }
  } else notes.push('the layer box was left as it is');
  const stored = rounded(points);
  const problem = unstorable(stored);
  if (problem) return refuse('VECTOR_BOUNDS', id, problem);
  props.subpaths = stored;
  return done([{ type: 'set', id, props }], notes, id);
}

export type PathEdit =
  | { kind: 'move-point'; at: PointRef; to: Point }
  | { kind: 'move-handle'; at: PointRef; which: 'in' | 'out'; to: Point; independent?: boolean }
  | { kind: 'add-point'; at: SegmentRef; t: number }
  | { kind: 'delete-point'; at: PointRef }
  | { kind: 'point-kind'; at: PointRef; to: 'corner' | 'smooth' | 'symmetric' | 'sharp' }
  | { kind: 'close'; subpath: number; closed: boolean }
  | { kind: 'fill-rule'; rule: 'nonzero' | 'evenodd' };

/** The points after an edit, for a live preview. `undefined` when `edit` names nothing. */
export function editedSubpaths(subpaths: Subpath[], edit: PathEdit): Subpath[] | undefined {
  let next: Subpath[] | undefined;
  switch (edit.kind) {
    case 'move-point':
      next = movePoint(subpaths, edit.at, edit.to);
      break;
    case 'move-handle':
      next = moveHandle(
        subpaths,
        edit.at,
        edit.which,
        edit.to,
        edit.independent ? { independent: true } : {},
      );
      break;
    case 'add-point':
      next = insertPoint(subpaths, edit.at, edit.t)?.subpaths;
      break;
    case 'delete-point':
      next = deletePoint(subpaths, edit.at);
      break;
    case 'point-kind':
      next = setPointKind(subpaths, edit.at, edit.to);
      break;
    case 'close':
      next = setClosed(subpaths, edit.subpath, edit.closed);
      break;
    case 'fill-rule':
      return subpaths;
  }
  return next === subpaths ? undefined : next;
}

export function editPathCommands(
  doc: DesignDocument,
  id: string,
  edit: PathEdit,
  layout: ResolvedLayout,
): VectorEditResult {
  const node = nodeOf(doc, id) as PathNode | undefined;
  if (node?.type !== 'path') return setPathCommands(doc, id, [], layout);
  if (edit.kind === 'fill-rule')
    return locked(doc, id, ['content'])
      ? refuse('VECTOR_LOCKED', id, 'the content of this layer is locked')
      : done([{ type: 'set', id, props: { fillRule: edit.rule } }], [], id);
  const next = editedSubpaths(node.subpaths, edit);
  return next
    ? setPathCommands(doc, id, next, layout)
    : refuse('VECTOR_INPUT', id, 'there is no such point or segment');
}

export type StyleChange = {
  [K in 'fills' | 'strokes' | 'shadows' | 'radius' | 'opacity']?: DesignNode[K] | null;
};
export type TransformChange = Partial<Pick<DesignNode, 'rotation' | 'flipX' | 'flipY'>>;

function setFields(
  doc: DesignDocument,
  id: string,
  aspect: LockAspect,
  props: Record<string, unknown>,
): VectorEditResult {
  if (!nodeOf(doc, id)) return refuse('VECTOR_TARGET', id, 'no such layer in this design');
  if (locked(doc, id, [aspect]))
    return refuse('VECTOR_LOCKED', id, `the ${aspect} of this layer is locked`);
  return done(Object.keys(props).length ? [{ type: 'set', id, props }] : [], [], id);
}

/** Paint of any layer; `null` removes a field. */
export function setStyleCommands(
  doc: DesignDocument,
  id: string,
  change: StyleChange,
): VectorEditResult {
  return setFields(doc, id, 'style', { ...change });
}

/** Rotation and flips, about the box centre. */
export function transformCommands(
  doc: DesignDocument,
  id: string,
  change: TransformChange,
): VectorEditResult {
  if (change.rotation !== undefined && !Number.isFinite(change.rotation))
    return refuse('VECTOR_INPUT', id, 'the rotation is not a number');
  return setFields(doc, id, 'geometry', { ...change });
}

/** A canvas point in the units of a path layer's points. */
export function toPathPoint(layout: ResolvedLayout, key: string, canvas: Point): Point | undefined {
  const shown = layout.nodes.get(key);
  const inverse = shown && invert(shown.matrix);
  if (!shown || !inverse) return undefined;
  const local = apply(inverse, canvas);
  const { width, height } = shown.node;
  return {
    x: width > 0 && shown.width > 0 ? (local.x * width) / shown.width : local.x,
    y: height > 0 && shown.height > 0 ? (local.y * height) / shown.height : local.y,
  };
}

export type PathTarget =
  | ({ part: 'anchor' | 'in' | 'out' } & PointRef)
  | ({ part: 'segment'; t: number } & SegmentRef);

/**
 * What of a path a pointer is on: a handle of a selected point, else an anchor,
 * else a segment. `subpaths` and `p` must be in the same space.
 */
export function hitPathEditor(
  subpaths: readonly Subpath[],
  p: Point,
  tolerance: number,
  selected: readonly PointRef[] = [],
): PathTarget | undefined {
  const near = (q: Point | undefined) =>
    q ? Math.hypot(q.x - p.x, q.y - p.y) : Number.POSITIVE_INFINITY;
  let best: PathTarget | undefined;
  let distance = tolerance;
  const take = (target: PathTarget, d: number) => {
    if (d <= distance) [best, distance] = [target, d];
  };
  for (const ref of selected) {
    const point: PathPoint | undefined = subpaths[ref.subpath]?.points[ref.point];
    take({ part: 'in', ...ref }, near(point?.in));
    take({ part: 'out', ...ref }, near(point?.out));
  }
  if (best) return best;
  subpaths.forEach((sub, subpath) => {
    sub.points.forEach((q, point) => {
      take({ part: 'anchor', subpath, point }, near(q));
    });
  });
  if (best) return best;
  const on = nearestOnPath(subpaths, p);
  return on && on.distance <= tolerance
    ? { part: 'segment', subpath: on.subpath, segment: on.segment, t: on.t }
    : undefined;
}

/**
 * A resize changes a layer's box, not its points. This adds, to a batch, the
 * scaled points of every path whose size the batch changes, so the drawing
 * follows the box. Use the document from the start of a gesture. It reads the
 * batch's `set` commands and does not apply them.
 */
export function followBoxCommands(doc: DesignDocument, commands: Command[]): VectorEditResult {
  const sizes = new Map<string, { width?: unknown; height?: unknown; points?: true }>();
  for (const command of commands) {
    if (command.type !== 'set') continue;
    const { width, height, subpaths } = command.props;
    const found = sizes.get(command.id) ?? {};
    if (width !== undefined) found.width = width;
    if (height !== undefined) found.height = height;
    if (subpaths !== undefined) found.points = true;
    sizes.set(command.id, found);
  }
  const extra: Command[] = [];
  const notes: string[] = [];
  for (const [id, size] of sizes) {
    const node = nodeOf(doc, id) as PathNode | undefined;
    if (node?.type !== 'path' || size.points) continue;
    // Once a box is flat its drawing cannot be told from one that never had a
    // size, so a drawing with an extent is not resized to nothing.
    const extent = pathBounds(node.subpaths);
    for (const side of ['width', 'height'] as const)
      if (size[side] === 0 && node[side] > 0 && (extent?.[side] ?? 0) > 0)
        return refuse(
          'VECTOR_BOUNDS',
          id,
          `a path cannot be resized to a ${side} of zero; hide or delete the layer instead`,
        );
    // From a size of zero there is no scale, so the points are kept.
    const scale = (next: unknown, was: number) =>
      typeof next === 'number' && next > 0 && was > 0 ? next / was : 1;
    const sx = scale(size.width, node.width);
    const sy = scale(size.height, node.height);
    if (sx === 1 && sy === 1) continue;
    if (locked(doc, id, ['content'])) {
      notes.push(`"${id}" has locked content, so its drawing keeps its size`);
      continue;
    }
    const subpaths = rounded(scaleSubpaths(node.subpaths, sx, sy));
    const problem = unstorable(subpaths);
    if (problem) return refuse('VECTOR_BOUNDS', id, problem);
    extra.push({ type: 'set', id, props: { subpaths } });
  }
  return done([...commands, ...extra], notes);
}

/** Number of points of a path layer, for limits shown in an editor. */
export const pathPointCount = (node: PathNode): number => pointCount(node.subpaths);
