/**
 * Shadows with spread, drawn as geometry: the outline filled and stroked wider
 * or narrower, then blurred and offset. A filter cannot grow a shape by much
 * (browsers cap the radius) and the cost of chaining it grows with the spread.
 */

import { miterRatio } from './bounds-hit.js';
import type { LayerPaint, ResolvedPaint, ResolvedShadow, ResolvedStroke } from './paint.js';
import { evaluate, pathBounds, segmentsOf } from './path.js';
import { formatPathData, formatNumber as n } from './path-data.js';
import type { Outline, Point, Subpath } from './types.js';

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const rect = (r: Region) =>
  `x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.height)}"`;

const alphaOf = (paint: ResolvedPaint): number =>
  paint.kind === 'solid'
    ? paint.alpha
    : paint.alpha * Math.max(0, ...paint.stops.map((s) => s.alpha));

interface Shape {
  outline: Outline;
  closed: boolean;
  paint: Pick<LayerPaint, 'fills' | 'strokes'>;
  /** Ids start with this. */
  prefix: string;
  facts: Measured;
  /** Mask definitions write `REGION` where the region goes, known last. */
  defs: string[];
  /** The id of each mask, by what it holds. */
  masks: Map<string, string>;
  /** How far from the outline the silhouette drawn so far can paint. */
  margin: number;
}

/** Stands for the attributes of the region until the silhouette is drawn. */
const REGION = '%region';

/** Where the layer's `<path>` copies for silhouettes are kept. */
function shared(shape: Shape, name: 'd' | 'area', markup: () => string): string {
  const id = `${shape.prefix}-${name}`;
  if (!shape.defs.some((def) => def.includes(`id="${id}"`))) shape.defs.push(markup());
  return id;
}

/**
 * What is read off an outline, worked out once for all the strokes and shadows
 * that are drawn from it.
 */
export function measure(outline: Outline) {
  const parts = outline.subpaths.map((sub) => formatPathData([sub]));
  let lengths: number[] | undefined;
  const miter: number[] = [];
  return {
    d: formatPathData(outline.subpaths),
    /** Each subpath on its own. */
    parts,
    /** The outline as filling closes it: with a straight line. */
    area: parts.map((d, i) => d + (outline.subpaths[i]?.closed ? '' : 'Z')).join(''),
    length: (i: number): number => {
      lengths ??= outline.subpaths.map(lengthOf);
      return lengths[i] as number;
    },
    miter: (closing: boolean): number => {
      miter[+closing] ??= miterRatio(outline.subpaths, closing);
      return miter[+closing] as number;
    },
  };
}

type Measured = ReturnType<typeof measure>;

/** A stroke of the outline as authored, or along the edge of its filled area. */
function stroked(
  shape: Shape,
  width: number,
  style: Pick<ResolvedStroke, 'join' | 'cap'>,
  extra = '',
  along: 'd' | 'area' = 'd',
): string {
  const d =
    along === 'area'
      ? area(shape)
      : shared(shape, 'd', () => `<path id="${shape.prefix}-d" d="${shape.facts.d}"/>`);
  const cap = style.cap === 'butt' ? '' : ` stroke-linecap="${style.cap}"`;
  const join = style.join === 'miter' ? '' : ` stroke-linejoin="${style.join}"`;
  // A miter tip reaches past the width by how sharp its corner is, a square cap by 1.42.
  const corner = style.join === 'miter' ? shape.facts.miter(along === 'area') : 1;
  const end = style.cap === 'square' ? 1.42 : 1;
  shape.margin = Math.max(shape.margin, (width / 2) * Math.max(corner, end));
  return `<use href="#${d}" fill="none" stroke="#000" stroke-width="${n(width)}"${cap}${join}${extra}/>`;
}

function area(shape: Shape): string {
  const rule = shape.outline.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '';
  return shared(
    shape,
    'area',
    () => `<path id="${shape.prefix}-area" d="${shape.facts.area}"${rule}/>`,
  );
}

/** The filled outline; open parts are closed, as filling does. */
const filled = (shape: Shape, extra = ''): string => `<use href="#${area(shape)}"${extra}/>`;

/** A reference to a mask holding `inner`; equal contents share one. */
function masked(shape: Shape, type: string, inner: string): string {
  const key = type + inner;
  let id = shape.masks.get(key);
  if (!id) {
    id = `${shape.prefix}-m${shape.masks.size}`;
    shape.masks.set(key, id);
    shape.defs.push(`<mask id="${id}"${type} maskUnits="userSpaceOnUse" ${REGION}>${inner}</mask>`);
  }
  return ` mask="url(#${id})"`;
}

/** Hides what `black` draws. */
const hiding = (shape: Shape, black: string): string =>
  masked(shape, '', `<rect ${REGION} fill="#fff"/>${black}`);

/** Keeps what is inside, or outside, the outline. */
function side(shape: Shape, keep: 'inside' | 'outside'): string {
  const rule = shape.outline.fillRule === 'evenodd' ? ' clip-rule="evenodd"' : '';
  const { d } = shape.facts;
  if (keep === 'outside')
    return hiding(shape, `<path d="${d}"${rule.replace('clip-rule', 'fill-rule')} fill="#000"/>`);
  const id = `${shape.prefix}-${keep}`;
  if (!shape.defs.some((def) => def.includes(`id="${id}"`)))
    shape.defs.push(`<clipPath id="${id}"><path d="${d}"${rule}/></clipPath>`);
  return ` clip-path="url(#${id})"`;
}

/** Everything but a band of `width` along the edge of the filled area. */
const withoutBand = (shape: Shape, width: number): string =>
  hiding(shape, stroked(shape, width, { join: 'miter', cap: 'butt' }, '', 'area'));

/** On and off lengths in pairs, as SVG repeats them. */
const pairsOf = (dash: number[]) => (dash.length % 2 ? [...dash, ...dash] : dash);

/**
 * A dash pattern whose dashes reach `by` further at both ends, its period
 * kept. `undefined` when nothing is painted: no dash has a length, and no cap
 * that makes a dot of one (`dots`).
 */
function dashes(dash: number[], by: number, dots = false): string | undefined {
  if (!dash.length) return '';
  const pairs = pairsOf(dash);
  const grown: number[] = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const [on = 0, off = 0] = [pairs[i], pairs[i + 1]];
    const length = on || dots ? Math.min(on + off, Math.max(0, on + 2 * by)) : 0;
    grown.push(length, on + off - length);
  }
  if (!dots && grown.every((v, i) => i % 2 === 1 || v === 0)) return undefined;
  if (grown.every((v, i) => i % 2 === 0 || v === 0)) return '';
  const offset = by ? ` stroke-dashoffset="${n(by)}"` : '';
  return ` stroke-dasharray="${grown.map(n).join(' ')}"${offset}`;
}

const LENGTH_STEPS = 64;

function lengthOf(sub: Subpath): number {
  let total = 0;
  for (const segment of segmentsOf(sub)) {
    let at = segment.from;
    for (let i = 1; i <= (segment.straight ? 1 : LENGTH_STEPS); i += 1) {
      const to = segment.straight ? segment.to : evaluate(segment, i / LENGTH_STEPS);
      total += Math.hypot(to.x - at.x, to.y - at.y);
      at = to;
    }
  }
  return total;
}

/**
 * Where the dashes are along a path of `length`: how far into it the first one
 * starts, how far past its end a dash grown by `by` would run, and whether one
 * is on at the end.
 */
function phase(dash: number[], length: number, by: number) {
  const pairs = pairsOf(dash);
  const period = pairs.reduce((sum, v) => sum + v, 0);
  let start = 0;
  let first: number | undefined;
  let last = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < pairs.length; i += 2) {
    const [on = 0, off = 0] = [pairs[i], pairs[i + 1]];
    if (on > 0 && start < length) {
      first ??= start;
      const lastStart = start + Math.floor((length - start - 1e-6) / period) * period;
      last = Math.max(last, lastStart + on);
    }
    start += on + off;
  }
  return {
    head: first === undefined ? 0 : Math.max(0, by - first),
    tail: Math.max(0, Math.min(last, length) + by - length),
    atStart: first === 0,
    atEnd: last >= length - 1e-3,
  };
}

/** A line of length `by` from an end of `sub`, onwards or back along it. */
function tip(sub: Subpath, end: 'head' | 'tail', by: number, towards: 'out' | 'in'): string {
  if (by <= 0) return '';
  const segments = segmentsOf(sub);
  const segment = end === 'head' ? segments[0] : segments.at(-1);
  if (!segment) return '';
  const [from, ...rest]: Point[] =
    end === 'head'
      ? [segment.from, segment.c1, segment.c2, segment.to]
      : [segment.to, segment.c2, segment.c1, segment.from];
  const to = rest.find((p) => Math.hypot(p.x - (from?.x ?? 0), p.y - (from?.y ?? 0)) > 1e-9);
  if (!from || !to) return '';
  const length = Math.hypot(from.x - to.x, from.y - to.y);
  const sign = towards === 'out' ? 1 : -1;
  const x = from.x + ((from.x - to.x) / length) * by * sign;
  const y = from.y + ((from.y - to.y) / length) * by * sign;
  return `M${n(from.x)} ${n(from.y)}L${n(x)} ${n(y)}`;
}

/**
 * What a wider or narrower stroke with butt ends does not do by itself: ends
 * that move along the path. `add` holds paths painted like the stroke (their
 * attributes), `cut` is removed, and `past` is how far `add` leaves the path.
 */
function ends(shape: Shape, dash: number[], by: number) {
  const add: string[] = [];
  let lines = '';
  let cut = '';
  let past = 0;
  for (const [i, sub] of shape.outline.subpaths.entries()) {
    if (!dash.length) {
      if (sub.closed) continue;
      past = Math.max(past, by);
      for (const end of ['head', 'tail'] as const)
        if (by > 0) lines += tip(sub, end, by, 'out');
        else cut += tip(sub, end, -by, 'in');
      continue;
    }
    const length = shape.facts.length(i);
    const at = phase(dash, length, Math.max(0, by));
    if (!sub.closed) {
      if (by > 0) {
        lines += tip(sub, 'head', at.head, 'out') + tip(sub, 'tail', at.tail, 'out');
        past = Math.max(past, at.head, at.tail);
      } else if (at.atEnd) cut += tip(sub, 'tail', -by, 'in');
      continue;
    }
    // A pattern grown solid already runs all the way round.
    if (by > 0 && dashes(dash, by) === '') continue;
    // Around the start of a closed path a dash carries on along the path.
    const d = shape.facts.parts[i];
    const piece = (pattern: number[]) =>
      add.push(`d="${d}" stroke-dasharray="${pattern.map(n).join(' ')}"`);
    if (by > 0) {
      if (at.head > 0 && at.head < length) piece([0, length - at.head, at.head, length]);
      if (at.tail > 0) piece([at.tail, length]);
    } else if (at.atStart && at.atEnd) piece([-by, length]);
  }
  if (lines) add.push(`d="${lines}"`);
  return { add, cut, past };
}

/** A stroke as it is painted, every edge of it `by` further out. */
function grownStroke(shape: Shape, stroke: ResolvedStroke, by: number): string {
  const align = shape.closed ? stroke.align : 'center';
  const butt = stroke.cap === 'butt';
  // Round and square caps move with the width.
  const dash = dashes(stroke.dash, butt ? by : 0, !butt);
  if (dash === undefined) return '';
  const tips = butt && by ? ends(shape, stroke.dash, by) : { add: [], cut: '', past: 0 };
  const line = (width: number, extra = '', pattern = dash) => {
    let out = stroked(shape, width, stroke, pattern + extra);
    // The corner of an end moved off the path lies up to this far from it.
    if (tips.past) shape.margin = Math.max(shape.margin, tips.past + width / 2);
    for (const attributes of tips.add)
      out += `<path ${attributes} fill="none" stroke="#000" stroke-width="${n(width)}"${extra}/>`;
    if (!tips.cut) return out;
    const hidden = hiding(
      shape,
      `<path d="${tips.cut}" fill="none" stroke="#000" stroke-width="${n(2 * width + 2)}"/>`,
    );
    return `<g${hidden}>${out}</g>`;
  };
  if (align === 'center') {
    const width = stroke.width + 2 * by;
    return width > 0 ? line(width) : '';
  }
  const cut = side(shape, align);
  if (by > 0) {
    // Past the outline the caps of an aligned stroke, as wide as the stroke
    // itself, are not drawn by a line only `2 * by` wide.
    const across = butt ? dash : (dashes(stroke.dash, stroke.width, true) as string);
    return line(2 * by, '', across) + line(2 * (stroke.width + by), cut);
  }
  if (stroke.width + 2 * by <= 0) return '';
  const band = withoutBand(shape, -2 * by);
  return `<g${band}>${line(2 * (stroke.width + by), cut)}</g>`;
}

/** How far a stroke reaches outwards from the outline. */
const outward = (shape: Shape, s: ResolvedStroke) => {
  const align = shape.closed ? s.align : 'center';
  return align === 'outside' ? s.width : align === 'center' ? s.width / 2 : 0;
};

const group = (alpha: number, markup: string) =>
  !markup ? '' : alpha < 1 ? `<g opacity="${n(alpha)}">${markup}</g>` : `<g>${markup}</g>`;

/**
 * The filled area and solid strokes shrunk as one, the edge of which lies
 * `edge` outside the outline. A closing line of an open part carries no stroke,
 * so it moves in by the whole of `by`.
 */
function shrunk(
  shape: Shape,
  by: number,
  edge: number,
  cap: ResolvedStroke['cap'] = 'butt',
): string {
  const miter = { join: 'miter', cap: 'butt' } as const;
  const closing = shape.outline.subpaths
    .filter((sub) => !sub.closed && sub.points.length > 1)
    .map((sub) => {
      const [from, to] = [sub.points.at(-1) as Point, sub.points[0] as Point];
      return `M${n(from.x)} ${n(from.y)}L${n(to.x)} ${n(to.y)}`;
    })
    .join('');
  if (!closing) {
    if (edge > 0) return filled(shape) + stroked(shape, 2 * edge, miter, '', 'area');
    return edge < 0 ? `<g${withoutBand(shape, -2 * edge)}>${filled(shape)}</g>` : filled(shape);
  }
  const along = edge < 0 ? stroked(shape, -2 * edge, miter, '', 'area') : '';
  const hidden = hiding(
    shape,
    `${along}<path d="${closing}" fill="none" stroke="#000" stroke-width="${n(-2 * by)}"/>`,
  );
  // The ends of an open outline keep the caps, shortened with the width.
  const ends = edge > 0 ? stroked(shape, 2 * edge, { join: 'miter', cap }) : '';
  return `<g${hidden}>${filled(shape)}</g>${ends}`;
}

/**
 * What the layer paints, grown by `by` (shrunk when negative), in black with
 * the alpha of each paint.
 */
function painted(shape: Shape, by: number): string {
  const { fills, strokes } = shape.paint;
  let out = '';
  if (by >= 0) {
    for (const fill of fills) {
      const edge = by > 0 ? stroked(shape, 2 * by, { join: 'miter', cap: 'butt' }, '', 'area') : '';
      out += group(alphaOf(fill), filled(shape) + edge);
    }
    for (const stroke of strokes)
      out += group(alphaOf(stroke.paint), grownStroke(shape, stroke, by));
  } else if (fills.some((fill) => alphaOf(fill) > 0)) out = shrunkPaint(shape, by);
  else
    for (const stroke of strokes)
      out += group(alphaOf(stroke.paint), grownStroke(shape, stroke, by));
  return out;
}

/**
 * A filled layer shrunk. The fill and solid strokes make one area, whose edge
 * moves inwards; a stroke keeps its own alpha inside what is left of it. Dashed
 * strokes shrink on their own beside it.
 */
function shrunkPaint(shape: Shape, by: number): string {
  const { fills, strokes } = shape.paint;
  const solid = strokes.filter((s) => !s.dash.length && alphaOf(s.paint) > 0);
  const edge = Math.max(0, ...solid.map((s) => outward(shape, s))) + by;
  // The caps of the widest solid stroke, a round or square one first.
  const widest = solid.filter((s) => outward(shape, s) + by === edge);
  const cap = widest.find((s) => s.cap !== 'butt')?.cap;
  let out = '';
  // A band as deep as half the shorter side leaves nothing of the area.
  const box = pathBounds(shape.outline.subpaths);
  if (!box || -edge < Math.min(box.width, box.height) / 2) {
    // Fills lie over each other: what shows through them all is left.
    const fill = 1 - fills.reduce((left, f) => left * (1 - alphaOf(f)), 1);
    if (solid.length && Math.min(fill, ...solid.map((s) => alphaOf(s.paint))) < 1) {
      out += group(fill, shrunk(shape, by, Math.min(edge, 0)));
      const left = masked(shape, ' mask-type="alpha"', shrunk(shape, by, edge, cap));
      for (const s of solid)
        out += group(alphaOf(s.paint), `<g${left}>${grownStroke(shape, s, 0)}</g>`);
    } else out += group(fill, shrunk(shape, by, edge, cap));
  }
  for (const stroke of strokes)
    if (stroke.dash.length) out += group(alphaOf(stroke.paint), grownStroke(shape, stroke, by));
  return out;
}

/**
 * The silhouette of a layer and the region that holds it: the region follows
 * from the widths actually drawn.
 */
export function silhouette(
  layer: Pick<Shape, 'outline' | 'closed' | 'paint' | 'prefix' | 'facts'>,
  by: number,
  regionFor: (margin: number) => Region,
): { source: string; region: Region; defs: string[] } {
  const shape: Shape = { ...layer, defs: [], masks: new Map(), margin: 0 };
  const source = painted(shape, by);
  const region = regionFor(shape.margin);
  return { source, region, defs: shape.defs.map((def) => def.replaceAll(REGION, rect(region))) };
}

/** Blur, offset and colour of one shadow; an inset one is cast by all but its input. */
export function castFilter(s: ResolvedShadow, id: string, region: Region): string {
  const invert = s.inset
    ? '<feComponentTransfer><feFuncA type="table" tableValues="1 0"/></feComponentTransfer>'
    : '';
  const blur = s.blur > 0 ? `<feGaussianBlur stdDeviation="${n(s.blur / 2)}"/>` : '';
  return `<filter id="${id}" filterUnits="userSpaceOnUse" ${rect(region)} color-interpolation-filters="sRGB">${invert}${blur}<feOffset dx="${n(s.x)}" dy="${n(s.y)}" result="o"/><feFlood flood-color="${s.color}" flood-opacity="${n(s.alpha)}"/><feComposite in2="o" operator="in"/></filter>`;
}
