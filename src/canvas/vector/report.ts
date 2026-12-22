/**
 * What a design asks for that this engine does not draw, named by layer id, so
 * that a preview or export can say so instead of losing it silently.
 */
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { isKnownType } from '../../design/validate.js';
import { layerPaint, SHADOW_SPREAD_LIMIT } from './paint.js';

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

export function unsupportedFeatures(doc: DesignDocument): UnsupportedFeature[] {
  const out: UnsupportedFeature[] = [];
  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    for (const field of NOT_DRAWN)
      if (Object.hasOwn(node, field)) out.push({ nodeId, what: field });
    if (!isKnownType(node.type))
      out.push({ nodeId, what: `unknown layer type "${String(node.type).slice(0, 40)}"` });
    for (const list of ['fills', 'strokes', 'shadows'] as const) {
      const entries: unknown = node[list];
      if (!Array.isArray(entries)) continue;
      entries.forEach((entry, i) => {
        notDrawn(entry, `${list}[${i}]`, (what) => out.push({ nodeId, what }));
        notDrawn(entry?.paint, `${list}[${i}].paint`, (what) => out.push({ nodeId, what }));
      });
    }
    const paint = layerPaint(doc, node as DesignNode);
    if (paint.shadows.some((s) => Math.abs(s.spread) > SHADOW_SPREAD_LIMIT))
      out.push({ nodeId, what: `shadow spread above ${SHADOW_SPREAD_LIMIT}` });
    for (const what of paint.unresolved) out.push({ nodeId, what });
  }
  return out;
}
