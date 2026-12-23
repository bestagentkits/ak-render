/**
 * A frame as one offline HTML file without scripts. Each layer is a box in tree
 * order, placed by the flexbox form of the resolved layout, and its own paint is
 * what the renderer draws for it.
 */
import { escapeAttribute } from '../../render/escape.js';
import type { CssDeclarations } from '../layout/css.js';
import { layerCss } from '../layout/css.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { contained, itemMatrix, itemSvg, matrixAttr } from '../render/scene-svg.js';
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

function svgBox(markup: string, hide: boolean): string {
  if (!hasTag(markup)) return '';
  // One pixel with visible overflow: a box of no width or height draws nothing.
  return `<svg class="p" width="1" height="1"${hide ? ' aria-hidden="true"' : ''}>${markup}</svg>`;
}

const DECORATIVE = new Set(['artboard', 'frame', 'component', 'instance', 'shape', 'path']);

export function frameHtml(frame: PreparedFrame): string {
  const { scene, frameId, width, height } = frame;
  const names = new Map<string, string>();
  const drawnScene = (items: ResolvedScene['items']): ResolvedScene => ({ ...scene, items });

  /** The layer's paint alone, as if it held nothing. */
  const alone = (item: SceneItem, key: string, change: Record<string, unknown>): string => {
    const copy: SceneItem = {
      ...item,
      key,
      node: { ...item.node, opacity: 1, ...change } as SceneItem['node'],
      shown: { ...item.shown, children: [] },
    };
    const items = new Map(scene.items);
    items.set(key, copy);
    return ownPaint(drawnScene(items), copy, names);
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
    const wrap = (html: string) =>
      css.wrapper && key !== frameId ? `<div style="${style(css.wrapper)}">${html}</div>` : html;
    const hide = DECORATIVE.has(item.node.type);
    if (spacer) return wrap(`<div style="${style(box)}"></div>`);

    if (castsFromContent(frame, item)) {
      // The renderer draws the whole subtree, with its shadow cast by what is in it.
      for (const name of CONTAINER) delete box[name];
      const all = ownPaint(scene, item, names);
      return wrap(`<div style="${style(box)}">${svgBox(all, false)}</div>`);
    }

    const children = item.shown.children.map(layer).join('');
    if (!children)
      return wrap(`<div style="${style(box)}">${svgBox(alone(item, key, {}), hide)}</div>`);

    const paint = layerPaint(scene.document, item.node);
    const boxed = ['artboard', 'frame', 'component', 'instance'].includes(item.node.type);
    let under = '';
    let over = '';
    if (boxed) {
      // Strokes lie over what a box holds. Where a shadow leaves the content out,
      // the renderer draws the strokes under it, and so does this.
      const covered =
        paint.strokes.length > 0 && !(paint.shadows.length && !contained(scene, item));
      under = svgBox(alone(item, key, covered ? { strokes: [] } : {}), true);
      if (covered) over = svgBox(alone(item, `${key}~over`, { fills: [], shadows: [] }), true);
    } else under = svgBox(alone(item, key, {}), hide);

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
    '.p{position:absolute;left:0;top:0;overflow:visible}',
  ].join('\n');
  return `<!doctype html>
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
`;
}
