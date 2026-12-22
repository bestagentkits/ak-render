/** Layout of text nodes of a design: the measure function auto layout takes, and drawing. */
import { resolveTokens } from '../../design/resolve.js';
import type { DesignDocument, TextNode } from '../../design/types.js';
import { layoutText } from './layout-text.js';
import type { FontRegistry, MeasureText, TextLayout } from './types.js';

export function createTextMeasurer(doc: DesignDocument, fonts: FontRegistry): MeasureText {
  return (node, maxWidth) => layoutText(resolveTokens(doc, node), { width: maxWidth }, fonts);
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
