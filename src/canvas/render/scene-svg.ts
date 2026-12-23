/**
 * The one function that turns a resolved scene into SVG, used by the Studio and
 * by exports, so what is edited is what is exported.
 */
import { localMatrix, type Matrix } from '../../design/geometry.js';
import { apply, invert } from '../geometry/affine.js';
import { TEXT_RENDERING_CSS } from '../text/font-face.js';
import { layerPaint } from '../vector/paint.js';
import { boxPath, NODE_RENDERERS, type NodeRenderers, UNKNOWN_RENDERER } from './nodes.js';
import { attr, createDefs, num } from './paint.js';
import type { ResolvedScene, SceneItem } from './resolved.js';

export interface SvgOptions {
  /** Replace what layer types paint. */
  renderers?: Partial<NodeRenderers>;
  /** Draw linked text as anchors. Off in the editor. */
  links?: boolean;
  /**
   * Draw shadows apart from what casts them, so that it stays text and vectors
   * in a PDF. A box that does so draws what it holds twice, so one that holds
   * boxes like it more than `APART_DEPTH` deep, itself counted, is drawn with
   * all inside it under one filter, and the work grows with the depth.
   */
  apart?: boolean;
}

export const APART_DEPTH = 3;

const BOXES = new Set(['artboard', 'frame', 'component', 'instance']);

/** A box that casts its shadow from what it holds as well as from its own paint. */
export function castsContent(scene: ResolvedScene, item: SceneItem): boolean {
  if (!BOXES.has(item.node.type) || !item.shown.children.length) return false;
  return layerPaint(scene.document, item.node).shadows.length > 0 && contained(scene, item);
}

const depths = new WeakMap<SceneItem, number>();

/** How many boxes, one inside another from this layer down, cast from what they hold. */
export function castDepth(scene: ResolvedScene, item: SceneItem): number {
  const known = depths.get(item);
  if (known !== undefined) return known;
  let below = 0;
  for (const key of item.shown.children) {
    const child = scene.items.get(key);
    if (child && !child.node.hidden) below = Math.max(below, castDepth(scene, child));
  }
  const depth = below + (castsContent(scene, item) ? 1 : 0);
  depths.set(item, depth);
  return depth;
}

/** A layer's box space into its parent's, from the resolved box. */
export function itemMatrix(item: SceneItem): Matrix {
  const { x, y, width, height } = item.shown;
  return localMatrix({ ...item.shown.node, x, y, width, height });
}

export const matrixAttr = (m: Matrix): string => `matrix(${m.map(num).join(' ')})`;

/** Slack for boxes that meet exactly. */
const EDGE = 0.01;

/** Whether every layer under `item` that can paint outside it stays within its box. */
export function contained(scene: ResolvedScene, item: SceneItem): boolean {
  if (item.shown.clip) return true;
  const inverse = invert(item.shown.matrix);
  if (!inverse) return false;
  const inside = (key: string): boolean => {
    const child = scene.items.get(key);
    if (!child || child.node.hidden) return true;
    const { width, height, matrix } = child.shown;
    const corners = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height },
    ];
    for (const corner of corners) {
      const at = apply(inverse, apply(matrix, corner));
      if (at.x < -EDGE || at.y < -EDGE) return false;
      if (at.x > item.shown.width + EDGE || at.y > item.shown.height + EDGE) return false;
    }
    return child.shown.clip || child.shown.children.every(inside);
  };
  return item.shown.children.every(inside);
}

/** One layer and everything in it, in its parent's space. Hidden layers draw nothing. */
export function itemSvg(
  scene: ResolvedScene,
  key: string,
  options: SvgOptions = {},
  /** How many boxes around the layer cast their shadow from what they hold. */
  cast = 0,
): string {
  const item = scene.items.get(key);
  if (!item || item.node.hidden) return '';
  const renderers = { ...NODE_RENDERERS, ...options.renderers } as NodeRenderers;
  const defs = createDefs(key);
  const render = Object.hasOwn(renderers, item.node.type)
    ? (renderers[item.node.type] ?? UNKNOWN_RENDERER)
    : UNKNOWN_RENDERER;
  const casts = options.apart === true && castsContent(scene, item);
  const apart =
    options.apart === true &&
    cast < APART_DEPTH &&
    !(casts && castDepth(scene, item) > APART_DEPTH);
  // Under a box that is one picture, nothing is drawn apart.
  const inner = casts ? (apart ? cast + 1 : APART_DEPTH) : cast;
  let children = item.shown.children.map((child) => itemSvg(scene, child, options, inner)).join('');
  if (children && item.shown.clip) {
    const clip = defs.add(
      (id) => `<clipPath id="${id}"><path d="${boxPath(item, { scene })}"/></clipPath>`,
    );
    children = `<g clip-path="url(#${clip})">${children}</g>`;
  }
  let taken = false;
  const own = render(item, {
    scene,
    defs,
    links: options.links === true,
    contained: contained(scene, item),
    apart,
    takeContent() {
      taken = true;
      return children;
    },
  });
  const opacity = item.node.opacity ?? 1;
  const alpha = opacity === 1 ? '' : ` opacity="${num(opacity)}"`;
  return `<g data-key="${attr(key)}" transform="${matrixAttr(itemMatrix(item))}"${alpha}>${defs.markup()}${own}${taken ? '' : children}</g>`;
}

// Code points that XML cannot hold, which HTML does not allow either.
const UNWRITABLE = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

/** `markup` with every such code point replaced, so that a reader can open it. */
export const writable = (markup: string): string => markup.replace(UNWRITABLE, '\uFFFD');

export interface DocumentSvgOptions extends SvgOptions {
  /** One top-level layer, cut to its own box; all of them when omitted. */
  frame?: string;
  /** `@font-face` rules for the families of the scene, when the file must stand alone. */
  fontCss?: string;
}

/** A standalone SVG of one frame, or of the whole canvas. */
export function sceneToSvg(scene: ResolvedScene, options: DocumentSvgOptions = {}): string {
  const frame = options.frame === undefined ? undefined : scene.items.get(options.frame);
  let view = { x: 0, y: 0, width: 0, height: 0 };
  let body: string;
  if (options.frame !== undefined) {
    if (!frame) throw new RangeError(`no layer "${options.frame}" in the scene`);
    view = frame.shown.bounds;
    body = itemSvg(scene, options.frame, options);
  } else {
    const shown = scene.roots
      .map((key) => scene.items.get(key) as SceneItem)
      .filter((item) => !item.node.hidden);
    if (shown.length) {
      const left = Math.min(...shown.map((i) => i.shown.bounds.x));
      const top = Math.min(...shown.map((i) => i.shown.bounds.y));
      const right = Math.max(...shown.map((i) => i.shown.bounds.x + i.shown.bounds.width));
      const bottom = Math.max(...shown.map((i) => i.shown.bounds.y + i.shown.bounds.height));
      view = { x: left, y: top, width: right - left, height: bottom - top };
    }
    body = scene.roots.map((key) => itemSvg(scene, key, options)).join('');
  }
  const style = `<style>${options.fontCss ?? ''}.ak-text{${TEXT_RENDERING_CSS}}</style>`;
  return writable(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(view.width)}" height="${num(view.height)}" viewBox="${num(view.x)} ${num(view.y)} ${num(view.width)} ${num(view.height)}">${style}${body}</svg>`,
  );
}
