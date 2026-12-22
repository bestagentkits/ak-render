/**
 * What a design asks for that this engine does not draw, named by layer id, so
 * that a preview or export can say so instead of losing it silently.
 */
import type { DesignDocument, DesignNode, InstanceNode } from '../../design/types.js';
import { isKnownType } from '../../design/validate.js';
import { layerPaint, SHADOW_SPREAD_LIMIT } from './paint.js';
import { PICTURE_SPREAD_LIMIT } from './svg.js';

export interface UnsupportedFeature {
  nodeId: string;
  /** The field or problem, such as `mask` or `token "brand" has no value`. */
  what: string;
}

/** Paint features of other design tools. A file may carry them; nothing draws them. */
const NOT_DRAWN = ['mask', 'masks', 'clipPath', 'effects', 'filter', 'blur', 'blendMode'];

function notDrawn(entry: unknown, path: string, say: (what: string) => void): void {
  if (typeof entry !== 'object' || entry === null) return;
  // A shadow's own blur is drawn.
  for (const field of NOT_DRAWN)
    if (Object.hasOwn(entry, field) && !(field === 'blur' && path.startsWith('shadows')))
      say(`${path}.${field}`);
}

type Entries = Partial<Record<'fills' | 'strokes' | 'shadows', unknown>>;

/** Paint features of a layer, or of what an instance overrides in one. */
function paintNotDrawn(layer: object, say: (what: string) => void): void {
  for (const field of NOT_DRAWN) if (Object.hasOwn(layer, field)) say(field);
  for (const list of ['fills', 'strokes', 'shadows'] as const) {
    const entries = (layer as Entries)[list];
    if (!Array.isArray(entries)) continue;
    entries.forEach((entry, i) => {
      notDrawn(entry, `${list}[${i}]`, say);
      notDrawn(entry?.paint, `${list}[${i}].paint`, say);
    });
  }
}

export function unsupportedFeatures(doc: DesignDocument): UnsupportedFeature[] {
  const out: UnsupportedFeature[] = [];
  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    const say = (what: string) => out.push({ nodeId, what });
    paintNotDrawn(node, say);
    if (!isKnownType(node.type)) say(`unknown layer type "${String(node.type).slice(0, 40)}"`);
    const paint = layerPaint(doc, node as DesignNode);
    // A frame with no paint of its own casts from its content, as a picture does.
    const byPixels =
      node.type === 'image' ||
      (node.type === 'frame' && !paint.fills.length && !paint.strokes.length);
    const limit = byPixels ? PICTURE_SPREAD_LIMIT : SHADOW_SPREAD_LIMIT;
    if (paint.shadows.some((s) => Math.abs(s.spread) > limit)) say(`shadow spread above ${limit}`);
    for (const what of paint.unresolved) say(what);
    if (node.type !== 'instance') continue;
    for (const [target, override] of Object.entries((node as InstanceNode).overrides ?? {})) {
      const at = `overrides.${target.slice(0, 64)}`;
      paintNotDrawn(override, (what) => say(`${at}.${what}`));
      for (const what of layerPaint(doc, override as unknown as DesignNode).unresolved)
        say(`${at}: ${what}`);
    }
  }
  return out;
}
