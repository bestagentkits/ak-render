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
  /** Mask definitions write `REGION` where the region goes, known last. */
  defs: string[];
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

/** The outline as filling closes it: with a straight line. */
const areaData = (outline: Outline) =>
  outline.subpaths.map((sub) => formatPathData([sub]) + (sub.closed ? '' : 'Z')).join('');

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
      : shared(
          shape,
          'd',
          () => `<path id="${shape.prefix}-d" d="${formatPathData(shape.outline.subpaths)}"/>`,
        );
  const cap = style.cap === 'butt' ? '' : ` stroke-linecap="${style.cap}"`;
  const join = style.join === 'miter' ? '' : ` stroke-linejoin="${style.join}"`;
  // A miter tip reaches past the width by how sharp its corner is, a square cap by 1.42.
  const corner = style.join === 'miter' ? miterRatio(shape.outline.subpaths, along === 'area') : 1;
  const end = style.cap === 'square' ? 1.42 : 1;
  shape.margin = Math.max(shape.margin, (width / 2) * Math.max(corner, end));
  return `<use href="#${d}" fill="none" stroke="#000" stroke-width="${n(width)}"${cap}${join}${extra}/>`;
}

function area(shape: Shape): string {
  const rule = shape.outline.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '';
  return shared(
    shape,
    'area',
    () => `<path id="${shape.prefix}-area" d="${areaData(shape.outline)}"${rule}/>`,
  );
}

/** The filled outline; open parts are closed, as filling does. */
const filled = (shape: Shape, extra = ''): string => `<use href="#${area(shape)}"${extra}/>`;

/** A mask over the whole region that hides what `black` draws. */
function hiding(shape: Shape, name: string, black: () => string): string {
  const id = `${shape.prefix}-${name}`;
  if (!shape.defs.some((def) => def.includes(`id="${id}"`))) {
    const inner = black();
    shape.defs.push(
      `<mask id="${id}" maskUnits="userSpaceOnUse" ${REGION}><rect ${REGION} fill="#fff"/>${inner}</mask>`,
    );
  }
  return ` mask="url(#${id})"`;
}

/** Keeps what is inside, or outside, the outline. */
function side(shape: Shape, keep: 'inside' | 'outside'): string {
  const rule = shape.outline.fillRule === 'evenodd' ? ' clip-rule="evenodd"' : '';
  const d = formatPathData(shape.outline.subpaths);
  if (keep === 'outside')
    return hiding(
      shape,
      keep,
      () => `<path d="${d}"${rule.replace('clip-rule', 'fill-rule')} fill="#000"/>`,
    );
  const id = `${shape.prefix}-${keep}`;
  if (!shape.defs.some((def) => def.includes(`id="${id}"`)))
    shape.defs.push(`<clipPath id="${id}"><path d="${d}"${rule}/></clipPath>`);
  return ` clip-path="url(#${id})"`;
}

const nameOf = (value: number) => String(n(value)).replace(/[^0-9]/g, '_');

/** Everything but a band of `width` along the edge of the filled area. */
const withoutBand = (shape: Shape, width: number): string =>
  hiding(shape, `band${nameOf(width)}`, () =>
    stroked(shape, width, { join: 'miter', cap: 'butt' }, '', 'area'),
  );

/** On and off lengths in pairs, as SVG repeats them. */
const pairsOf = (dash: number[]) => (dash.length % 2 ? [...dash, ...dash] : dash);

/**
 * A dash pattern whose dashes reach `by` further at both ends, its period
 * kept. `undefined` when no dash has a length, so that nothing is painted.
 */
function dashes(dash: number[], by: number): string | undefined {
  if (!dash.length) return '';
  const pairs = pairsOf(dash);
  const grown: number[] = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const [on = 0, off = 0] = [pairs[i], pairs[i + 1]];
    const length = on ? Math.min(on + off, Math.max(0, on + 2 * by)) : 0;
    grown.push(length, on + off - length);
  }
  if (grown.every((v, i) => i % 2 === 1 || v === 0)) return undefined;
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
 * attributes), `cut` is removed.
 */
function ends(shape: Shape, dash: number[], by: number): { add: string[]; cut: string } {
  const add: string[] = [];
  let lines = '';
  let cut = '';
  for (const sub of shape.outline.subpaths) {
    if (!dash.length) {
      if (sub.closed) continue;
      for (const end of ['head', 'tail'] as const)
        if (by > 0) lines += tip(sub, end, by, 'out');
        else cut += tip(sub, end, -by, 'in');
      continue;
    }
    const length = lengthOf(sub);
    const at = phase(dash, length, Math.max(0, by));
    if (!sub.closed) {
      if (by > 0) lines += tip(sub, 'head', at.head, 'out') + tip(sub, 'tail', at.tail, 'out');
      else if (at.atEnd) cut += tip(sub, 'tail', -by, 'in');
      continue;
    }
    // A pattern grown solid already runs all the way round.
    if (by > 0 && dashes(dash, by) === '') continue;
    // Around the start of a closed path a dash carries on along the path.
    const d = formatPathData([sub]);
    const piece = (pattern: number[]) =>
      add.push(`d="${d}" stroke-dasharray="${pattern.map(n).join(' ')}"`);
    if (by > 0) {
      if (at.head > 0 && at.head < length) piece([0, length - at.head, at.head, length]);
      if (at.tail > 0) piece([at.tail, length]);
    } else if (at.atStart && at.atEnd) piece([-by, length]);
  }
  if (lines) add.push(`d="${lines}"`);
  return { add, cut };
}

/** A stroke as it is painted, every edge of it `by` further out. */
function grownStroke(shape: Shape, stroke: ResolvedStroke, by: number): string {
  const align = shape.closed ? stroke.align : 'center';
  const butt = stroke.cap === 'butt';
  // Round and square caps move with the width.
  const dash = dashes(stroke.dash, butt ? by : 0);
  if (dash === undefined) return '';
  const tips = butt && by ? ends(shape, stroke.dash, by) : { add: [], cut: '' };
  const line = (width: number, extra = '', pattern = dash) => {
    let out = stroked(shape, width, stroke, pattern + extra);
    for (const attributes of tips.add)
      out += `<path ${attributes} fill="none" stroke="#000" stroke-width="${n(width)}"${extra}/>`;
    if (!tips.cut) return out;
    const hidden = hiding(
      shape,
      `ends${nameOf(width)}`,
      () => `<path d="${tips.cut}" fill="none" stroke="#000" stroke-width="${n(2 * width + 2)}"/>`,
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
    const across = butt ? dash : (dashes(stroke.dash, stroke.width) ?? dash);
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
function shrunk(shape: Shape, by: number, edge: number): string {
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
  const hidden = hiding(shape, 'closing', () => {
    const along = edge < 0 ? stroked(shape, -2 * edge, miter, '', 'area') : '';
    return `${along}<path d="${closing}" fill="none" stroke="#000" stroke-width="${n(-2 * by)}"/>`;
  });
  return `<g${hidden}>${filled(shape)}</g>${edge > 0 ? stroked(shape, 2 * edge, miter) : ''}`;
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
  } else if (fills.length) {
    // The fill and solid strokes make one area, whose edge moves inwards.
    const solid = strokes.filter((s) => !s.dash.length);
    const edge = Math.max(0, ...solid.map((s) => outward(shape, s))) + by;
    // A band as deep as half the shorter side leaves nothing of the shape.
    const box = pathBounds(shape.outline.subpaths);
    if (box && -edge >= Math.min(box.width, box.height) / 2) return '';
    const alpha = Math.max(...fills.map(alphaOf), ...solid.map((s) => alphaOf(s.paint)));
    out = group(alpha, shrunk(shape, by, edge));
  } else
    for (const stroke of strokes)
      out += group(alphaOf(stroke.paint), grownStroke(shape, stroke, by));
  return out;
}

/**
 * The silhouette of a layer and the region that holds it: the region follows
 * from the widths actually drawn.
 */
export function silhouette(
  layer: Pick<Shape, 'outline' | 'closed' | 'paint' | 'prefix'>,
  by: number,
  regionFor: (margin: number) => Region,
): { source: string; region: Region; defs: string[] } {
  const shape: Shape = { ...layer, defs: [], margin: 0 };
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
