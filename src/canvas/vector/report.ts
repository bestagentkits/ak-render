/**
 * What a design asks for that this engine does not draw, named by layer id, so
 * that a preview or export can say so instead of losing it silently.
 */
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { layerPaint } from './paint.js';

export interface UnsupportedFeature {
  nodeId: string;
  /** The field or problem, such as `mask` or `token "brand" has no value`. */
  what: string;
}

/** Paint features of other design tools. A file may carry them; nothing draws them. */
const NOT_DRAWN = ['mask', 'masks', 'clipPath', 'effects', 'filter', 'blur', 'blendMode'];

export function unsupportedFeatures(doc: DesignDocument): UnsupportedFeature[] {
  const out: UnsupportedFeature[] = [];
  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    for (const field of NOT_DRAWN)
      if (Object.hasOwn(node, field)) out.push({ nodeId, what: field });
    for (const what of layerPaint(doc, node as DesignNode).unresolved) out.push({ nodeId, what });
  }
  return out;
}
