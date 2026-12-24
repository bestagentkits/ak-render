/** Layout of text nodes of a design: the measure function auto layout takes, and drawing. */
import { resolveTokens } from '../../design/resolve.js';
import type { DesignDocument, TextNode } from '../../design/types.js';
import { layoutText } from './layout-text.js';
import type { FontRegistry, TextLayout } from './types.js';

/** The `measure` that `resolveLayout` and the layout edits take. `null` leaves the text unwrapped. */
export function createTextMeasurer(
  doc: DesignDocument,
  fonts: FontRegistry,
): (node: TextNode, maxWidth: number | null) => TextLayout {
  return (node, maxWidth) =>
    layoutText(resolveTokens(doc, node), { width: maxWidth ?? undefined }, fonts);
}

/** A text node set in its own box, with overflow and vertical alignment. */
export function layoutTextNode(
  doc: DesignDocument,
  node: TextNode,
  fonts: FontRegistry,
): TextLayout {
  const resolved = resolveTokens(doc, node);
  return layoutText(resolved, { width: node.width, height: node.height }, fonts);
}
