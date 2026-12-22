/**
 * What each layer type paints, in its own box coordinates. A feature that owns
 * a type (vector editing, image handling) replaces the entry for it by passing
 * `renderers` to the scene drawing functions.
 */

import { isSafeHref } from '../../design/run-links.js';
import type {
  ImageNode,
  PathNode,
  ShapeNode,
  Subpath,
  TextNode,
  WidgetNode,
} from '../../design/types.js';
import { escapeText, escapeUrl } from '../../render/escape.js';
import { attr, type Defs, num, type Outline, paintOutline, radii, rectPath } from './paint.js';
import type { ResolvedScene, SceneItem } from './resolved.js';

export interface RenderContext {
  scene: ResolvedScene;
  defs: Defs;
  /** Text fragments with a link become anchors. */
  links: boolean;
}

export type NodeRenderer = (item: SceneItem, context: RenderContext) => string;
export type NodeRenderers = Record<string, NodeRenderer>;

export function boxOutline(item: SceneItem): Outline {
  const { width, height } = item.shown;
  const round = radii(item.node.radius, width, height);
  return { d: rectPath(0, 0, width, height, round), width, height };
}

const box: NodeRenderer = (item, { defs }) => paintOutline(boxOutline(item), item.node, defs);

function polygonPath(points: Array<[number, number]>): string {
  return `${points.map(([x, y], i) => `${i ? 'L' : 'M'}${num(x)} ${num(y)}`).join('')}Z`;
}

/** The outline of a shape inside a `width` by `height` box. */
export function shapeOutline(node: ShapeNode, width: number, height: number): Outline {
  const size = { width, height };
  const rx = width / 2;
  const ry = height / 2;
  if (node.shape === 'ellipse') {
    const half = (x: number) => `A${num(rx)} ${num(ry)} 0 0 1 ${num(x)} ${num(ry)}`;
    return { ...size, d: `M0 ${num(ry)}${half(width)}${half(0)}Z` };
  }
  if (node.shape === 'line') return { ...size, d: `M0 0L${num(width)} ${num(height)}`, open: true };
  if (node.shape === 'polygon' || node.shape === 'star') {
    const sides = Math.max(
      3,
      Math.min(100, Math.round(node.sides ?? (node.shape === 'star' ? 5 : 3))),
    );
    const count = node.shape === 'star' ? sides * 2 : sides;
    const points: Array<[number, number]> = [];
    for (let i = 0; i < count; i += 1) {
      // The first corner points up; a star's inner corners are at half the radius.
      const angle = (Math.PI * 2 * i) / count - Math.PI / 2;
      const k = node.shape === 'star' && i % 2 ? 0.5 : 1;
      points.push([rx + Math.cos(angle) * rx * k, ry + Math.sin(angle) * ry * k]);
    }
    return { ...size, d: polygonPath(points) };
  }
  return { ...size, d: rectPath(0, 0, width, height, radii(node.radius, width, height)) };
}

const shape: NodeRenderer = (item, { defs }) =>
  paintOutline(
    shapeOutline(item.node as ShapeNode, item.shown.width, item.shown.height),
    item.node,
    defs,
  );

export function subpathData(subpaths: readonly Subpath[]): string {
  return subpaths
    .map(({ points, closed }) => {
      const first = points[0];
      if (!first) return '';
      let d = `M${num(first.x)} ${num(first.y)}`;
      const count = closed ? points.length : points.length - 1;
      for (let i = 0; i < count; i += 1) {
        const from = points[i] as (typeof points)[number];
        const to = points[(i + 1) % points.length] as (typeof points)[number];
        if (from.out || to.in) {
          const c1 = from.out ?? from;
          const c2 = to.in ?? to;
          d += `C${num(c1.x)} ${num(c1.y)} ${num(c2.x)} ${num(c2.y)} ${num(to.x)} ${num(to.y)}`;
        } else d += `L${num(to.x)} ${num(to.y)}`;
      }
      return closed ? `${d}Z` : d;
    })
    .join('');
}

const path: NodeRenderer = (item, { defs }) => {
  const node = item.node as PathNode;
  const { width, height } = item.shown;
  const open = node.subpaths.every((s) => !s.closed);
  return paintOutline(
    {
      d: subpathData(node.subpaths),
      rule: node.fillRule,
      open: open && !node.fills,
      width,
      height,
    },
    node,
    defs,
  );
};

function placeholder(width: number, height: number, label: string): string {
  const size = Math.max(8, Math.min(14, height / 4, width / 8));
  return `<rect width="${num(width)}" height="${num(height)}" fill="#e5e7eb" stroke="#9ca3af" stroke-dasharray="4 3"/><text x="${num(width / 2)}" y="${num(height / 2)}" text-anchor="middle" dominant-baseline="middle" font-size="${num(size)}" fill="#4b5563">${escapeText(label)}</text>`;
}

const RASTER = /^image\/(png|jpeg|webp|gif)$/;
const FIT = { fill: 'none', contain: 'xMidYMid meet', cover: 'xMidYMid slice' } as const;

const image: NodeRenderer = (item, { scene, defs }) => {
  const node = item.node as ImageNode;
  const { width, height } = item.shown;
  const assets = scene.document.assets;
  const asset = assets && Object.hasOwn(assets, node.asset) ? assets[node.asset] : undefined;
  const behind = paintOutline(boxOutline(item), { fills: node.fills, shadows: node.shadows }, defs);
  const front = paintOutline(boxOutline(item), { strokes: node.strokes }, defs);
  if (!asset?.data || !RASTER.test(asset.mime) || !/^[A-Za-z0-9+/=]*$/.test(asset.data))
    return `${behind}${placeholder(width, height, node.alt ?? 'image')}${front}`;
  const href = `data:${asset.mime};base64,${asset.data}`;
  const clip = defs.add(
    (id) => `<clipPath id="${id}"><path d="${boxOutline(item).d}"/></clipPath>`,
  );
  const { crop } = node;
  // A crop is fractions of the source, so the source is laid out as a unit square.
  const picture = crop
    ? `<svg width="${num(width)}" height="${num(height)}" viewBox="${num(crop.x)} ${num(crop.y)} ${num(crop.width)} ${num(crop.height)}" preserveAspectRatio="none"><image width="1" height="1" preserveAspectRatio="none" href="${href}"/></svg>`
    : `<image width="${num(width)}" height="${num(height)}" preserveAspectRatio="${FIT[node.fit ?? 'cover']}" href="${href}"/>`;
  const label = node.alt ? `<title>${escapeText(node.alt)}</title>` : '';
  return `${behind}<g clip-path="url(#${clip})">${label}${picture}</g>${front}`;
};

const DECORATION = { underline: 'underline', strikethrough: 'line-through', none: '' } as const;

const text: NodeRenderer = (item, context) => {
  const node = item.node as TextNode;
  const back = paintOutline(boxOutline(item), node, context.defs);
  const set = item.text;
  if (!set) return back;
  const out: string[] = [];
  for (const line of set.lines) {
    const y = num(line.baseline);
    for (const fragment of line.fragments) {
      if (!fragment.shaped || fragment.tab || fragment.gap) continue;
      const style = fragment.style;
      const decoration = DECORATION[style.decoration];
      const element = `<text class="ak-text" x="${num(fragment.x)}" y="${y}" font-family="${attr(`'${style.family}'`)}" font-size="${num(style.fontSize)}" font-weight="${num(style.fontWeight)}"${style.italic ? ' font-style="italic"' : ''}${style.letterSpacing ? ` letter-spacing="${num(style.letterSpacing)}"` : ''} fill="${attr(style.color ?? '#000000')}"${decoration ? ` text-decoration="${decoration}"` : ''}>${escapeText(fragment.shaped)}</text>`;
      out.push(
        context.links && fragment.href && isSafeHref(fragment.href)
          ? `<a href="${attr(escapeUrl(fragment.href))}">${element}</a>`
          : element,
      );
    }
  }
  return `${back}${out.join('')}`;
};

const widget: NodeRenderer = (item) => {
  const node = item.node as WidgetNode;
  return placeholder(item.shown.width, item.shown.height, `${node.ref.kind}: ${node.ref.block}`);
};

export const NODE_RENDERERS: NodeRenderers = {
  artboard: box,
  frame: box,
  component: box,
  instance: box,
  group: () => '',
  shape,
  path,
  image,
  text,
  widget,
};

/** A type this version does not know is shown as a labelled box, never dropped. */
export const UNKNOWN_RENDERER: NodeRenderer = (item) =>
  item.shown.children.length
    ? ''
    : placeholder(item.shown.width, item.shown.height, item.node.type);
