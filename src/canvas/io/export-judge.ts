/** What an export did to each layer, for the report that goes with it. */
import { isKnownType } from '../../design/validate.js';
import { resolveImage } from '../image/asset.js';
import { layerPaint } from '../vector/paint.js';
import {
  castsFromContent,
  type PreparedFrame,
  pictureCut,
  type VisualFormat,
} from './export-frame.js';
import { buildExportReport, type ExportReport, type LayerOutcome } from './report.js';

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
    'Pictures are embedded as their original files, with any metadata in them.',
  ],
  png: ['One picture at the frame size: nothing in it can be edited.'],
  jpeg: ['One picture at the frame size, compressed with loss: nothing in it can be edited.'],
  pdf: [
    'One page at the frame size.',
    'Chromium draws shadows and other filter effects as pictures.',
    'Lines of text are placed one by one, so text does not rewrap.',
    'Text can be selected and searched, but its font is embedded as drawn glyphs, which design tools may import as outlines.',
  ],
  html: [
    'The frame keeps its size and proportions: it is scaled down to a narrow window and never reflows.',
    'Auto layout is written as flex boxes of the drawn sizes; other layers are placed at fixed positions.',
    'Lines of text are placed one by one, so text does not rewrap.',
    'Pictures are embedded as their original files, with any metadata in them.',
  ],
};

export function reportFrame(
  frame: PreparedFrame,
  format: VisualFormat,
): { report: ExportReport; cutPictures: string[]; unseen: string[] } {
  const { document, layers } = frame;
  const picture = format === 'png' || format === 'jpeg';
  const cutPictures: string[] = [];
  const unseen: string[] = [];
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
      if (picture) add('rasterized', 'the frame is exported as one picture');
      const type = node.type as string;
      if (type === 'widget') add('converted', 'drawn as a placeholder box with its block name');
      else if (!isKnownType(type))
        add('converted', 'a layer type this version does not know is drawn as a labelled box');
      else if (type === 'instance' && !picture)
        add('converted', 'drawn out from its component; the link to it is not kept');
      const own = id.slice(id.lastIndexOf('/') + 1);
      for (const what of frame.notDrawn.get(own) ?? [])
        add('converted', `not drawn as designed: ${what}`);
      if (layerPaint(document, node).shadows.length) {
        if (format === 'pdf') add('rasterized', 'its shadow is drawn as a picture');
        else if (format === 'svg' || format === 'html')
          add('converted', 'its shadow is an SVG filter, which design tools may not keep');
      }
      if (flattened.has(id)) add('converted', 'drawn as one picture with the box that holds it');
      if (type === 'image') {
        const found = resolveImage(document, node);
        if (!found.ok) add('converted', `a grey box stands for the picture: ${found.message}`);
        else if (format === 'pdf') add('converted', 'embedded as a picture');
        if (found.ok && !picture && pictureCut(document, item)) {
          cutPictures.push(id);
          reasons.push('the file holds the whole picture, including the part that is cut away');
        }
      }
      if (item.text) {
        if (format === 'pdf' && type === 'text')
          add('converted', 'its text stays selectable, and design tools may import it as outlines');
        if (item.text.missing.length)
          add(
            'converted',
            'some characters are not in its font and are drawn with a font of the machine that shows it',
          );
        for (const { requested, used, reason } of item.text.substitutions)
          if (reason === 'alias') reasons.push(`set in ${used}, which is what ${requested} names`);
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
  return { report: built.report, cutPictures, unseen };
}
