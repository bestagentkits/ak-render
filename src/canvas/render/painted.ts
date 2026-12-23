/**
 * How far a layer paints: its box, strokes, outer shadows and the ink of its
 * text. A layer can show in a frame its box is wholly outside of, and paint can
 * leave the box of the frame that bounds the file.
 */
import type { Matrix } from '../../design/geometry.js';
import type { DesignDocument } from '../../design/types.js';
import { apply, invert, multiply } from '../geometry/affine.js';
import { isClosedOutline, nodeOutline } from '../vector/bounds-hit.js';
import { layerPaint } from '../vector/paint.js';
import { pathBounds } from '../vector/path.js';
import { measure } from '../vector/shadow.js';
import type { ResolvedScene, SceneItem } from './resolved.js';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function union(a: Rect | undefined, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export function overlap(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
  };
}

const grown = (r: Rect, by: number, x = 0, y = 0): Rect => ({
  x: r.x - by + x,
  y: r.y - by + y,
  width: r.width + 2 * by,
  height: r.height + 2 * by,
});

/** What the layer itself paints, in its own box coordinates; layers it holds are not counted. */
export function paintedBox(document: DesignDocument, item: SceneItem): Rect {
  const { node } = item;
  const { width, height } = item.shown;
  let area: Rect = { x: 0, y: 0, width, height };
  const paint = layerPaint(document, node);
  const outline = nodeOutline(document, node, item.shown);
  const drawn = outline && pathBounds(outline.subpaths);
  if (drawn) area = union(area, drawn);
  const closed = !outline || isClosedOutline(outline);
  // The corners of a box reach no further along either axis than its sides do.
  const pointed =
    node.type === 'path' ||
    (node.type === 'shape' && (node as { shape?: string }).shape !== 'rectangle');
  let stroke = 0;
  for (const { align, width: thick, join, cap } of paint.strokes) {
    const side = closed ? align : 'center';
    const out = side === 'outside' ? thick : side === 'center' ? thick / 2 : 0;
    let corner = 1;
    if (pointed && outline && join === 'miter') corner = Math.max(1, measure(outline).miter(false));
    if (!closed && cap === 'square') corner = Math.max(corner, Math.SQRT2);
    stroke = Math.max(stroke, out * corner);
  }
  area = grown(area, stroke);
  if (item.text) {
    const { top, bottom } = item.text.ink;
    for (const line of item.text.lines)
      for (const fragment of line.fragments) {
        // A slanted glyph leans past its advance.
        const lean = fragment.style.italic ? fragment.style.fontSize / 4 : 0;
        area = union(area, {
          x: fragment.x - lean,
          y: top,
          width: fragment.width + 2 * lean,
          height: bottom - top,
        });
      }
  }
  const cast = area;
  for (const { inset, x, y, blur, spread } of paint.shadows)
    if (!inset) area = union(area, grown(cast, blur * 1.5 + Math.max(0, spread), x, y));
  return area;
}

/** The upright rectangle around `r` after `matrix`. */
function mapped(matrix: Matrix, r: Rect): Rect {
  const corners = [
    { x: r.x, y: r.y },
    { x: r.x + r.width, y: r.y },
    { x: r.x + r.width, y: r.y + r.height },
    { x: r.x, y: r.y + r.height },
  ].map((corner) => apply(matrix, corner));
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Slack for boxes that meet exactly. */
const EDGE = 0.01;

/** Whether every layer under `item` that can paint outside it stays within its box. */
export function contained(scene: ResolvedScene, item: SceneItem): boolean {
  if (item.shown.clip) return true;
  const inverse = invert(item.shown.matrix);
  if (!inverse) return false;
  const inside = (key: string): boolean => {
    const child = scene.items.get(key);
    if (!child || child.node.hidden) return true;
    const { width, height, matrix } = child.shown;
    const corners = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height },
    ];
    for (const corner of corners) {
      const at = apply(inverse, apply(matrix, corner));
      if (at.x < -EDGE || at.y < -EDGE) return false;
      if (at.x > item.shown.width + EDGE || at.y > item.shown.height + EDGE) return false;
    }
    return child.shown.clip || child.shown.children.every(inside);
  };
  return item.shown.children.every(inside);
}

const BOXES = new Set(['artboard', 'frame', 'component', 'instance']);

/**
 * `area`, in the space `into` maps from the layer's box, with the outer shadows
 * that the layer casts from what it holds. Those of its own paint are part of
 * `paintedBox`; a clipping box holds nothing that reaches past them.
 */
function withCast(
  scene: ResolvedScene,
  item: SceneItem,
  into: Matrix,
  area: Rect,
  held: Rect | undefined,
): Rect {
  if (!held || item.shown.clip || !BOXES.has(item.node.type)) return area;
  const shadows = layerPaint(scene.document, item.node).shadows.filter((s) => !s.inset);
  const back = shadows.length > 0 && contained(scene, item) ? invert(into) : undefined;
  if (!back) return area;
  const own = mapped(back, held);
  let found = area;
  for (const { x, y, blur, spread } of shadows)
    found = union(found, mapped(into, grown(own, blur * 1.5 + Math.max(0, spread), x, y)));
  return found;
}

/** Where on the canvas each layer under `root` paints, with all it holds. */
export function paintedExtents(
  document: DesignDocument,
  scene: ResolvedScene,
  root: string,
): Map<string, Rect> {
  const order: SceneItem[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const item = scene.items.get(stack.pop() as string);
    if (!item || item.node.hidden === true || item.node.opacity === 0) continue;
    order.push(item);
    stack.push(...item.shown.children);
  }
  const found = new Map<string, Rect>();
  // Parents come before their layers, so backwards every layer is done first.
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const item = order[i] as SceneItem;
    let area =
      item.node.type === 'group'
        ? undefined
        : mapped(item.shown.matrix, paintedBox(document, item));
    let held: Rect | undefined;
    for (const child of item.shown.children) {
      const painted = found.get(child);
      if (painted)
        held = union(held, item.shown.clip ? overlap(painted, item.shown.bounds) : painted);
    }
    if (held) area = withCast(scene, item, item.shown.matrix, union(area, held), held);
    if (area) found.set(item.key, area);
  }
  return found;
}

/**
 * Where the layers inside a box paint, in the box's own space, with the shadows
 * they cast, each cut by the clipping boxes between the two; `undefined` when
 * none of them paints.
 */
export function paintedInside(scene: ResolvedScene, box: SceneItem): Rect | undefined {
  const inverse = invert(box.shown.matrix);
  if (!inverse) return undefined;
  const walk = (item: SceneItem): Rect | undefined => {
    let found: Rect | undefined;
    for (const key of item.shown.children) {
      const child = scene.items.get(key);
      if (!child || child.node.hidden === true || child.node.opacity === 0) continue;
      const into = multiply(inverse, child.shown.matrix);
      let held = walk(child);
      if (held && child.shown.clip) {
        const { width, height } = child.shown;
        held = overlap(held, mapped(into, { x: 0, y: 0, width, height }));
        if (held.width <= 0 || held.height <= 0) held = undefined;
      }
      let area = held;
      if (child.node.type !== 'group') {
        const own = mapped(into, paintedBox(scene.document, child));
        if (own.width > 0 && own.height > 0) area = union(area, own);
      }
      if (area) found = union(found, withCast(scene, child, into, area, held));
    }
    return found;
  };
  return walk(box);
}

/** Whether `inner` lies in `outer`, give or take the slack of boxes that meet exactly. */
export const within = (inner: Rect, outer: Rect): boolean =>
  inner.x >= outer.x - 0.01 &&
  inner.y >= outer.y - 0.01 &&
  inner.x + inner.width <= outer.x + outer.width + 0.01 &&
  inner.y + inner.height <= outer.y + outer.height + 0.01;

/** Whether the paint of a frame's own outline or shadow leaves its box, where the file ends. */
export function paintIsCut(document: DesignDocument, frame: SceneItem): boolean {
  const paint = layerPaint(document, frame.node);
  if (!paint.fills.length && !paint.strokes.length && !frame.shown.children.length) return false;
  const { width, height } = frame.shown;
  const area = paintedBox(document, frame);
  return (
    area.x < -0.01 ||
    area.y < -0.01 ||
    area.x + area.width > width + 0.01 ||
    area.y + area.height > height + 0.01
  );
}
