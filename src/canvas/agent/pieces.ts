/**
 * What each layer of a scene visibly paints, as pieces with two estimates: the
 * upright box that bounds all a piece may paint, and the areas inside it that
 * it certainly paints. Round, turned and hollow shapes certainly paint only
 * what is inscribed in them.
 */
import type { Matrix } from '../../design/geometry.js';
import type { DesignDocument } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { apply, invert } from '../geometry/affine.js';
import { contained, overlap, type Rect, union } from '../render/painted.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { isClosedOutline, nodeOutline } from '../vector/bounds-hit.js';
import { layerPaint, parseColor, type ResolvedPaint } from '../vector/paint.js';
import { pathBounds } from '../vector/path.js';
import { measure } from '../vector/shadow.js';

/** An alpha at or below this shows nothing. */
export const FAINT = 0.02;
/** Held boxes past this many cast one shadow from the box around them all. */
const HELD_CASTS = 200;
/** Bands that a round outline is cut into. */
const BANDS = 12;

export interface Piece {
  /** All it may paint. */
  box: Rect;
  /** What it certainly paints. */
  certain: Rect[];
  /** Pieces of one key differ only in where they are and how large. */
  key: string;
  /**
   * For an upright rectangle, its corner radius: one inside an earlier one of
   * its key, with corners no sharper, paints nothing the earlier did not.
   * Other pieces repeat an earlier one only with the same geometry.
   */
  radius: number;
}

const BOXES = new Set(['artboard', 'frame', 'component', 'instance']);
/** Types that paint only what their fills, strokes, text and shadows say. */
const PAINTED_BY_FIELDS = new Set([...BOXES, 'group', 'shape', 'path', 'text']);

const lowest = (paint: ResolvedPaint): number =>
  paint.alpha * (paint.kind === 'solid' ? 1 : Math.min(1, ...paint.stops.map((s) => s.alpha)));
const seen = (paint: ResolvedPaint): boolean =>
  paint.alpha * (paint.kind === 'solid' ? 1 : Math.max(0, ...paint.stops.map((s) => s.alpha))) >
  FAINT;

const solid = (r: Rect) => r.width > 0 && r.height > 0;
const text = (value: unknown) => canonicalStringify(JSON.parse(JSON.stringify(value)) as JsonValue);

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

/** Whether rectangles stay rectangles with their sides along the axes. */
const upright = (matrix: Matrix): boolean => {
  const [a, b, c, d] = [
    apply(matrix, { x: 1, y: 0 }),
    apply(matrix, { x: 0, y: 0 }),
    apply(matrix, { x: 0, y: 1 }),
    apply(matrix, { x: 0, y: 0 }),
  ];
  const along = (from: { x: number; y: number }, to: { x: number; y: number }) =>
    Math.abs(from.x - to.x) < 1e-6 || Math.abs(from.y - to.y) < 1e-6;
  return along(a, b) && along(c, d);
};

/** A square inside the circle that the middle of a turned box always holds. */
function middle(matrix: Matrix, width: number, height: number): Rect {
  const centre = apply(matrix, { x: width / 2, y: height / 2 });
  const origin = apply(matrix, { x: 0, y: 0 });
  const unit = apply(matrix, { x: 1, y: 0 });
  const side =
    (Math.min(width, height) * Math.hypot(unit.x - origin.x, unit.y - origin.y)) / Math.SQRT2;
  return { x: centre.x - side / 2, y: centre.y - side / 2, width: side, height: side };
}

/** A rectangle with round corners, less the squares at those corners. */
function cross(r: Rect, radius: number): Rect[] {
  const by = Math.min(radius, r.width / 2, r.height / 2);
  if (by <= 0) return [r];
  return [
    { x: r.x + by, y: r.y, width: r.width - 2 * by, height: r.height },
    { x: r.x, y: r.y + by, width: r.width, height: r.height - 2 * by },
  ].filter(solid);
}

/** The largest upright rectangle in the ellipse that fills `r`. */
const inscribed = (r: Rect): Rect => ({
  x: r.x + (r.width * (1 - Math.SQRT1_2)) / 2,
  y: r.y + (r.height * (1 - Math.SQRT1_2)) / 2,
  width: r.width * Math.SQRT1_2,
  height: r.height * Math.SQRT1_2,
});

/**
 * The ring of an elliptical outline cut into bands, never its inside: for each,
 * a box that bounds the ring there and what of it is surely on the ring.
 */
function ring(width: number, height: number, out: number, inward: number) {
  const [cx, cy] = [width / 2, height / 2];
  const [a, b] = [cx + out, cy + out];
  const [c, d] = [cx - inward, cy - inward];
  /** Half the width of an ellipse at a distance from its middle. */
  const half = (wide: number, high: number, at: number) =>
    wide > 0 && at < high ? wide * Math.sqrt(1 - (at / high) ** 2) : 0;
  const found: Array<{ box: Rect; certain: Rect[] }> = [];
  for (let band = 0; band < BANDS; band += 1) {
    const top = -b + (2 * b * band) / BANDS;
    const bottom = top + (2 * b) / BANDS;
    const near = top < 0 && bottom > 0 ? 0 : Math.min(Math.abs(top), Math.abs(bottom));
    const far = Math.max(Math.abs(top), Math.abs(bottom));
    const at = (from: number, to: number) => ({
      x: cx + from,
      y: cy + top,
      width: to - from,
      height: bottom - top,
    });
    /** The two sides of a band between two half widths, or the whole of it. */
    const sides = (inner: number, outer: number) =>
      inner > 0 ? [at(-outer, -inner), at(inner, outer)] : [at(-outer, outer)];
    const surely = sides(half(c, d, near), half(a, b, far)).filter(solid);
    for (const box of sides(half(c, d, far), half(a, b, near)))
      found.push({ box, certain: surely.filter((rect) => solid(overlap(rect, box))) });
  }
  return found;
}

/** A piece in the coordinates of its layer, before it is placed on the canvas. */
interface Local extends Piece {
  /** What it certainly paints once turned, as a part of the box it was. */
  turns?: boolean;
}

/** The fills, strokes, picture and glyphs of one layer, in its own box. */
function inked(document: DesignDocument, item: SceneItem): Local[] {
  const { node } = item;
  if (node.type === 'group') return [];
  const { width, height } = item.shown;
  const paint = layerPaint(document, node);
  const outline = nodeOutline(document, node, item.shown);
  const drawn = outline && pathBounds(outline.subpaths);
  const own = { x: 0, y: 0, width, height };
  const box = drawn ? union(own, drawn) : own;
  const shape = node.type === 'shape' ? (node as { shape?: string }).shape : undefined;
  const ellipse = shape === 'ellipse';
  // Only of a rectangle are the sides of its box where its outline is.
  const pointed = node.type === 'path' || (node.type === 'shape' && shape !== 'rectangle');
  const radius = pointed ? 0 : Math.max(0, ...paint.radii);
  const found: Local[] = [];

  const fills = paint.fills.filter(seen);
  const picture = !PAINTED_BY_FIELDS.has(node.type);
  if (picture || fills.length > 0) {
    const { asset, fit, crop, ref, preview } = node as unknown as Record<string, unknown>;
    // A gradient that fades out, and a picture that may not fill its box, leave
    // gaps: such a piece repeats only itself and certainly paints nothing.
    const whole = picture ? fit !== 'contain' : fills.some((fill) => lowest(fill) > FAINT);
    found.push({
      box,
      certain:
        !whole || (pointed && !ellipse) ? [] : ellipse ? [inscribed(box)] : cross(box, radius),
      key: text([
        'fill',
        shape ?? node.type,
        picture ? [asset, fit, crop, ref, preview] : whole ? null : fills,
      ]),
      radius: pointed ? -1 : radius,
      turns: whole && !pointed,
    });
  }

  const closed = !outline || isClosedOutline(outline);
  let out = 0;
  let inward = 0;
  let stroked = false;
  let dashed = false;
  let full = false;
  for (const { paint: colour, align, width: thick, join, cap, dash } of paint.strokes) {
    if (!seen(colour)) continue;
    stroked = true;
    dashed ||= (dash?.length ?? 0) > 0;
    full ||= lowest(colour) > FAINT;
    const side = closed ? align : 'center';
    const beyond = side === 'outside' ? thick : side === 'center' ? thick / 2 : 0;
    let corner = 1;
    if (pointed && outline && join === 'miter') corner = Math.max(1, measure(outline).miter(false));
    if (!closed && cap === 'square') corner = Math.max(corner, Math.SQRT2);
    out = Math.max(out, beyond * corner);
    inward = Math.max(inward, thick - beyond);
  }
  if (stroked) {
    const line = text(['line', shape ?? node.type, paint.strokes.map((s) => [s.width, s.dash])]);
    const outer = grown(box, out);
    const hollow = grown(box, -inward);
    const piece = (rect: Rect, certain: Rect[], corners = -1): Local => ({
      box: rect,
      certain,
      key: line,
      radius: corners,
    });
    if (ellipse)
      for (const { box: rect, certain } of ring(width, height, out, inward))
        found.push(piece(rect, !dashed && full ? certain : []));
    else if (pointed || !solid(hollow)) found.push(piece(outer, []));
    else {
      const right = hollow.x + hollow.width;
      const bottom = hollow.y + hollow.height;
      const sides = [
        { x: outer.x, y: outer.y, width: outer.width, height: hollow.y - outer.y },
        { x: outer.x, y: bottom, width: outer.width, height: outer.y + outer.height - bottom },
        { x: outer.x, y: hollow.y, width: hollow.x - outer.x, height: hollow.height },
        { x: right, y: hollow.y, width: outer.x + outer.width - right, height: hollow.height },
      ];
      // A side of a round rectangle stops short of its corners.
      const by = Math.min(radius, width / 2, height / 2);
      for (const [at, side] of sides.entries()) {
        const along = at < 2;
        const straight = {
          x: side.x + (along ? by + (by > 0 ? out : 0) : 0),
          y: side.y + (along ? 0 : by),
          width: side.width - (along && by > 0 ? 2 * (by + out) : 0),
          height: side.height - (along ? 0 : 2 * by),
        };
        found.push(piece(side, !dashed && full && solid(straight) ? [straight] : [], radius));
      }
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
        const rect = {
          x: fragment.x - lean,
          y: top,
          width: fragment.width + 2 * lean,
          height: bottom - top,
        };
        found.push({ box: rect, certain: [rect], key: 'glyphs', radius: 0 });
      }
  }
  return found.filter((piece) => solid(piece.box));
}

/** What the clipping boxes around a layer let through. */
interface Clip {
  box: Rect;
  certain: Rect[];
  key: string;
}

const cut = (rects: Rect[], by: Rect[]) =>
  rects.flatMap((rect) => by.map((other) => overlap(rect, other)).filter(solid));

/**
 * The pieces on the canvas where each layer of a scene visibly paints: its
 * fills, strokes, picture and glyphs and its outer shadows, those a box casts
 * from what it holds among them, all cut by the clipping boxes around it. A
 * layer that is hidden, or too faint to see, has none.
 */
export function visiblePieces(scene: ResolvedScene): Map<string, Piece[]> {
  const found = new Map<string, Piece[]>();
  /** Returns what the layer and all it holds paint. */
  const walk = (key: string, opacity: number, within: Clip | undefined): Piece[] => {
    const item = scene.items.get(key);
    if (!item || item.shown.hidden) return [];
    const paint = layerPaint(scene.document, item.node);
    const alpha = opacity * paint.opacity;
    if (alpha <= FAINT) return [];
    const { matrix, bounds, children, width, height } = item.shown;
    const straight = upright(matrix);
    let inside = within;
    if (item.shown.clip) {
      const radius = Math.max(0, ...paint.radii);
      const shape = straight ? cross(bounds, radius) : [middle(matrix, width, height)];
      inside = {
        box: within ? overlap(within.box, bounds) : bounds,
        certain: within ? cut(shape, within.certain) : shape,
        key: `${within?.key ?? ''}|${radius}${straight ? '' : text(matrix)}`,
      };
    }
    const held = children.flatMap((child) => walk(child, alpha, inside));
    const own = inked(scene.document, item);
    const shadows = paint.shadows.filter((s) => !s.inset && s.alpha * alpha > FAINT);
    const cast: Local[] = [];
    if (shadows.length > 0) {
      const source = [...own];
      // A box casts from what it holds only when the renderer draws that inside it.
      const back =
        held.length > 0 && BOXES.has(item.node.type) && contained(scene, item)
          ? invert(matrix)
          : undefined;
      if (back && held.length <= HELD_CASTS)
        source.push(
          ...held.map((piece) => ({
            box: mapped(back, piece.box),
            certain: straight ? piece.certain.map((rect) => mapped(back, rect)) : [],
            key: piece.key,
            radius: piece.radius,
          })),
        );
      else if (back) {
        const all = held.map((piece) => piece.box).reduce<Rect | undefined>(union, undefined);
        const rect = mapped(back, all as Rect);
        source.push({ box: rect, certain: [], key: 'held', radius: -1 });
      }
      for (const { x, y, blur, spread } of shadows)
        for (const piece of source)
          cast.push({
            box: grown(piece.box, blur * 1.5 + Math.max(0, spread), x, y),
            certain: piece.certain.map((r) => grown(r, spread - blur / 2, x, y)).filter(solid),
            key: text(['shadow', x, y, blur, spread, piece.key]),
            radius: piece.radius,
            turns: false,
          });
    }
    const placed = [...own, ...cast].flatMap(({ turns, ...piece }): Piece[] => {
      const on = mapped(matrix, piece.box);
      const shown = within ? overlap(on, within.box) : on;
      if (!solid(shown)) return [];
      let certain = straight
        ? piece.certain.map((rect) => mapped(matrix, rect))
        : turns
          ? [middle(matrix, width, height)]
          : [];
      if (within) certain = cut(certain, within.certain);
      const monotone = straight && piece.radius >= 0;
      return [
        {
          box: shown,
          certain,
          // Where it must repeat its geometry, the geometry is part of the key.
          key: `${piece.key}${within?.key ?? ''}${monotone ? '' : text([matrix, piece.box])}`,
          radius: monotone ? piece.radius : -1,
        },
      ];
    });
    found.set(key, placed);
    return [...placed, ...held];
  };
  for (const root of scene.roots) walk(root, 1, undefined);
  return found;
}

const holds = (outer: Rect, inner: Rect) =>
  outer.x <= inner.x + 1e-6 &&
  outer.y <= inner.y + 1e-6 &&
  outer.x + outer.width >= inner.x + inner.width - 1e-6 &&
  outer.y + outer.height >= inner.y + inner.height - 1e-6;

/** Whether `now` paints nothing that one of `earlier` did not. */
export function repeats(now: Piece, earlier: readonly Piece[]): boolean {
  return earlier.some(
    (was) =>
      was.key === now.key &&
      (now.radius < 0 || (was.radius >= 0 && was.radius <= now.radius)) &&
      holds(was.box, now.box),
  );
}
