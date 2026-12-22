/**
 * Fills, strokes and shadows as SVG. Every identifier is derived from the layer
 * key, so one layer can be drawn again without renaming anything else.
 */
import type { NumberValue, Paint, Shadow, Stroke } from '../../design/types.js';
import { escapeAttribute } from '../../render/escape.js';
import { tidy } from '../geometry/affine.js';

export const num = (value: number): string => String(tidy(value, 4));
export const attr = (value: string): string => escapeAttribute(value);
const n = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** A reversible, collision-free XML id fragment for a layer key. */
export const safeId = (key: string): string =>
  key.replace(/[^A-Za-z0-9-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`);

/** Collects the `<defs>` of one layer. */
export function createDefs(key: string) {
  const parts: string[] = [];
  let count = 0;
  return {
    add(markup: (id: string) => string): string {
      count += 1;
      const id = `ak-${safeId(key)}-${count}`;
      parts.push(markup(id));
      return id;
    },
    markup: (): string => (parts.length ? `<defs>${parts.join('')}</defs>` : ''),
  };
}
export type Defs = ReturnType<typeof createDefs>;

/** The `fill` or `stroke` value of one paint, plus its opacity attribute. */
export function paintValue(paint: Paint, defs: Defs): { value: string; opacity: number } {
  const opacity = paint.opacity ?? 1;
  if (paint.kind === 'solid')
    return { value: typeof paint.color === 'string' ? paint.color : 'none', opacity };
  const stops = [...paint.stops]
    .sort((a, b) => n(a.at) - n(b.at))
    .map(
      (s) =>
        `<stop offset="${num(n(s.at))}" stop-color="${attr(typeof s.color === 'string' ? s.color : '#000000')}"/>`,
    )
    .join('');
  // `from` and `to` are fractions of the box.
  const id = defs.add((own) => {
    if (paint.kind === 'linear') {
      const from = paint.from ?? { x: 0.5, y: 0 };
      const to = paint.to ?? { x: 0.5, y: 1 };
      return `<linearGradient id="${own}" x1="${num(from.x)}" y1="${num(from.y)}" x2="${num(to.x)}" y2="${num(to.y)}">${stops}</linearGradient>`;
    }
    const from = paint.from ?? { x: 0.5, y: 0.5 };
    const to = paint.to ?? { x: 1, y: 0.5 };
    const r = Math.hypot(to.x - from.x, to.y - from.y);
    return `<radialGradient id="${own}" cx="${num(from.x)}" cy="${num(from.y)}" r="${num(r)}">${stops}</radialGradient>`;
  });
  return { value: `url(#${id})`, opacity };
}

/** Corner radii clockwise from the top left, scaled down when they overlap. */
export function radii(
  radius: NumberValue | [number, number, number, number] | undefined,
  width: number,
  height: number,
): [number, number, number, number] {
  const list = Array.isArray(radius) ? radius : [radius, radius, radius, radius];
  const [a, b, c, d] = list.map((v) => Math.max(0, n(v))) as [number, number, number, number];
  const shrink = (side: number, sum: number) => (sum > side && sum > 0 ? side / sum : 1);
  const k = Math.min(
    shrink(width, a + b),
    shrink(width, d + c),
    shrink(height, a + d),
    shrink(height, b + c),
  );
  return [a * k, b * k, c * k, d * k];
}

export function rectPath(
  x: number,
  y: number,
  width: number,
  height: number,
  [a, b, c, d]: [number, number, number, number],
): string {
  const arc = (r: number, tx: number, ty: number) =>
    r > 0 ? `A${num(r)} ${num(r)} 0 0 1 ${num(tx)} ${num(ty)}` : '';
  const r = x + width;
  const b2 = y + height;
  return `M${num(x + a)} ${num(y)}H${num(r - b)}${arc(b, r, y + b)}V${num(b2 - c)}${arc(c, r - c, b2)}H${num(x + d)}${arc(d, x, b2 - d)}V${num(y + a)}${arc(a, x + a, y)}Z`;
}

/** An outline in box coordinates and what it takes to paint it. */
export interface Outline {
  d: string;
  /** `evenodd` outlines keep their holes. */
  rule?: 'evenodd' | 'nonzero' | undefined;
  /** An open outline is stroked only. */
  open?: boolean;
  width: number;
  height: number;
}

const ruleAttr = (outline: Outline) =>
  outline.rule === 'evenodd' ? ' fill-rule="evenodd" clip-rule="evenodd"' : '';

function fillsOf(outline: Outline, fills: readonly Paint[], defs: Defs): string {
  if (outline.open) return '';
  return fills
    .map((paint) => {
      const { value, opacity } = paintValue(paint, defs);
      const alpha = opacity === 1 ? '' : ` fill-opacity="${num(opacity)}"`;
      return `<path d="${outline.d}" fill="${attr(value)}"${alpha}${ruleAttr(outline)}/>`;
    })
    .join('');
}

function strokeOf(outline: Outline, stroke: Stroke, defs: Defs): string {
  const width = n(stroke.width);
  if (width <= 0) return '';
  const { value, opacity } = paintValue(stroke.paint, defs);
  const align = outline.open ? 'center' : (stroke.align ?? 'center');
  const drawn = align === 'center' ? width : width * 2;
  const dash = stroke.dash?.length ? ` stroke-dasharray="${stroke.dash.map(num).join(' ')}"` : '';
  const alpha = opacity === 1 ? '' : ` stroke-opacity="${num(opacity)}"`;
  const cap = stroke.cap && stroke.cap !== 'butt' ? ` stroke-linecap="${attr(stroke.cap)}"` : '';
  const join =
    stroke.join && stroke.join !== 'miter' ? ` stroke-linejoin="${attr(stroke.join)}"` : '';
  const path = `<path d="${outline.d}" fill="none" stroke="${attr(value)}" stroke-width="${num(drawn)}"${alpha}${dash}${cap}${join}`;
  if (align === 'center') return `${path}/>`;
  if (align === 'inside') {
    const clip = defs.add(
      (id) => `<clipPath id="${id}"><path d="${outline.d}"${ruleAttr(outline)}/></clipPath>`,
    );
    return `${path} clip-path="url(#${clip})"/>`;
  }
  const pad = width + 2;
  const [x, y] = [num(-pad), num(-pad)];
  const [w, h] = [num(outline.width + pad * 2), num(outline.height + pad * 2)];
  const mask = defs.add(
    (id) =>
      `<mask id="${id}" maskUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" height="${h}"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff"/><path d="${outline.d}" fill="#000"${ruleAttr(outline)}/></mask>`,
  );
  return `${path} mask="url(#${mask})"/>`;
}

function shadowOf(outline: Outline, shadow: Shadow, defs: Defs): string {
  const blur = Math.max(0, n(shadow.blur));
  const spread = n(shadow.spread);
  const color = attr(typeof shadow.color === 'string' ? shadow.color : '#000000');
  const pad = blur * 2 + Math.abs(spread) + Math.max(Math.abs(n(shadow.x)), Math.abs(n(shadow.y)));
  const [x, y] = [num(-pad), num(-pad)];
  const [w, h] = [num(outline.width + pad * 2), num(outline.height + pad * 2)];
  const filter = blur
    ? ` filter="url(#${defs.add(
        (id) =>
          `<filter id="${id}" filterUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" height="${h}"><feGaussianBlur stdDeviation="${num(blur / 2)}"/></filter>`,
      )})"`
    : '';
  // Spread grows (or shrinks) the outline about the middle of the box.
  const sign = shadow.inset ? -1 : 1;
  const kx = outline.width > 0 ? (outline.width + 2 * sign * spread) / outline.width : 1;
  const ky = outline.height > 0 ? (outline.height + 2 * sign * spread) / outline.height : 1;
  const cx = outline.width / 2;
  const cy = outline.height / 2;
  const place = `translate(${num(n(shadow.x) + cx)} ${num(n(shadow.y) + cy)}) scale(${num(Math.max(0, kx))} ${num(Math.max(0, ky))}) translate(${num(-cx)} ${num(-cy)})`;
  if (!shadow.inset)
    return `<g${filter}><path d="${outline.d}" transform="${place}" fill="${color}"${ruleAttr(outline)}/></g>`;
  const clip = defs.add((id) => `<clipPath id="${id}"><path d="${outline.d}"/></clipPath>`);
  const around = `M${x} ${y}h${w}v${h}h-${w}Z`;
  const hole = defs.add(
    (id) =>
      `<mask id="${id}" maskUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" height="${h}"><path d="${around}" fill="#fff"/><path d="${outline.d}" transform="${place}" fill="#000"/></mask>`,
  );
  return `<g clip-path="url(#${clip})"><g${filter}><path d="${around}" mask="url(#${hole})" fill="${color}"/></g></g>`;
}

/** Outer shadows, fills bottom first, inner shadows, then strokes. */
export function paintOutline(
  outline: Outline,
  style: {
    fills?: readonly Paint[] | undefined;
    strokes?: readonly Stroke[] | undefined;
    shadows?: readonly Shadow[] | undefined;
  },
  defs: Defs,
): string {
  const shadows = outline.open ? [] : (style.shadows ?? []);
  return [
    ...shadows.filter((s) => !s.inset).map((s) => shadowOf(outline, s, defs)),
    fillsOf(outline, style.fills ?? [], defs),
    ...shadows.filter((s) => s.inset).map((s) => shadowOf(outline, s, defs)),
    ...(style.strokes ?? []).map((s) => strokeOf(outline, s, defs)),
  ].join('');
}
