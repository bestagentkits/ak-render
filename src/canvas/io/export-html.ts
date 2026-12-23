/**
 * A frame as one offline HTML file without scripts. Each layer is a box in tree
 * order, placed by the flexbox form of the resolved layout, and its own paint is
 * what the renderer draws for it.
 */
import { isKnownType } from '../../design/validate.js';
import { escapeAttribute } from '../../render/escape.js';
import { apply, invert } from '../geometry/affine.js';
import type { CssDeclarations } from '../layout/css.js';
import { layerCss } from '../layout/css.js';
import { paintedBox, paintedExtents, type Rect } from '../render/painted.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { contained, itemMatrix, itemSvg, matrixAttr, writable } from '../render/scene-svg.js';
import { TEXT_RENDERING_CSS } from '../text/font-face.js';
import { layerPaint } from '../vector/paint.js';
import { castsFromContent, type PreparedFrame } from './export-frame.js';
import { anonymise } from './export-svg.js';

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

const style = (declarations: CssDeclarations): string =>
  escapeAttribute(
    Object.entries(declarations)
      .map(([name, value]) => `${name}:${value}`)
      .join(';'),
  );

const px = (value: number) => `${Math.round(value * 1e4) / 1e4}px`;

/** Properties of a flex container, which a clipping box gives to a box inside it. */
const CONTAINER = [
  'display',
  'flex-direction',
  'flex-wrap',
  'align-content',
  'align-items',
  'justify-content',
  'gap',
  'padding',
];

/** One layer's drawing in its own box, without the place the SVG form gives it. */
function ownPaint(scene: ResolvedScene, item: SceneItem, names: Map<string, string>): string {
  const drawn = itemSvg(scene, item.key, { links: true });
  const transform = ` transform="${matrixAttr(itemMatrix(item))}"`;
  // The layer's own group comes first; only its tag is changed.
  const placed = drawn.replace(/^<g [^>]*>/, (tag) =>
    tag.replace(transform, '').replace(/ opacity="[^"]*"/, ''),
  );
  return anonymise(placed, names);
}

const hasTag = (markup: string) => /<(path|rect|image|text)\b/.test(markup);

// Chromium skips a group whose own shapes are all off screen, although the
// filter of a group inside it would draw there. A shape that paints nothing and
// covers any window keeps the outer groups in.
const reached = (markup: string) =>
  markup.replace(
    /<g [^>]*filter="/g,
    (tag) => `<rect x="-1e5" y="-1e5" width="2e5" height="2e5" fill="none"/>${tag}`,
  );

/**
 * A layer's drawing in an SVG box that covers all it paints: a browser draws no
 * filter of an element that is off screen, whatever its shadow would reach.
 */
function svgBox(markup: string, area: Rect, hide: boolean): string {
  if (!hasTag(markup)) return '';
  const x = Math.floor(area.x);
  const y = Math.floor(area.y);
  // At least one pixel: a box of no width or height draws nothing.
  const width = Math.max(1, Math.ceil(area.x + area.width) - x);
  const height = Math.max(1, Math.ceil(area.y + area.height) - y);
  return `<svg class="p" style="left:${x}px;top:${y}px" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}"${hide ? ' aria-hidden="true"' : ''}>${reached(markup)}</svg>`;
}

/** Where a layer and all in it paint, in the layer's own box coordinates. */
function paintedWithin(scene: ResolvedScene, item: SceneItem): Rect {
  const own = paintedBox(scene.document, item);
  const back = invert(item.shown.matrix);
  const area = paintedExtents(scene.document, scene, item.key).get(item.key);
  if (!back || !area) return own;
  const corners = [
    { x: area.x, y: area.y },
    { x: area.x + area.width, y: area.y },
    { x: area.x + area.width, y: area.y + area.height },
    { x: area.x, y: area.y + area.height },
  ].map((corner) => apply(back, corner));
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

const DECORATIVE = new Set(['artboard', 'frame', 'component', 'instance', 'shape', 'path']);

export function frameHtml(frame: PreparedFrame): string {
  const { scene, frameId, width, height } = frame;
  const names = new Map<string, string>();
  // One copy of the layers, in which one at a time stands alone: a copy for
  // each would grow with the square of their number.
  const items = new Map(scene.items);
  const standing: ResolvedScene = { ...scene, items };

  /** The layer's paint alone, as if it held nothing. */
  const alone = (item: SceneItem, key: string, change: Record<string, unknown>): string => {
    // A type this version does not know draws only what it holds, and nothing alone.
    if (!isKnownType(item.node.type) && item.shown.children.length) return '';
    const copy: SceneItem = {
      ...item,
      key,
      node: { ...item.node, opacity: 1, ...change } as SceneItem['node'],
      shown: { ...item.shown, children: [] },
    };
    const before = items.get(key);
    items.set(key, copy);
    const drawn = ownPaint(standing, copy, names);
    if (before) items.set(key, before);
    else items.delete(key);
    return drawn;
  };

  const layer = (key: string): string => {
    const item = scene.items.get(key);
    if (!item) return '';
    // A transparent layer draws nothing but still takes its room in a flex box.
    const spacer = item.node.hidden === true;
    if (spacer && (item.shown.node.hidden === true || !item.shown.inFlow)) return '';
    const css = layerCss(scene.layout, key);
    if (!css) return '';
    const box = { ...css.style };
    for (const limit of ['min-width', 'min-height', 'max-width', 'max-height']) delete box[limit];
    delete box['align-self'];
    // The resolved size, so that nothing depends on what a browser measures.
    box.width = px(item.shown.width);
    box.height = px(item.shown.height);
    if (box.position === 'relative') box.flex = '0 0 auto';
    delete box.overflow;
    if (key === frameId) {
      box.position = 'absolute';
      box.left = px((width - item.shown.width) / 2);
      box.top = px((height - item.shown.height) / 2);
    }
    const opacity = item.node.opacity ?? 1;
    if (opacity !== 1) box.opacity = String(opacity);
    // A browser may break a row elsewhere than the design does, by a fraction
    // of a pixel, so the layers of a wrapping box are put where it drew them.
    const node = scene.layout.nodes.get(key);
    const holder = node?.parent ? scene.layout.nodes.get(node.parent) : undefined;
    const pinned = Boolean(node?.inFlow && holder?.layout?.wrap) && key !== frameId;
    if (pinned && node) {
      delete box.flex;
      box.position = 'absolute';
      box.left = px(node.x);
      box.top = px(node.y);
    }
    const wrap = (html: string) =>
      css.wrapper && key !== frameId && !pinned
        ? `<div style="${style(css.wrapper)}">${html}</div>`
        : html;
    const hide = DECORATIVE.has(item.node.type);
    if (spacer) return wrap(`<div style="${style(box)}"></div>`);

    if (castsFromContent(frame, item)) {
      // The renderer draws the whole subtree, with its shadow cast by what is in it.
      for (const name of CONTAINER) delete box[name];
      const all = ownPaint(scene, item, names);
      return wrap(
        `<div style="${style(box)}">${svgBox(all, paintedWithin(scene, item), false)}</div>`,
      );
    }

    const children = item.shown.children.map(layer).join('');
    const area = paintedBox(scene.document, item);
    if (!children)
      return wrap(`<div style="${style(box)}">${svgBox(alone(item, key, {}), area, hide)}</div>`);

    const paint = layerPaint(scene.document, item.node);
    const boxed = ['artboard', 'frame', 'component', 'instance'].includes(item.node.type);
    let under = '';
    let over = '';
    if (boxed) {
      // Strokes lie over what a box holds. Where a shadow leaves the content out,
      // the renderer draws the strokes under it, and so does this.
      const covered =
        paint.strokes.length > 0 && !(paint.shadows.length && !contained(scene, item));
      under = svgBox(alone(item, key, covered ? { strokes: [] } : {}), area, true);
      if (covered)
        over = svgBox(alone(item, `${key}~over`, { fills: [], shadows: [] }), area, true);
    } else under = svgBox(alone(item, key, {}), area, hide);

    if (item.shown.clip) {
      const inner: CssDeclarations = {
        position: 'absolute',
        inset: '0',
        overflow: 'hidden',
        'box-sizing': 'border-box',
      };
      for (const name of CONTAINER) {
        const value = box[name];
        if (value !== undefined) inner[name] = value;
        delete box[name];
      }
      if (boxed && paint.radii.some((r) => r > 0))
        inner['border-radius'] = paint.radii.map(px).join(' ');
      return wrap(
        `<div style="${style(box)}">${under}<div style="${style(inner)}">${children}</div>${over}</div>`,
      );
    }
    return wrap(`<div style="${style(box)}">${under}${children}${over}</div>`);
  };

  const size = `width:${px(width)};height:${px(height)}`;
  const css = [
    frame.fontCss,
    `.ak-text{${TEXT_RENDERING_CSS}}`,
    'html,body{margin:0;padding:0}',
    `.fit{max-width:${px(width)};aspect-ratio:${width}/${height};margin:0 auto;overflow:auto;container-type:inline-size}`,
    `.stage{position:relative;overflow:hidden;${size};transform-origin:0 0}`,
    // Scales with the width of the window where CSS can divide two lengths this way.
    `@supports (scale:tan(atan2(1px,2px))){.fit{overflow:hidden}.stage{scale:tan(atan2(100cqw,${px(width)}))}}`,
    // The empty parts of one layer's box must not cover a link of another.
    '.p{position:absolute;overflow:visible;pointer-events:none}',
    '.p a,.p text{pointer-events:visiblePainted}',
  ].join('\n');
  return writable(`<!doctype html>
<html lang="und">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Design frame</title>
<style>
${css}
</style>
</head>
<body>
<div class="fit"><div class="stage">${layer(frameId)}</div></div>
</body>
</html>
`);
}
