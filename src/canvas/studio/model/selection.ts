/**
 * Selections of several layers. Keys are layout keys; what an instance draws
 * belongs to its definition, so only the instance itself can be selected.
 */
import { ancestorIds, nodeOf, parentIndex } from '../../../design/tree.js';
import type { DesignDocument } from '../../../design/types.js';

/** The layers that exist, once each, without any that is inside another of them. */
export function normalizeSelection(doc: DesignDocument, ids: readonly string[]): string[] {
  const chosen = new Set(ids.filter((id) => nodeOf(doc, id)));
  const parents = parentIndex(doc);
  return [...chosen].filter(
    (id) => !ancestorIds(parents, id).some((ancestor) => chosen.has(ancestor)),
  );
}

export function toggleSelected(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];
}

/** The parent all of them share, `null` for the canvas, or `undefined` when they do not. */
export function sharedParent(
  doc: DesignDocument,
  ids: readonly string[],
): string | null | undefined {
  const parents = parentIndex(doc);
  const all = new Set(ids.map((id) => parents.get(id) ?? null));
  return all.size === 1 ? [...all][0] : undefined;
}
