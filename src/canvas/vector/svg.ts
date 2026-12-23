/**
 * SVG for a shape or path layer, in the layer's box space. Every string put
 * into markup is a number, a parsed hex colour, a fixed keyword or escaped.
 * The caller supplies the layer transform and opacity.
 */
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { isClosedOutline, nodeOutline } from './bounds-hit.js';
import {
  type LayerPaint,
  layerPaint,
  type ResolvedPaint,
  type ResolvedShadow,
  SHADOW_SPREAD_LIMIT,
} from './paint.js';
import { pathBounds } from './path.js';
import { formatNumber as n } from './path-data.js';
import { castFilter, measure, type Region, rect, silhouette } from './shadow.js';
import type { Outline, Size } from './types.js';

export interface SvgFragment {
  /** Contents for a `<defs>`: gradients, filters, clips and masks. */
  defs: string;
  body: string;
}

export interface SvgOptions {
  /** Unique in the output; ids in `defs` start with it. */
  idPrefix: string;
  /**
   * The content is a picture: a shadow with spread is then cast by its pixels
   * and not by the outline.
   */
  castByPixels?: boolean;
  /**
   * Cast shadows from a second use of the paint, so that the paint itself is
   * under no filter. A PDF keeps what is under no filter as text and vectors.
   */
  apart?: boolean;
  /**
   * Where the content paints, when it can leave the box. A filter cuts what is
   * outside its region, so the region of the shadows takes all of it in.
   */
  holds?: Region | undefined;
}

/** An id that is safe in `url(#...)`, distinct for distinct input. */
export function svgId(value: string): string {
  return value.replace(/[^A-Za-z0-9-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`);
}

function paintAttributes(
  paint: ResolvedPaint,
  target: 'fill' | 'stroke',
  size: Size,
  id: string,
  defs: string[],
): string {
  if (paint.kind === 'solid') {
    const opacity = paint.alpha < 1 ? ` ${target}-opacity="${n(paint.alpha)}"` : '';
    return `${target}="${paint.color}"${opacity}`;
  }
  const stops = paint.stops
    .map(
      (s) =>
        `<stop offset="${n(s.at)}" stop-color="${s.color}"${s.alpha < 1 ? ` stop-opacity="${n(s.alpha)}"` : ''}/>`,
    )
    .join('');
  // Fractions of the box, mapped by a transform so a radial one is elliptical.
  const space = `gradientUnits="userSpaceOnUse" gradientTransform="scale(${n(size.width || 1)} ${n(size.height || 1)})"`;
  const { from, to } = paint;
  defs.push(
    paint.kind === 'linear'
      ? `<linearGradient id="${id}" ${space} x1="${n(from.x)}" y1="${n(from.y)}" x2="${n(to.x)}" y2="${n(to.y)}">${stops}</linearGradient>`
      : `<radialGradient id="${id}" ${space} cx="${n(from.x)}" cy="${n(from.y)}" r="${n(Math.hypot(to.x - from.x, to.y - from.y))}">${stops}</radialGradient>`,
  );
  const opacity = paint.alpha < 1 ? ` ${target}-opacity="${n(paint.alpha)}"` : '';
  return `${target}="url(#${id})"${opacity}`;
}

/**
 * The most a picture's shadow can spread. It is cast by the picture's own
 * pixels through one morphology, whose radius browsers cap at 256 device pixels.
 */
export const PICTURE_SPREAD_LIMIT = 64;
const spreadOf = (s: ResolvedShadow) => Math.min(Math.abs(s.spread), SHADOW_SPREAD_LIMIT);

/** How far the shadows reach from what casts them. `drawn` as in `reach`. */
const shadowReach = (shadows: ResolvedShadow[], drawn?: number) =>
  Math.max(
    0,
    ...shadows.map(
      (s) =>
        Math.max(Math.abs(s.x), Math.abs(s.y)) +
        s.blur * 1.5 +
        (drawn === undefined ? spreadOf(s) : 0),
    ),
  );

/** For boxes that meet exactly. */
const SLACK = 0.01;

/** `region`, grown where `holds` or a shadow cast by it would fall outside. */
function around(region: Region, holds: Region, shadows: ResolvedShadow[]): Region {
  // The same room is asked for on both sides of the test, so that an inner
  // shadow does not come and go with the width of what leaves the box.
  const margin = shadowReach(shadows) + 1;
  const fits =
    holds.x - margin >= region.x - SLACK &&
    holds.y - margin >= region.y - SLACK &&
    holds.x + holds.width + margin <= region.x + region.width + SLACK &&
    holds.y + holds.height + margin <= region.y + region.height + SLACK;
  if (fits) return region;
  const x = Math.min(region.x, holds.x - margin);
  const y = Math.min(region.y, holds.y - margin);
  return {
    x,
    y,
    width: Math.max(region.x + region.width, holds.x + holds.width + margin) - x,
    height: Math.max(region.y + region.height, holds.y + holds.height + margin) - y,
  };
}

/**
 * Everything the strokes and shadows of an outline can reach. `drawn` is how
 * far a silhouette paints, which then holds the spread.
 */
function reach(outline: Outline, size: Size, paint: LayerPaint, drawn?: number): Region {
  const box = pathBounds(outline.subpaths) ?? { x: 0, y: 0, ...size };
  // Miter joins reach up to four half widths past the outline.
  const stroke = Math.max(drawn ?? 0, ...paint.strokes.map((s) => s.width * 4));
  const margin = stroke + shadowReach(paint.shadows, drawn) + 1;
  return {
    x: box.x - margin,
    y: box.y - margin,
    width: box.width + 2 * margin,
    height: box.height + 2 * margin,
  };
}

/**
 * One filter for all shadows, used where none of them needs geometry. Outer
 * ones are cast by the painted shape and lie under it; inner ones are cast
 * inwards from its edge and lie over it. A picture's spread is applied here
 * and grows with square corners (a morphology limit).
 */
function shadowFilter(
  shadows: ResolvedShadow[],
  id: string,
  region: Region,
  graphic = true,
): string {
  const parts: string[] = [];
  const results = shadows.map((s, i) => {
    let from = 'SourceAlpha';
    const step = (markup: string, result: string) => {
      parts.push(markup.replace('%in', from).replace('%out', result));
      from = result;
    };
    if (s.inset)
      step(
        `<feComponentTransfer in="%in" result="%out"><feFuncA type="table" tableValues="1 0"/></feComponentTransfer>`,
        `i${i}`,
      );
    // A morphology of radius zero erases, so it is written only for a spread.
    const radius = Math.min(spreadOf(s), PICTURE_SPREAD_LIMIT);
    if (radius)
      step(
        `<feMorphology in="%in" operator="${s.spread > 0 ? 'dilate' : 'erode'}" radius="${n(radius)}" result="%out"/>`,
        `m${i}`,
      );
    step(`<feGaussianBlur in="%in" stdDeviation="${n(s.blur / 2)}" result="%out"/>`, `b${i}`);
    step(`<feOffset in="%in" dx="${n(s.x)}" dy="${n(s.y)}" result="%out"/>`, `o${i}`);
    parts.push(
      `<feFlood flood-color="${s.color}" flood-opacity="${n(s.alpha)}" result="c${i}"/>`,
      `<feComposite in="c${i}" in2="${from}" operator="in" result="s${i}"/>`,
    );
    if (s.inset)
      parts.push(`<feComposite in="s${i}" in2="SourceAlpha" operator="in" result="s${i}"/>`);
    return { inset: s.inset, name: `s${i}` };
  });
  const order = [
    ...results.filter((r) => !r.inset).map((r) => r.name),
    ...(graphic ? ['SourceGraphic'] : []),
    ...results.filter((r) => r.inset).map((r) => r.name),
  ];
  const merge = order.map((name) => `<feMergeNode in="${name}"/>`).join('');
  return `<filter id="${id}" filterUnits="userSpaceOnUse" ${rect(region)} color-interpolation-filters="sRGB">${parts.join('')}<feMerge>${merge}</feMerge></filter>`;
}

/** The same shadows cast by a copy of the paint, which is left under no filter. */
function shadowsApart(
  shadows: ResolvedShadow[],
  prefix: string,
  region: Region,
  markup: string,
  defs: string[],
): string {
  const body = `${prefix}-body`;
  const cast = (inset: boolean) => {
    const own = shadows.filter((s) => s.inset === inset);
    if (!own.length) return '';
    const id = `${prefix}-fx${inset ? '-in' : ''}`;
    defs.push(shadowFilter(own, id, region, false));
    return `<g data-ak-cast="shadow" filter="url(#${id})"><use href="#${body}"/></g>`;
  };
  return `${cast(false)}<g id="${body}">${markup}</g>${cast(true)}`;
}

/**
 * The shadows of a shape, each on its own: the paint itself casts one with no
 * spread, and a silhouette of the grown or shrunk outline casts the others.
 */
function spreadShadows(
  outline: Outline,
  paint: LayerPaint,
  size: Size,
  prefix: string,
  markup: string,
  defs: string[],
  facts: ReturnType<typeof measure>,
  holds?: Region,
): string {
  // Only content that leaves the outline asks for more room than the outline.
  const box = pathBounds(outline.subpaths) ?? { x: 0, y: 0, ...size };
  const leaves =
    holds &&
    (holds.x < box.x - SLACK ||
      holds.y < box.y - SLACK ||
      holds.x + holds.width > box.x + box.width + SLACK ||
      holds.y + holds.height > box.y + box.height + SLACK)
      ? holds
      : undefined;
  const roomFor = (region: Region, shadows: ResolvedShadow[]) =>
    leaves ? around(region, leaves, shadows) : region;
  const under: string[] = [];
  const over: string[] = [];
  const closed = isClosedOutline(outline);
  const body = `${prefix}-body`;
  const painted = `${prefix}-painted`;
  paint.shadows.forEach((s, i) => {
    const spread = Math.sign(s.spread) * spreadOf(s);
    // An inner shadow is cast by the outside, which grows as the shape shrinks.
    const by = s.inset ? -spread : spread;
    const only = { ...paint, shadows: [s] };
    let region = reach(outline, size, only);
    let source = `<use href="#${body}"/>`;
    if (spread) {
      const shape = { outline, closed, paint, facts, prefix: `${prefix}-sh${i}` };
      const drawn = silhouette(shape, by, (margin) => reach(outline, size, only, margin));
      region = drawn.region;
      defs.push(...drawn.defs);
      // A browser skips the filter of an empty group, which for an inner shadow
      // would lose a shadow that covers everything.
      source = drawn.source || `<rect ${rect(region)} fill-opacity="0"/>`;
    }
    // An inner shadow lies over the content, and a shadow with no spread is
    // cast by it, so either one needs the room the content takes.
    if (s.inset || !spread) region = roomFor(region, [s]);
    defs.push(castFilter(s, `${prefix}-fx${i}`, region));
    // Marked, so that a reader without the filter drops it instead of painting it.
    const cast = `<g data-ak-cast="shadow" filter="url(#${prefix}-fx${i})">${source}</g>`;
    if (s.inset) over.push(cast);
    else under.push(cast);
  });
  if (over.length)
    defs.push(
      `<mask id="${painted}" mask-type="alpha" maskUnits="userSpaceOnUse" ${rect(roomFor(reach(outline, size, paint), paint.shadows))}><use href="#${body}"/></mask>`,
    );
  const inner = over.length ? `<g mask="url(#${painted})">${over.join('')}</g>` : '';
  return `${under.join('')}<g id="${body}">${markup}</g>${inner}`;
}

/**
 * Fills, `content`, strokes and shadows of an outline. Fills and strokes are
 * plain `<path>` elements, so their points stay editable in an SVG export.
 */
export function outlineSvg(
  outline: Outline,
  paint: LayerPaint,
  size: Size,
  options: SvgOptions,
  content = '',
): SvgFragment {
  const prefix = svgId(options.idPrefix);
  const defs: string[] = [];
  const facts = measure(outline);
  const { d } = facts;
  const rule = outline.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '';
  const region = reach(outline, size, paint);
  const body: string[] = paint.fills.map(
    (fill, i) =>
      `<path d="${d}"${rule} ${paintAttributes(fill, 'fill', size, `${prefix}-f${i}`, defs)}/>`,
  );
  body.push(content);
  const closed = isClosedOutline(outline);
  const used = new Set<string>();
  paint.strokes.forEach((stroke, i) => {
    const align = closed ? stroke.align : 'center';
    const attributes = [
      paintAttributes(stroke.paint, 'stroke', size, `${prefix}-s${i}`, defs),
      `stroke-width="${n(align === 'center' ? stroke.width : stroke.width * 2)}"`,
      stroke.cap === 'butt' ? '' : `stroke-linecap="${stroke.cap}"`,
      stroke.join === 'miter' ? '' : `stroke-linejoin="${stroke.join}"`,
      stroke.dash.length ? `stroke-dasharray="${stroke.dash.map(n).join(' ')}"` : '',
    ];
    // An aligned stroke is a double-width one, cut to one side of the outline.
    if (align === 'inside') {
      attributes.push(`clip-path="url(#${prefix}-in)"`);
      if (!used.has('in'))
        defs.push(
          `<clipPath id="${prefix}-in"><path d="${d}"${rule.replace('fill-rule', 'clip-rule')}/></clipPath>`,
        );
      used.add('in');
    } else if (align === 'outside') {
      attributes.push(`mask="url(#${prefix}-out)"`);
      if (!used.has('out'))
        defs.push(
          `<mask id="${prefix}-out" maskUnits="userSpaceOnUse" ${rect(region)}><rect ${rect(region)} fill="#fff"/><path d="${d}"${rule} fill="#000"/></mask>`,
        );
      used.add('out');
    }
    body.push(`<path d="${d}" fill="none" ${attributes.filter(Boolean).join(' ')}/>`);
  });
  let markup = body.join('');
  const filtered = options.holds ? around(region, options.holds, paint.shadows) : region;
  const own = paint.fills.length > 0 || paint.strokes.length > 0;
  const byOutline = !options.castByPixels && (!content || own);
  if (markup && byOutline && paint.shadows.some((shadow) => shadow.spread))
    markup = spreadShadows(outline, paint, size, prefix, markup, defs, facts, options.holds);
  else if (paint.shadows.length && markup && options.apart)
    markup = shadowsApart(paint.shadows, prefix, filtered, markup, defs);
  else if (paint.shadows.length && markup) {
    defs.push(shadowFilter(paint.shadows, `${prefix}-fx`, filtered));
    markup = `<g filter="url(#${prefix}-fx)">${markup}</g>`;
  }
  return { defs: defs.join(''), body: markup };
}

/** A shape or path layer drawn at `size`; `undefined` for other layers. */
export function vectorSvg(
  doc: DesignDocument,
  node: DesignNode,
  size: Size,
  options: SvgOptions,
): SvgFragment | undefined {
  const outline = nodeOutline(doc, node, size);
  return outline && outlineSvg(outline, layerPaint(doc, node), size, options);
}
