/**
 * What each layer type paints, in its own box coordinates. A feature that owns
 * a type (vector editing, image handling) replaces the entry for it by passing
 * `renderers` to the scene drawing functions.
 */

import { isSafeHref } from '../../design/run-links.js';
import type { WidgetNode } from '../../design/types.js';
import { escapeText, escapeUrl } from '../../render/escape.js';
import { imageSvg } from '../image/svg.js';
import { JOINING } from '../text/characters.js';
import { layerPaint } from '../vector/paint.js';
import { formatPathData } from '../vector/path-data.js';
import { shapeOutline } from '../vector/primitives.js';
import { outlineSvg, type SvgFragment, vectorSvg } from '../vector/svg.js';
import { attr, type Defs, num } from './paint.js';
import { paintedInside } from './painted.js';
import type { ResolvedScene, SceneItem } from './resolved.js';

export interface RenderContext {
  scene: ResolvedScene;
  defs: Defs;
  /** Text fragments with a link become anchors. */
  links: boolean;
  /**
   * The drawn children of the layer. A renderer that takes them places them
   * between its fills and strokes; otherwise they follow what it drew.
   */
  takeContent(): string;
  /** Whether everything inside the layer stays within its box. */
  contained: boolean;
  /** Draw shadows apart from what casts them. */
  apart: boolean;
}

export type NodeRenderer = (item: SceneItem, context: RenderContext) => string;
export type NodeRenderers = Record<string, NodeRenderer>;

const boxPaint = (item: SceneItem, context: RenderContext) => {
  const paint = layerPaint(context.scene.document, item.node);
  return { paint, outline: shapeOutline({ shape: 'rectangle', radii: paint.radii }, item.shown) };
};

/** The rounded box of a layer as path data. */
export const boxPath = (item: SceneItem, context: Pick<RenderContext, 'scene'>): string =>
  formatPathData(boxPaint(item, context as RenderContext).outline.subpaths);

/**
 * A frame's paint by the engine. Its layers go inside when they stay within the
 * box, or when there is no shadow whose filter would cut what leaves it.
 */
const box: NodeRenderer = (item, context) => {
  const { paint, outline } = boxPaint(item, context);
  const content = paint.shadows.length && !context.contained ? '' : context.takeContent();
  const holds =
    content && paint.shadows.length && !item.shown.clip
      ? paintedInside(context.scene, item)
      : undefined;
  const options = { idPrefix: `v-${item.key}`, apart: context.apart, holds };
  return fragment(outlineSvg(outline, paint, item.shown, options, content));
};

/** Shapes, paths and pictures are drawn by their engines, one id space per layer. */
function fragment(drawn: SvgFragment | undefined): string {
  if (!drawn) return '';
  return `${drawn.defs ? `<defs>${drawn.defs}</defs>` : ''}${drawn.body}`;
}

const vector: NodeRenderer = (item, { scene, apart }) =>
  fragment(vectorSvg(scene.document, item.node, item.shown, { idPrefix: `v-${item.key}`, apart }));

const image: NodeRenderer = (item, { scene, apart }) =>
  fragment(imageSvg(scene.document, item.node, item.shown, { idPrefix: `v-${item.key}`, apart }));

/** The label on an unexpanded widget, in the drawing's own pixels. */
export const placeholderSize = (width: number, height: number) =>
  Math.max(8, Math.min(14, height / 4, width / 8));

function placeholder(width: number, height: number, label: string): string {
  const size = placeholderSize(width, height);
  return `<rect width="${num(width)}" height="${num(height)}" fill="#e5e7eb" stroke="#9ca3af" stroke-dasharray="4 3"/><text x="${num(width / 2)}" y="${num(height / 2)}" text-anchor="middle" dominant-baseline="middle" font-size="${num(size)}" fill="#4b5563">${escapeText(label)}</text>`;
}

const DECORATION = { underline: 'underline', strikethrough: 'line-through', none: '' } as const;

const text: NodeRenderer = (item, context) => {
  const { paint, outline } = boxPaint(item, context);
  const options = { idPrefix: `v-${item.key}`, apart: context.apart };
  const back = (content = '') => fragment(outlineSvg(outline, paint, item.shown, options, content));
  const set = item.text;
  if (!set) return back();
  const out: string[] = [];
  for (const line of set.lines) {
    const y = num(line.baseline);
    for (const fragment of line.fragments) {
      if (!fragment.shaped || fragment.tab || fragment.gap) continue;
      const style = fragment.style;
      const decoration = DECORATION[style.decoration];
      // Anchored at its `end`, a right-to-left string starts at its left edge. A
      // fallback font shapes letters no face has, and joined letters are narrower than
      // the single ones measured, so both are fitted to the width set.
      const fitted = fragment.missing || JOINING.test(fragment.shaped);
      const direction = fragment.rtl
        ? ` direction="rtl" text-anchor="end"${fitted ? ` textLength="${num(fragment.width)}" lengthAdjust="spacingAndGlyphs"` : ''}`
        : '';
      const element = `<text class="ak-text" x="${num(fragment.x)}" y="${y}"${direction} font-family="${attr(`'${style.family}'`)}" font-size="${num(style.fontSize)}" font-weight="${num(style.fontWeight)}"${style.italic ? ' font-style="italic"' : ''}${style.letterSpacing ? ` letter-spacing="${num(style.letterSpacing)}"` : ''} fill="${attr(style.color ?? '#000000')}"${decoration ? ` text-decoration="${decoration}"` : ''}>${escapeText(fragment.shaped)}</text>`;
      out.push(
        context.links && fragment.href && isSafeHref(fragment.href)
          ? `<a href="${attr(escapeUrl(fragment.href))}">${element}</a>`
          : element,
      );
    }
  }
  const glyphs = out.join('');
  // With no paint of its own, a text layer's shadow is cast by its glyphs, as
  // long as they stay in the box that the shadow filter covers.
  const bare = !paint.fills.length && !paint.strokes.length && paint.shadows.length > 0;
  const fits =
    !set.overflow.x && !set.overflow.y && set.ink.top >= 0 && set.ink.bottom <= item.shown.height;
  return bare && fits ? back(glyphs) : `${back()}${glyphs}`;
};

const widget: NodeRenderer = (item) => {
  const node = item.node as WidgetNode;
  // A page that maps this layer to one of its blocks draws the block's name.
  const { shownAs } = node as WidgetNode & { shownAs?: string };
  return placeholder(
    item.shown.width,
    item.shown.height,
    shownAs ?? `${node.ref.kind}: ${node.ref.block}`,
  );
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
