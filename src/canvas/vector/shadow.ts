/**
 * Shadows with spread, drawn as geometry: the outline filled and stroked wider
 * or narrower, then blurred and offset. A filter cannot grow a shape by much
 * (browsers cap the radius) and the cost of chaining it grows with the spread.
 */
import type { LayerPaint, ResolvedPaint, ResolvedShadow, ResolvedStroke } from './paint.js';
import { pathBounds, segmentsOf } from './path.js';
import { formatPathData, formatNumber as n } from './path-data.js';
import type { Outline, Point } from './types.js';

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
  region: Region;
  defs: string[];
}

/** Where the layer's `<path>` copies for silhouettes are kept. */
function shared(shape: Shape, name: 'd' | 'area', markup: () => string): string {
  const id = `${shape.prefix}-${name}`;
  if (!shape.defs.some((def) => def.includes(`id="${id}"`))) shape.defs.push(markup());
  return id;
}

function stroked(
  shape: Shape,
  width: number,
  style: Pick<ResolvedStroke, 'join' | 'cap'>,
  extra = '',
): string {
  const d = shared(
    shape,
    'd',
    () => `<path id="${shape.prefix}-d" d="${formatPathData(shape.outline.subpaths)}"/>`,
  );
  const cap = style.cap === 'butt' ? '' : ` stroke-linecap="${style.cap}"`;
  const join = style.join === 'miter' ? '' : ` stroke-linejoin="${style.join}"`;
  return `<use href="#${d}" fill="none" stroke="#000" stroke-width="${n(width)}"${cap}${join}${extra}/>`;
}

/** The filled outline; open parts are closed, as filling does. */
function filled(shape: Shape, extra = ''): string {
  const d = formatPathData(shape.outline.subpaths.map((sub) => ({ ...sub, closed: true })));
  const rule = shape.outline.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '';
  const id = shared(shape, 'area', () => `<path id="${shape.prefix}-area" d="${d}"${rule}/>`);
  return `<use href="#${id}"${extra}/>`;
}

/** Keeps what is inside, or outside, the outline. */
function side(shape: Shape, keep: 'inside' | 'outside'): string {
  const id = `${shape.prefix}-${keep}`;
  if (!shape.defs.some((def) => def.includes(`id="${id}"`))) {
    const rule = shape.outline.fillRule === 'evenodd' ? ' clip-rule="evenodd"' : '';
    const d = formatPathData(shape.outline.subpaths);
    shape.defs.push(
      keep === 'inside'
        ? `<clipPath id="${id}"><path d="${d}"${rule}/></clipPath>`
        : `<mask id="${id}" maskUnits="userSpaceOnUse" ${rect(shape.region)}><rect ${rect(shape.region)} fill="#fff"/><path d="${d}"${rule.replace('clip-rule', 'fill-rule')} fill="#000"/></mask>`,
    );
  }
  return keep === 'inside' ? ` clip-path="url(#${id})"` : ` mask="url(#${id})"`;
}

/** Everything but a band of `width` along the outline. */
function withoutBand(shape: Shape, width: number): string {
  const id = `${shape.prefix}-band${String(n(width)).replace(/[^0-9]/g, '_')}`;
  if (!shape.defs.some((def) => def.includes(`id="${id}"`)))
    shape.defs.push(
      `<mask id="${id}" maskUnits="userSpaceOnUse" ${rect(shape.region)}><rect ${rect(shape.region)} fill="#fff"/>${stroked(shape, width, { join: 'miter', cap: 'butt' })}</mask>`,
    );
  return ` mask="url(#${id})"`;
}

/** A dash pattern whose dashes reach `by` further at both ends. */
function dashes(dash: number[], by: number): string {
  if (!dash.length) return '';
  const pairs = dash.length % 2 ? [...dash, ...dash] : dash;
  const grown = pairs.map((v, i) => Math.max(0, i % 2 ? v - 2 * by : v + 2 * by));
  if (grown.every((v, i) => i % 2 === 0 || v === 0)) return '';
  return ` stroke-dasharray="${grown.map(n).join(' ')}" stroke-dashoffset="${n(by)}"`;
}

/** Butt ends moved `by` along the path, which a wider stroke alone does not do. */
function ends(shape: Shape, width: number, by: number): string {
  let d = '';
  const extend = (from: Point, ...towards: Point[]) => {
    for (const to of towards) {
      const length = Math.hypot(from.x - to.x, from.y - to.y);
      if (length <= 1e-9) continue;
      const x = from.x + ((from.x - to.x) / length) * by;
      const y = from.y + ((from.y - to.y) / length) * by;
      d += `M${n(from.x)} ${n(from.y)}L${n(x)} ${n(y)}`;
      return;
    }
  };
  for (const sub of shape.outline.subpaths) {
    if (sub.closed) continue;
    const segments = segmentsOf(sub);
    const first = segments[0];
    const last = segments.at(-1);
    if (!first || !last) continue;
    extend(first.from, first.c1, first.c2, first.to);
    extend(last.to, last.c2, last.c1, last.from);
  }
  return d ? `<path d="${d}" fill="none" stroke="#000" stroke-width="${n(width)}"/>` : '';
}

/** A stroke as it is painted, every edge of it `by` further out. */
function grownStroke(shape: Shape, stroke: ResolvedStroke, by: number): string {
  const align = shape.closed ? stroke.align : 'center';
  const dash = dashes(stroke.dash, by);
  if (align === 'center') {
    const width = stroke.width + 2 * by;
    if (width <= 0) return '';
    const caps = !shape.closed && stroke.cap === 'butt' && by > 0;
    return stroked(shape, width, stroke, dash) + (caps ? ends(shape, width, by) : '');
  }
  const cut = side(shape, align);
  if (by > 0)
    return (
      stroked(shape, 2 * by, stroke, dash) +
      stroked(shape, 2 * (stroke.width + by), stroke, dash + cut)
    );
  if (stroke.width + 2 * by <= 0) return '';
  const band = withoutBand(shape, -2 * by);
  return `<g${band}>${stroked(shape, 2 * (stroke.width + by), stroke, dash + cut)}</g>`;
}

/** How far a stroke reaches outwards from the outline. */
const outward = (shape: Shape, s: ResolvedStroke) => {
  const align = shape.closed ? s.align : 'center';
  return align === 'outside' ? s.width : align === 'center' ? s.width / 2 : 0;
};

const group = (alpha: number, markup: string) =>
  !markup ? '' : alpha < 1 ? `<g opacity="${n(alpha)}">${markup}</g>` : `<g>${markup}</g>`;

/**
 * What the layer paints, grown by `by` (shrunk when negative), in black with
 * the alpha of each paint.
 */
export function silhouette(shape: Shape, by: number): string {
  const { fills, strokes } = shape.paint;
  let out = '';
  if (by >= 0) {
    for (const fill of fills) {
      const edge = by > 0 ? stroked(shape, 2 * by, { join: 'miter', cap: 'butt' }) : '';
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
    const body =
      edge > 0
        ? filled(shape) + stroked(shape, 2 * edge, { join: 'miter', cap: 'butt' })
        : edge < 0
          ? `<g${withoutBand(shape, -2 * edge)}>${filled(shape)}</g>`
          : filled(shape);
    out = group(Math.max(...fills.map(alphaOf), ...solid.map((s) => alphaOf(s.paint))), body);
  } else
    for (const stroke of strokes)
      out += group(alphaOf(stroke.paint), grownStroke(shape, stroke, by));
  return out;
}

/** Blur, offset and colour of one shadow; an inset one is cast by all but its input. */
export function castFilter(s: ResolvedShadow, id: string, region: Region): string {
  const invert = s.inset
    ? '<feComponentTransfer><feFuncA type="table" tableValues="1 0"/></feComponentTransfer>'
    : '';
  const blur = s.blur > 0 ? `<feGaussianBlur stdDeviation="${n(s.blur / 2)}"/>` : '';
  return `<filter id="${id}" filterUnits="userSpaceOnUse" ${rect(region)} color-interpolation-filters="sRGB">${invert}${blur}<feOffset dx="${n(s.x)}" dy="${n(s.y)}" result="o"/><feFlood flood-color="${s.color}" flood-opacity="${n(s.alpha)}"/><feComposite in2="o" operator="in"/></filter>`;
}
