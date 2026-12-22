/**
 * What each layer type paints, in its own box coordinates. A feature that owns
 * a type (vector editing, image handling) replaces the entry for it by passing
 * `renderers` to the scene drawing functions.
 */

import { isSafeHref } from '../../design/run-links.js';
import type { TextNode, WidgetNode } from '../../design/types.js';
import { escapeText, escapeUrl } from '../../render/escape.js';
import { imageSvg } from '../image/svg.js';
import { type SvgFragment, vectorSvg } from '../vector/svg.js';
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

/** Shapes, paths and pictures are drawn by their engines, one id space per layer. */
function fragment(drawn: SvgFragment | undefined): string {
  if (!drawn) return '';
  return `${drawn.defs ? `<defs>${drawn.defs}</defs>` : ''}${drawn.body}`;
}

const vector: NodeRenderer = (item, { scene }) =>
  fragment(vectorSvg(scene.document, item.node, item.shown, { idPrefix: `v-${item.key}` }));

const image: NodeRenderer = (item, { scene }) =>
  fragment(imageSvg(scene.document, item.node, item.shown, { idPrefix: `v-${item.key}` }));

function placeholder(width: number, height: number, label: string): string {
  const size = Math.max(8, Math.min(14, height / 4, width / 8));
  return `<rect width="${num(width)}" height="${num(height)}" fill="#e5e7eb" stroke="#9ca3af" stroke-dasharray="4 3"/><text x="${num(width / 2)}" y="${num(height / 2)}" text-anchor="middle" dominant-baseline="middle" font-size="${num(size)}" fill="#4b5563">${escapeText(label)}</text>`;
}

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
  shape: vector,
  path: vector,
  image,
  text,
  widget,
};

/** A type this version does not know is shown as a labelled box, never dropped. */
export const UNKNOWN_RENDERER: NodeRenderer = (item) =>
  item.shown.children.length
    ? ''
    : placeholder(item.shown.width, item.shown.height, item.node.type);
