/** What an export did to each layer, for the report that goes with it. */

import type { TextNode } from '../../design/types.js';
import { isKnownType } from '../../design/validate.js';
import { decodeBase64 } from '../../spec/embedded-assets.js';
import { resolveImage } from '../image/asset.js';
import type { SceneItem } from '../render/resolved.js';
import { APART_DEPTH, castDepth, castsContent } from '../render/scene-svg.js';
import { TEXT_DEFAULTS } from '../text/style.js';
import { layerPaint } from '../vector/paint.js';
import { type CanvasIoDiagnostic, warning } from './diagnostics.js';
import {
  castsFromContent,
  joinedWidth,
  type PreparedFrame,
  pictureCut,
  shown,
  type VisualFormat,
} from './export-frame.js';
import { carriesMetadata } from './picture-metadata.js';
import { buildExportReport, type ExportReport, type LayerOutcome } from './report.js';

const METADATA_LIMIT = 'Pictures are embedded as their original files, with any metadata in them.';

const RANK: Record<LayerOutcome, number> = {
  editable: 0,
  converted: 1,
  rasterized: 2,
  omitted: 3,
};

/** What a format cannot carry, whatever the frame holds. */
export const FORMAT_LIMITS: Record<VisualFormat, readonly string[]> = {
  svg: [
    'Auto layout, constraints and components are not kept: every layer is at its drawn place.',
    'Lines of text are placed one by one, so text does not rewrap, and links are not kept.',
    METADATA_LIMIT,
  ],
  png: ['One picture at the frame size: nothing in it can be edited.'],
  jpeg: ['One picture at the frame size, compressed with loss: nothing in it can be edited.'],
  pdf: [
    'One page at the frame size.',
    'Chromium draws shadows and other filter effects as pictures.',
    `A shadow is drawn apart from what casts it, so that stays text and vectors. Shadowed boxes held more than ${APART_DEPTH} deep in one another are one picture, with all inside the outermost.`,
    'Lines of text are placed one by one, so text does not rewrap.',
    'Text can be selected and searched, but its font is embedded as drawn glyphs, which design tools may import as outlines.',
    'Pictures are embedded with the metadata of their files.',
  ],
  html: [
    'The frame keeps its size and proportions: it is scaled down to a narrow window and never reflows.',
    'Auto layout is written as flex boxes of the drawn sizes, except a wrapping one, whose layers are at fixed positions so that its lines break as designed; other layers are at fixed positions too.',
    'Lines of text are placed one by one, so text does not rewrap.',
    METADATA_LIMIT,
  ],
};

/** The reason on a frame whose own paint does not fit the file, with the step that helps. */
export const PAINT_CUT =
  'its outline or outer shadow reaches past the frame and is cut off at the edge of the file; put the frame inside a larger artboard and export that';

/** The same for an artboard, which only sits at the top level. */
export const ARTBOARD_PAINT_CUT =
  'its outline or outer shadow reaches past the frame and is cut off at the edge of the file; change its type to frame, put it inside a larger artboard and export that artboard';

const slant = (weight: number, italic: boolean) =>
  `weight ${weight} ${italic ? 'italic' : 'upright'}`;

/** Where the drawn style of a text is not the style it asks for. */
function restyles(item: SceneItem): string[] {
  const { text } = item;
  if (!text || item.node.type !== 'text') return [];
  const node = item.node as TextNode;
  const found = new Set<string>();
  for (const line of text.lines)
    for (const fragment of line.fragments) {
      if (!fragment.shaped || fragment.tab || fragment.gap) continue;
      const run = node.runs?.find((r) => r.start <= fragment.start && fragment.start < r.end);
      const asked = { ...node.textStyle, ...run?.textStyle };
      const weight =
        typeof asked.fontWeight === 'number' && Number.isFinite(asked.fontWeight)
          ? Math.min(1000, Math.max(1, asked.fontWeight))
          : TEXT_DEFAULTS.fontWeight;
      const italic = asked.italic === true;
      const { family, fontWeight, italic: drawn } = fragment.style;
      if (weight !== fontWeight || italic !== drawn)
        found.add(
          `it asks for ${slant(weight, italic)} of ${shown(family)} and is drawn at ${slant(fontWeight, drawn)}`,
        );
    }
  return [...found];
}

/** The layers a PDF holds only as part of the picture of a shadow. */
function inShadowPictures(frame: PreparedFrame): Set<string> {
  const found = new Set<string>();
  const stack: Array<[string, number, boolean]> = [[frame.frameId, 0, false]];
  while (stack.length > 0) {
    const [key, cast, under] = stack.pop() as [string, number, boolean];
    const item = frame.scene.items.get(key);
    if (!item || item.node.hidden) continue;
    const casts = castsContent(frame.scene, item);
    // A bare shadowed text casts its shadow from its glyphs, as a box does from what it holds.
    const glyphs =
      item.node.type === 'text' && layerPaint(frame.document, item.node).shadows.length;
    const deep = casts && castDepth(frame.scene, item) > APART_DEPTH;
    const whole = under || deep || (cast >= APART_DEPTH && Boolean(glyphs));
    if (whole) found.add(key);
    for (const child of item.shown.children) stack.push([child, casts ? cast + 1 : cast, whole]);
  }
  return found;
}

export interface FrameJudged {
  report: ExportReport;
  cutPictures: string[];
  unseen: string[];
  /** Layers drawn as something else than what they hold, with what. */
  changed: Array<{ id: string; reason: string }>;
  /** Text drawn in another weight or slant than asked. */
  restyled: Array<{ id: string; reason: string }>;
  /** Pictures whose own metadata goes into the file. */
  withMetadata: string[];
  /** Layers a PDF can only hold as a picture, and the links lost with them. */
  flattenedByShadow: string[];
  lostLinks: string[];
}

export function reportFrame(frame: PreparedFrame, format: VisualFormat): FrameJudged {
  const { document, layers } = frame;
  const picture = format === 'png' || format === 'jpeg';
  const cutPictures: string[] = [];
  const unseen: string[] = [];
  const changed: FrameJudged['changed'] = [];
  const restyled: FrameJudged['restyled'] = [];
  const withMetadata: string[] = [];
  const flattenedByShadow: string[] = [];
  const lostLinks = new Set<string>();
  const shadowed = format === 'pdf' ? inShadowPictures(frame) : new Set<string>();
  // Instances repeat a picture, which is looked into once.
  const metadata = new Map<string, boolean>();
  const carries = (assetId: string, mime: string): boolean => {
    let found = metadata.get(assetId);
    if (found === undefined) {
      const data = document.assets?.[assetId]?.data ?? '';
      found = carriesMetadata(mime, decodeBase64(data));
      metadata.set(assetId, found);
    }
    return found;
  };
  /** Layers inside a box that is drawn as one picture with them. */
  const flattened = new Set<string>();
  if (format === 'html')
    for (const [key, { item }] of layers) {
      if (flattened.has(key) || castsFromContent(frame, item))
        for (const child of item.shown.children) flattened.add(child);
    }

  const built = buildExportReport(document, {
    format,
    frameId: frame.frameId,
    limits: FORMAT_LIMITS[format],
    judge: ({ id }) => {
      const layer = layers.get(id);
      if (!layer) return { outcome: 'omitted', reason: 'the layout does not place it' };
      if (layer.left) return { outcome: 'omitted', reason: layer.left };
      const { item } = layer;
      const { node } = item;
      const reasons: string[] = [];
      let outcome: LayerOutcome = 'editable';
      const add = (kind: LayerOutcome, reason: string) => {
        if (RANK[kind] > RANK[outcome]) outcome = kind;
        reasons.push(reason);
      };
      const change = (kind: LayerOutcome, reason: string) => {
        add(kind, reason);
        changed.push({ id, reason });
      };
      if (picture) add('rasterized', 'the frame is exported as one picture');
      const type = node.type as string;
      if (type === 'widget') change('converted', 'drawn as a placeholder box with its block name');
      else if (!isKnownType(type))
        change(
          'converted',
          item.shown.children.length
            ? 'a layer type this version does not know: only the layers inside it are drawn, and its own look is left out'
            : 'a layer type this version does not know is drawn as a labelled box',
        );
      else if (type === 'instance' && !picture)
        add('converted', 'drawn out from its component; the link to it is not kept');
      const own = id.slice(id.lastIndexOf('/') + 1);
      for (const what of frame.notDrawn.get(own) ?? [])
        add('converted', `not drawn as designed: ${what}`);
      if (layerPaint(document, node).shadows.length) {
        if (format === 'pdf') add('converted', 'its shadow is drawn as a picture of its own');
        else if (format === 'svg' || format === 'html')
          add('converted', 'its shadow is an SVG filter, which design tools may not keep');
      }
      if (shadowed.has(id)) {
        flattenedByShadow.push(id);
        add(
          'rasterized',
          'shadows are nested too deep here to be drawn apart, so it is part of a picture: its text cannot be selected and its links are lost',
        );
        for (const line of item.text?.lines ?? [])
          for (const { href } of line.fragments) if (href) lostLinks.add(href);
      }
      if (id === frame.frameId && frame.paintCut)
        add('converted', type === 'artboard' ? ARTBOARD_PAINT_CUT : PAINT_CUT);
      if (flattened.has(id)) add('converted', 'drawn as one picture with the box that holds it');
      if (type === 'image') {
        const found = resolveImage(document, node);
        if (!found.ok) change('converted', `a grey box stands for the picture: ${found.message}`);
        else if (format === 'pdf') add('converted', 'embedded as a picture');
        if (found.ok && !picture && pictureCut(document, item)) {
          cutPictures.push(id);
          reasons.push('the file holds the whole picture, including the part that is cut away');
        }
        if (found.ok && !picture && carries(found.assetId, found.mime)) {
          withMetadata.push(id);
          reasons.push('the file holds the metadata of its picture');
        }
      }
      if (item.text) {
        const estimate = joinedWidth(item);
        if (estimate) reasons.push(estimate);
        if (format === 'pdf' && type === 'text' && !shadowed.has(id))
          add('converted', 'its text stays selectable, and design tools may import it as outlines');
        if (item.text.missing.length)
          change(
            'converted',
            'some characters are not in its font and are drawn with a font of the machine that shows it',
          );
        for (const { requested, used, reason } of item.text.substitutions)
          if (reason === 'alias') reasons.push(`set in ${used}, which is what ${requested} names`);
        for (const reason of restyles(item)) {
          add('converted', reason);
          restyled.push({ id, reason });
        }
        const linked = item.text.lines.some((line) => line.fragments.some((f) => f.href));
        if (linked && format === 'svg') add('converted', 'the link is not kept');
      }
      if (layer.unseen && !picture) {
        unseen.push(id);
        reasons.push(layer.unseen);
      }
      if (layer.unseen && picture) return { outcome: 'omitted', reason: 'outside the frame' };
      return { outcome, ...(reasons.length ? { reason: [...new Set(reasons)].join('; ') } : {}) };
    },
  });
  if (!built.ok)
    throw new Error(`the report is incomplete: ${built.problems.slice(0, 3).join('; ')}`);
  return {
    report: built.report,
    cutPictures,
    unseen,
    changed,
    restyled,
    withMetadata,
    flattenedByShadow,
    lostLinks: [...lostLinks],
  };
}

export function warningsOf(frameId: string, judged: FrameJudged, format: VisualFormat) {
  const found: CanvasIoDiagnostic[] = [];
  const many = (code: CanvasIoDiagnostic['code'], ids: readonly string[], message: string) => {
    if (ids.length) found.push(warning(code, `nodes.${ids[0]}`, message));
  };
  const { cutPictures, unseen, withMetadata, flattenedByShadow, lostLinks } = judged;
  many(
    'CROPPED_PICTURE',
    cutPictures,
    `${cutPictures.length} layer(s) show part of a picture, and the file holds the whole picture; the report names them`,
  );
  many(
    'OUTSIDE_FRAME',
    unseen,
    `${unseen.length} layer(s) cannot be seen but are in the file; hide them to leave them out`,
  );
  if (format === 'svg' || format === 'html' || format === 'pdf')
    many(
      'PICTURE_METADATA',
      withMetadata,
      `${withMetadata.length} picture(s) carry data about themselves, such as when and where a photo was taken, and the file holds it; replace them with copies saved without it to keep it out`,
    );
  const own = judged.report.layers.find((layer) => layer.id === frameId)?.reason;
  const cut = [PAINT_CUT, ARTBOARD_PAINT_CUT].find((reason) => own?.includes(reason));
  if (cut) many('FRAME_PAINT_CUT', [frameId], cut);
  const links = lostLinks.length
    ? `; these links are lost: ${lostLinks.slice(0, 3).map(shown).join(', ')}${lostLinks.length > 3 ? `, and ${lostLinks.length - 3} more` : ''}`
    : '';
  many(
    'SHADOW_RASTERIZED',
    flattenedByShadow,
    `${flattenedByShadow.length} layer(s) are part of a picture of a shadow, so their text cannot be selected${links}; remove a shadow from one of the boxes that hold them`,
  );
  for (const { id, reason } of judged.changed)
    found.push(warning('LAYER_CHANGED', `nodes.${id}`, reason));
  for (const { id, reason } of judged.restyled)
    found.push(warning('FONT_STYLE', `nodes.${id}`, reason));
  return found;
}
