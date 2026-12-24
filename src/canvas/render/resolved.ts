/**
 * A design resolved for drawing: auto layout applied, token references
 * replaced by literals and text set into its final box. The Studio and the
 * exports draw from this, never from the stored coordinates.
 *
 * Deterministic: the same document and fonts give the same scene.
 */
import { type ExpansionCache, resolveTokens } from '../../design/resolve.js';
import { nodeOf } from '../../design/tree.js';
import type { DesignDocument, DesignNode, TextNode } from '../../design/types.js';
import { resolveLayout } from '../layout/resolve.js';
import type { ResolvedLayout, ResolvedNode } from '../layout/types.js';
import { createTextMeasurer, layoutTextNode } from '../text/measure.js';
import type { FontRegistry, TextLayout } from '../text/types.js';

export interface SceneItem {
  key: string;
  /** The node as drawn, with token references replaced. */
  node: DesignNode;
  /** The resolved box, transform and children. */
  shown: ResolvedNode;
  /** Text set in the resolved box, `verticalAlign` applied. */
  text?: TextLayout;
}

export interface ResolvedScene {
  document: DesignDocument;
  layout: ResolvedLayout;
  items: Map<string, SceneItem>;
  /** Top-level keys, back to front. */
  roots: string[];
  /** Font families the text is set in. */
  families: string[];
}

const PAINT_FIELDS = ['fills', 'strokes', 'radius', 'shadows'] as const;

/** An instance shows its component's own box paint unless it replaces it. */
function withDefinitionPaint(doc: DesignDocument, node: DesignNode): DesignNode {
  if (node.type !== 'instance') return node;
  const definition = nodeOf(doc, node.component as string);
  if (!definition) return node;
  const merged = { ...node } as unknown as Record<string, unknown>;
  for (const field of PAINT_FIELDS)
    if (merged[field] === undefined && definition[field] !== undefined)
      merged[field] = definition[field];
  return merged as unknown as DesignNode;
}

export function resolveScene(
  doc: DesignDocument,
  fonts: FontRegistry,
  cache?: ExpansionCache,
): ResolvedScene {
  const layout = resolveLayout(doc, createTextMeasurer(doc, fonts), cache);
  const items = new Map<string, SceneItem>();
  const families = new Set<string>();
  for (const [key, shown] of layout.nodes) {
    const node = resolveTokens(doc, withDefinitionPaint(doc, shown.node));
    const item: SceneItem = { key, node, shown };
    if (node.type === 'text') {
      const box = { width: shown.width, height: shown.height };
      item.text = layoutTextNode(doc, { ...(shown.node as TextNode), ...box }, fonts);
      for (const line of item.text.lines)
        for (const fragment of line.fragments) families.add(fragment.style.family);
    }
    items.set(key, item);
  }
  return { document: doc, layout, items, roots: layout.roots, families: [...families].sort() };
}
