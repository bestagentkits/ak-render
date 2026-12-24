/**
 * A change under a grant may not hide more of a layer outside it. One function
 * gives the boxes a layer visibly paints, and it is used for both sides of the
 * comparison, before and after. Only what lies within what the layer painted
 * before is exempt, apart from moving about on a backdrop it lay on already.
 */
import type { Matrix } from '../../design/geometry.js';
import type { DesignDocument } from '../../design/types.js';
import { apply, invert } from '../geometry/affine.js';
import { contained, overlap, type Rect, union } from '../render/painted.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { isClosedOutline, nodeOutline } from '../vector/bounds-hit.js';
import { layerPaint, parseColor, type ResolvedPaint } from '../vector/paint.js';
import { pathBounds } from '../vector/path.js';
import { measure } from '../vector/shadow.js';
import { clip } from './answers.js';
import { type Grant, type Judged, type Rejection, scopeOf } from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { paintOrder } from './paint-order.js';

/** An alpha at or below this shows nothing. */
export const FAINT = 0.02;
/** Overlap this thin, in design units, is rounding and not covering. */
export const SLACK = 0.5;

const BOXES = new Set(['artboard', 'frame', 'component', 'instance']);
/** Types that paint only what their fills, strokes, text and shadows say. */
const PAINTED_BY_FIELDS = new Set([...BOXES, 'group', 'shape', 'path', 'text']);

const seen = (paint: ResolvedPaint): boolean =>
  paint.alpha * (paint.kind === 'solid' ? 1 : Math.max(0, ...paint.stops.map((s) => s.alpha))) >
  FAINT;

const grown = (r: Rect, by: number, x = 0, y = 0): Rect => ({
  x: r.x - by + x,
  y: r.y - by + y,
  width: r.width + 2 * by,
  height: r.height + 2 * by,
});

/** The upright rectangle around `r` after `matrix`. */
function mapped(matrix: Matrix, r: Rect): Rect {
  const corners = [
    apply(matrix, { x: r.x, y: r.y }),
    apply(matrix, { x: r.x + r.width, y: r.y }),
    apply(matrix, { x: r.x + r.width, y: r.y + r.height }),
    apply(matrix, { x: r.x, y: r.y + r.height }),
  ];
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

const solid = (r: Rect) => r.width > 0 && r.height > 0;

/** The fills, strokes, picture and glyphs of one layer, in its own box. */
function inked(document: DesignDocument, item: SceneItem): Rect[] {
  const { node } = item;
  if (node.type === 'group') return [];
  const { width, height } = item.shown;
  const paint = layerPaint(document, node);
  const outline = nodeOutline(document, node, item.shown);
  const drawn = outline && pathBounds(outline.subpaths);
  const box = drawn
    ? union({ x: 0, y: 0, width, height }, drawn)
    : { x: 0, y: 0, width, height };
  const filled = !PAINTED_BY_FIELDS.has(node.type) || paint.fills.some(seen);
  const found: Rect[] = filled ? [box] : [];

  const closed = !outline || isClosedOutline(outline);
  // Only of a rectangle are the sides of its box where its outline is.
  const pointed =
    node.type === 'path' ||
    (node.type === 'shape' && (node as { shape?: string }).shape !== 'rectangle');
  let out = 0;
  let inward = 0;
  let stroked = false;
  for (const { paint: colour, align, width: thick, join, cap } of paint.strokes) {
    if (!seen(colour)) continue;
    stroked = true;
    const side = closed ? align : 'center';
    const beyond = side === 'outside' ? thick : side === 'center' ? thick / 2 : 0;
    let corner = 1;
    if (pointed && outline && join === 'miter') corner = Math.max(1, measure(outline).miter(false));
    if (!closed && cap === 'square') corner = Math.max(corner, Math.SQRT2);
    out = Math.max(out, beyond * corner);
    inward = Math.max(inward, thick - beyond);
  }
  if (stroked) {
    const outer = grown(box, out);
    const hollow = grown(box, -inward);
    if (filled || pointed || !solid(hollow)) found.push(outer);
    else {
      const right = hollow.x + hollow.width;
      const bottom = hollow.y + hollow.height;
      found.push(
        { x: outer.x, y: outer.y, width: outer.width, height: hollow.y - outer.y },
        { x: outer.x, y: bottom, width: outer.width, height: outer.y + outer.height - bottom },
        { x: outer.x, y: hollow.y, width: hollow.x - outer.x, height: hollow.height },
        { x: right, y: hollow.y, width: outer.x + outer.width - right, height: hollow.height },
      );
    }
  }
  if (item.text) {
    const { top, bottom } = item.text.ink;
    for (const line of item.text.lines)
      for (const fragment of line.fragments) {
        if (!fragment.shaped || fragment.tab || fragment.gap || fragment.shaped.trim() === '')
          continue;
        const colour = parseColor(fragment.style.color ?? '#000000');
        if (colour !== undefined && colour.alpha <= FAINT) continue;
        const lean = fragment.style.italic ? fragment.style.fontSize / 4 : 0;
        found.push({
          x: fragment.x - lean,
          y: top,
          width: fragment.width + 2 * lean,
          height: bottom - top,
        });
      }
  }
  return found.filter(solid);
}

/**
 * The boxes on the canvas where each layer of a scene visibly paints: its fills,
 * strokes, picture and glyphs and its outer shadows, those a box casts from
 * what it holds among them, all cut by the clipping boxes around it. A layer
 * that is hidden, or too faint to see, has none. Turned and rounded shapes
 * count as the upright rectangle around them.
 */
export function visibleBoxes(scene: ResolvedScene): Map<string, Rect[]> {
  const found = new Map<string, Rect[]>();
  /** Returns what the layer and all it holds paint. */
  const walk = (key: string, opacity: number, within: Rect | undefined): Rect[] => {
    const item = scene.items.get(key);
    if (!item || item.shown.hidden) return [];
    const paint = layerPaint(scene.document, item.node);
    const alpha = opacity * paint.opacity;
    if (alpha <= FAINT) return [];
    const { matrix, bounds, children } = item.shown;
    const inside = !item.shown.clip ? within : within ? overlap(within, bounds) : bounds;
    const held = children.flatMap((child) => walk(child, alpha, inside));
    const own = inked(scene.document, item);
    const shadows = paint.shadows.filter((s) => !s.inset && s.alpha * alpha > FAINT);
    const cast: Rect[] = [];
    if (shadows.length > 0) {
      const source = [...own];
      // A box casts from what it holds only when the renderer draws that inside it.
      const back =
        held.length > 0 && BOXES.has(item.node.type) && contained(scene, item)
          ? invert(matrix)
          : undefined;
      if (back) source.push(mapped(back, held.reduce<Rect | undefined>(union, undefined) as Rect));
      for (const { x, y, blur, spread } of shadows)
        for (const rect of source)
          cast.push(grown(rect, blur * 1.5 + Math.max(0, spread), x, y));
    }
    const painted = [...own, ...cast]
      .map((rect) => mapped(matrix, rect))
      .map((rect) => (within ? overlap(rect, within) : rect))
      .filter(solid);
    found.set(key, painted);
    return [...painted, ...held];
  };
  for (const root of scene.roots) walk(root, 1, undefined);
  return found;
}

const wide = (r: Rect) => r.width > SLACK && r.height > SLACK;

/** What of `rect` none of `holes` lies over, apart from slivers. */
export function uncovered(rect: Rect, holes: readonly Rect[]): Rect[] {
  let left = [rect];
  for (const hole of holes) {
    if (left.length === 0) break;
    left = left.flatMap((part) => {
      const cut = overlap(part, hole);
      if (!solid(cut)) return [part];
      const right = cut.x + cut.width;
      const bottom = cut.y + cut.height;
      return [
        { x: part.x, y: part.y, width: part.width, height: cut.y - part.y },
        { x: part.x, y: bottom, width: part.width, height: part.y + part.height - bottom },
        { x: part.x, y: cut.y, width: cut.x - part.x, height: cut.height },
        { x: right, y: cut.y, width: part.x + part.width - right, height: cut.height },
      ].filter(wide);
    });
  }
  return left;
}

const meets = (a: Rect, b: Rect) => wide(overlap(a, b));
const sizeOf = (rects: readonly Rect[]): number => {
  const all = rects.reduce<Rect | undefined>(union, undefined);
  return all ? all.width * all.height : 0;
};

/**
 * Whether a layer may go about over `under` because it lies on it: `under` is
 * no text, it lay under all the layer painted, it lies under all the layer now
 * paints, and the layer has not grown past what it was and half of `under`.
 */
function backdrop(
  under: SceneItem | undefined,
  then: readonly Rect[],
  now: readonly Rect[],
  lay: readonly Rect[],
  area: readonly Rect[],
): boolean {
  if (!under || under.node.type === 'text' || lay.length === 0) return false;
  return (
    lay.every((rect) => uncovered(rect, then).length === 0) &&
    area.every((rect) => uncovered(rect, now).length === 0) &&
    sizeOf(area) <= Math.max(sizeOf(lay), sizeOf(now) / 2) + SLACK
  );
}

/**
 * A granted or new layer that now paints over more of a layer outside the grant
 * below it, whether it grew, moved, gained paint, was shown, lost its clipping
 * or was restacked. What it covered already, itself or its source, is not new,
 * and neither is what a granted layer around it covered.
 */
export function checkCovers(
  before: DesignDocument,
  grant: Grant,
  judged: Pick<Judged, 'made' | 'sources'>,
  { was, now }: { was: ResolvedScene; now: ResolvedScene },
): Rejection[] {
  const scope = scopeOf(before, grant);
  const earlier = visibleBoxes(was);
  const later = visibleBoxes(now);
  const outside = (key: string) => {
    const owner = key.split('/')[0] as string;
    return Object.hasOwn(before.nodes, owner) && !judged.made.has(owner) && !scope.covers(owner);
  };
  const order = new Map(paintOrder(was).map((item, at) => [item.key, at]));
  const lower = (under: string, over: string) => (order.get(under) ?? 0) < (order.get(over) ?? -1);
  const rejected: Rejection[] = [];
  const below: string[] = [];
  for (const item of paintOrder(now)) {
    const [owner = '', ...rest] = item.key.split('/');
    const edited = judged.made.has(owner) || scope.covers(owner);
    const area = edited ? (later.get(item.key) ?? []) : [];
    if (area.length > 0) {
      const chain: string[] = [];
      for (let at = item.shown.parent; at !== null; at = now.items.get(at)?.shown.parent ?? null)
        chain.push(at);
      const source = [judged.sources.get(owner) ?? owner, ...rest].join('/');
      const lay = earlier.get(source) ?? [];
      const covered = below.find((under) => {
        if (chain.includes(under) || !outside(under)) return false;
        const targets = later.get(under) as Rect[];
        const over = area.flatMap((rect) =>
          targets.filter((target) => meets(rect, target)).map((target) => overlap(rect, target)),
        );
        if (over.length === 0) return false;
        const wasLower = lower(under, source);
        if (
          wasLower &&
          backdrop(was.items.get(under), earlier.get(under) ?? [], targets, lay, area)
        )
          return false;
        // A granted layer around it that already painted over this hid it then.
        const held = chain.flatMap((key) => {
          const box = was.items.get(key);
          if (!box || box.shown.parent === null || !scope.covers(key.split('/')[0] as string))
            return [];
          return lower(under, key) ? (earlier.get(key) ?? []) : [];
        });
        const exempt = wasLower ? [...lay, ...held] : held;
        return over.some((part) => uncovered(part, exempt).length > 0);
      });
      if (covered !== undefined && rejected.length < CANVAS_AGENT_LIMITS.rejections)
        rejected.push({
          objectId: clip(item.key),
          reason: 'covers',
          message: `it would newly lie over ${clip(covered)}, which is outside the grant`,
        });
    }
    if ((later.get(item.key)?.length ?? 0) > 0) below.push(item.key);
  }
  return rejected;
}
