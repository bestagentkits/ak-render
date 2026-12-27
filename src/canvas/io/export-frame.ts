/**
 * One frame of a design, ready to be written in a visual format: resolved by
 * the renderer the Studio draws with, set at its own origin, without the layers
 * that cannot show, and with the fonts and facts every format needs.
 */
import type { DesignDocument, ImageNode } from '../../design/types.js';
import { runtimeDecompressors } from '../bridge/decompress.js';
import { resolveImage } from '../image/asset.js';
import { cropLayout, DEFAULT_FIT } from '../image/crop.js';
import {
  overlap,
  paintedExtents,
  paintedInside,
  paintIsCut,
  type Rect,
  within,
} from '../render/painted.js';
import { type ResolvedScene, resolveScene, type SceneItem } from '../render/resolved.js';
import { contained, itemMatrix } from '../render/scene-svg.js';
import type { FontDecompressors } from '../text/font-container.js';
import { canvasFontFaceCss } from '../text/font-face.js';
import { createFontRegistry, documentFonts } from '../text/fonts.js';
import type { FontMetrics } from '../text/types.js';
import { layerPaint } from '../vector/paint.js';
import { unsupportedFeatures } from '../vector/report.js';
import { type CanvasIoDiagnostic, warning } from './diagnostics.js';
import { CANVAS_EXPORT_LIMITS } from './limits.js';

export type VisualFormat = 'svg' | 'png' | 'jpeg' | 'pdf' | 'html';

export interface FrameName {
  id: string;
  name?: string;
}

export class ExportRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** The frames to choose from, when the refusal is about which one was meant. */
    readonly frames?: readonly FrameName[],
  ) {
    super(message);
    this.name = 'ExportRefusal';
  }
}

/** Text of a design shown in a message: one line, no control characters. */
export const shown = (text: string): string =>
  JSON.stringify(text.length > 60 ? `${text.slice(0, 57)}...` : text);

/** The artboard or frame `wanted` names, by id first and then by name. */
export function findFrame(document: DesignDocument, wanted: string | undefined): string {
  const frames = Object.entries(document.nodes).filter(
    ([, node]) => node.type === 'artboard' || node.type === 'frame',
  );
  const list = (entries: typeof frames) =>
    `${entries
      .slice(0, 8)
      .map(([id, node]) => (node.name ? `${id} (${shown(node.name)})` : id))
      .join(', ')}${entries.length > 8 ? `, and ${entries.length - 8} more` : ''}`;
  const names = (entries: typeof frames): FrameName[] =>
    entries.map(([id, node]) => (node.name ? { id, name: node.name } : { id }));
  if (frames.length === 0)
    throw new ExportRefusal('FRAME_NOT_FOUND', 'the design has no artboard or frame to export', []);
  if (wanted === undefined) {
    if (frames.length === 1) return (frames[0] as (typeof frames)[number])[0];
    throw new ExportRefusal(
      'FRAME_NEEDED',
      `the design has several frames; name one with --frame: ${list(frames)}`,
      names(frames),
    );
  }
  if (frames.some(([id]) => id === wanted)) return wanted;
  const named = frames.filter(([, node]) => node.name === wanted);
  if (named.length === 1) return (named[0] as (typeof frames)[number])[0];
  if (named.length > 1)
    throw new ExportRefusal(
      'FRAME_AMBIGUOUS',
      `several frames have that name; give --frame one of their ids: ${list(named)}`,
      names(named),
    );
  throw new ExportRefusal(
    'FRAME_NOT_FOUND',
    `no artboard or frame has the id or name ${shown(wanted)}; the design has: ${list(frames)}`,
    names(frames),
  );
}

/** A face the frame's text is set in, and what a browser must be able to draw with it. */
export interface UsedFace {
  family: string;
  weight: number;
  italic: boolean;
  text: string;
}

export interface PreparedLayer {
  item: SceneItem;
  /** Why the layer cannot show at all, when it cannot. */
  left?: string;
  /** Present in the output although nothing of it is visible. */
  unseen?: string;
}

export interface PreparedFrame {
  document: DesignDocument;
  /** The scene with layers that cannot show switched off, and the frame at its own origin. */
  scene: ResolvedScene;
  frameId: string;
  /** Size of the frame as drawn, in CSS pixels. */
  width: number;
  height: number;
  /** Every layer under the frame that the layout placed, the frame included. */
  layers: Map<string, PreparedLayer>;
  faces: UsedFace[];
  fontCss: string;
  /** What the vector engine says it does not draw, by layer id. */
  notDrawn: Map<string, string[]>;
  /** The frame's own outline or shadow reaches past its box, where the file ends. */
  paintCut: boolean;
  warnings: CanvasIoDiagnostic[];
}

const apart = (a: Rect, b: Rect): boolean =>
  // Nothing is seen through a window of no size, which clips leave when they miss.
  b.width <= 0 ||
  b.height <= 0 ||
  a.x > b.x + b.width ||
  b.x > a.x + a.width ||
  a.y > b.y + b.height ||
  b.y > a.y + a.height;

/** The frame in its own box: its rotation and flips stay, the place on the canvas does not. */
function atOrigin(item: SceneItem): { item: SceneItem; width: number; height: number } {
  const own = { ...item, shown: { ...item.shown, x: 0, y: 0 } };
  const [a, b, c, d, e, f] = itemMatrix(own);
  const { width, height } = item.shown;
  const corners = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ].map(([x, y]) => [
    a * (x as number) + c * (y as number) + e,
    b * (x as number) + d * (y as number) + f,
  ]);
  const xs = corners.map((p) => p[0] as number);
  const ys = corners.map((p) => p[1] as number);
  const tidy = (value: number) => Math.round(value * 1e4) / 1e4;
  const bounds = {
    x: tidy(Math.min(...xs)),
    y: tidy(Math.min(...ys)),
    width: tidy(Math.max(...xs) - Math.min(...xs)),
    height: tidy(Math.max(...ys) - Math.min(...ys)),
  };
  return {
    item: { ...own, shown: { ...own.shown, bounds, matrix: item.shown.matrix } },
    width: bounds.width,
    height: bounds.height,
  };
}

const cssString = (text: string): string =>
  `"${text.replace(/[\\"<>&\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;

/** `@font-face` rules of the given faces and no others. */
export function fontRules(document: DesignDocument, used: ReadonlySet<FontMetrics>): string {
  const bundled = [...used].filter((face) => face.source === 'bundled').map((face) => face.family);
  const rules = [canvasFontFaceCss(bundled)];
  const wanted = new Set(
    [...used].filter((face) => face.source === 'asset').map((face) => face.id),
  );
  for (const [, asset] of Object.entries(document.assets ?? {})) {
    const { family, weight, fontStyle, sha256, data, mime } = asset;
    if (!family || weight === undefined || !fontStyle || data === undefined) continue;
    const [min, max] = typeof weight === 'number' ? [weight, weight] : weight;
    const id = `asset:${sha256}:${fontStyle}:${min}-${max}:${family}`;
    if (!wanted.delete(id)) continue;
    // Rewritten where Node is there; a browser keeps the validated base64 as it is.
    const bytes =
      typeof Buffer === 'undefined' ? data : Buffer.from(data, 'base64').toString('base64');
    rules.push(
      `@font-face{font-family:${cssString(family)};font-style:${fontStyle};font-weight:${min === max ? min : `${min} ${max}`};font-display:block;src:url(data:${mime};base64,${bytes})}`,
    );
  }
  return rules.filter(Boolean).join('\n');
}

const unusable = (family: string, message: string) =>
  new ExportRefusal(
    'FONT_NOT_LOADED',
    `a font file of ${shown(family)} could not be used (${message}); replace or remove it and export again`,
  );

const RIGHTS = {
  svg: 'editable',
  html: 'editable',
  png: 'print',
  jpeg: 'print',
  pdf: 'print',
} as const;

/** Resolve the frame, and refuse what would be drawn in another font than the one asked for. */
export function prepareFrame(
  document: DesignDocument,
  frameId: string,
  format: VisualFormat,
  /** The Node export passes its own; the default needs no import, for browsers. */
  decompress: FontDecompressors = runtimeDecompressors,
): PreparedFrame {
  const fonts = documentFonts(document, decompress);
  const registry = createFontRegistry(fonts.faces);
  const resolved = resolveScene(document, registry);
  const root = resolved.items.get(frameId);
  if (!root) throw new ExportRefusal('FRAME_NOT_FOUND', 'the layout did not place that frame');
  // Check before making the frame a root. That step detaches it from every
  // ancestor, including those which keep its contents out of publication.
  let current: SceneItem | undefined = root;
  while (current) {
    if (current.node.hidden === true || current.node.opacity === 0)
      throw new ExportRefusal(
        'FRAME_HIDDEN',
        'that frame or an ancestor is hidden or fully transparent. Show it in Studio or export another frame.',
      );
    current = current.shown.parent === null ? undefined : resolved.items.get(current.shown.parent);
  }
  const framed = atOrigin(root);
  const items = new Map(resolved.items);
  items.set(frameId, framed.item);
  const scene = { ...resolved, items };

  const layers = new Map<string, PreparedLayer>();
  const painted = paintedExtents(resolved, frameId);
  const stack: Array<[string, string | undefined, Rect]> = [
    [frameId, undefined, root.shown.bounds],
  ];
  while (stack.length > 0) {
    const [key, under, window] = stack.pop() as [string, string | undefined, Rect];
    const item = items.get(key);
    if (!item) continue;
    let left = under;
    if (!left && item.node.hidden === true) left = 'hidden';
    else if (!left && item.node.opacity === 0) left = 'fully transparent';
    const layer: PreparedLayer = { item };
    if (left) {
      layer.left = left;
      items.set(key, { ...item, node: { ...item.node, hidden: true } });
    } else if (key !== frameId && apart(painted.get(key) ?? item.shown.bounds, window))
      layer.unseen = 'it lies outside what the frame shows, but its content is in the file';
    layers.set(key, layer);
    // The window already starts at the root's canvas bounds. Its drawing
    // alone moved to the origin. Descendant bounds are still in canvas space.
    const inner = key !== frameId && item.shown.clip ? overlap(window, item.shown.bounds) : window;
    for (let i = item.shown.children.length - 1; i >= 0; i -= 1) {
      const why =
        left &&
        (left.startsWith('inside')
          ? left
          : `inside a ${left === 'hidden' ? 'hidden' : 'fully transparent'} layer`);
      stack.push([item.shown.children[i] as string, why, inner]);
    }
  }

  const warnings: CanvasIoDiagnostic[] = [];
  const used = new Set<FontMetrics>();
  const faces = new Map<string, UsedFace>();
  const families = new Set<string>();
  for (const [key, { item, left }] of layers) {
    if (left || !item.text) continue;
    const estimate = joinedWidth(item);
    if (estimate) warnings.push(warning('JOINED_WIDTH_ESTIMATED', `nodes.${key}`, estimate));
    const missing = item.text.substitutions.find((s) => s.reason === 'missing-family');
    if (missing) {
      const broken = fonts.problems.find(
        ({ asset }) => document.assets?.[asset]?.family === missing.requested,
      );
      if (broken) throw unusable(missing.requested, broken.message);
      throw new ExportRefusal(
        'FONT_MISSING',
        `layer ${key} asks for the font ${shown(missing.requested)}, which is not in the design, so it would be drawn in another; add the font file to the design or set the text in a font it has`,
      );
    }
    for (const line of item.text.lines)
      for (const fragment of line.fragments) {
        if (!fragment.shaped || fragment.tab || fragment.gap) continue;
        const { faceId, family, fontWeight, italic } = fragment.style;
        const face = registry.face(faceId);
        if (!face) continue;
        used.add(face);
        families.add(family);
        const at = `${faceId} ${fontWeight} ${italic ? 1 : 0}`;
        const entry = faces.get(at) ?? { family, weight: fontWeight, italic: !!italic, text: '' };
        // A browser is only asked for characters the face has, each once.
        if (!fragment.missing) entry.text = [...new Set(entry.text + fragment.shaped)].join('');
        faces.set(at, entry);
      }
  }
  for (const { asset, message } of fonts.problems) {
    const family = document.assets?.[asset]?.family;
    if (family !== undefined && families.has(family)) throw unusable(family, message);
  }
  const right = RIGHTS[format];
  for (const face of used)
    if (!face.rights[right])
      throw new ExportRefusal(
        'FONT_NOT_EMBEDDABLE',
        right === 'editable'
          ? `the font ${shown(face.family)} does not allow embedding it in an editable file; ${face.rights.print ? 'export png or pdf instead, or ' : ''}set the text in another font`
          : `the font ${shown(face.family)} does not allow embedding; set the text in another font`,
      );
  for (const { asset, message } of fonts.diagnostics)
    warnings.push(warning('FONT_FILE', `assets.${asset}`, message));

  const fontCss = fontRules(document, used);
  if (format === 'svg' || format === 'html') {
    let embedded = fontCss.length;
    for (const { item, left } of layers.values()) {
      if (left || item.node.type !== 'image') continue;
      const picture = resolveImage(document, item.node);
      if (picture.ok) embedded += picture.href.length;
    }
    if (embedded > CANVAS_EXPORT_LIMITS.embeddedText)
      throw new ExportRefusal(
        'EXPORT_TOO_LARGE',
        `the pictures and fonts of this frame would put more than ${CANVAS_EXPORT_LIMITS.embeddedText} characters into one file; use smaller pictures or export png`,
      );
  }

  const notDrawn = new Map<string, string[]>();
  for (const { nodeId, what } of unsupportedFeatures(document)) {
    const list = notDrawn.get(nodeId);
    if (list) list.push(what);
    else notDrawn.set(nodeId, [what]);
  }

  return {
    document,
    scene,
    frameId,
    width: framed.width,
    height: framed.height,
    layers,
    faces: [...faces.values()].filter((face) => face.text !== ''),
    fontCss,
    notDrawn,
    paintCut: paintIsCut(document, root),
    warnings,
  };
}

// Report the layout engine's finding once per layer, even across multiple runs.
export function joinedWidth(item: SceneItem): string | undefined {
  const estimate = item.text?.diagnostics.find((d) => d.code === 'joined-width-estimated');
  return estimate && `${estimate.code}: ${estimate.message}`;
}

/** Whether the frame's part of an image layer leaves some of the picture out. */
export function pictureCut(document: DesignDocument, item: SceneItem): boolean {
  if (item.node.type !== 'image') return false;
  const picture = resolveImage(document, item.node);
  if (!picture.ok) return false;
  const node = item.node as ImageNode;
  const { source } = cropLayout(picture, item.shown, node.crop, node.fit ?? DEFAULT_FIT);
  return source.width < picture.width - 0.5 || source.height < picture.height - 0.5;
}

/** A box that casts its shadow from what is inside it, which only one drawing can do. */
export function castsFromContent(frame: PreparedFrame, item: SceneItem): boolean {
  const { scene, document } = frame;
  if (!item.shown.children.some((key) => !scene.items.get(key)?.node.hidden)) return false;
  const paint = layerPaint(document, item.node);
  if (!paint.shadows.length || !contained(scene, item)) return false;
  // An inner shadow lies over what the box holds.
  if (paint.shadows.some((shadow) => shadow.inset)) return true;
  const solid = paint.fills.some((fill) => fill.kind === 'solid' && fill.alpha === 1);
  if (!solid || paint.strokes.length > 0) return true;
  // An opaque box hides what it holds from its shadow, unless paint leaves it.
  const holds = item.shown.clip ? undefined : paintedInside(scene, item);
  const { width, height } = item.shown;
  return holds !== undefined && !within(holds, { x: 0, y: 0, width, height });
}
