/** Copying subtrees: every copied node gets a new id and references follow it. */
import { childIds, nodeOf, subtreeIds } from './tree.js';
import type { DesignDocument, DesignNode, Override, PathOverride } from './types.js';

/**
 * A free id derived from `id`: `title-c1`, `title-c2`. Deterministic, so the
 * same edit on the same document always produces the same ids.
 */
export function freshId(
  id: string,
  taken: (candidate: string) => boolean,
  /**
   * By stem, the lowest number that may be free. A caller that only adds ids
   * keeps it between calls, so that many copies of one layer are not each
   * counted from 1. It must forget it when an id is freed.
   */
  lowest?: Map<string, number>,
): string {
  const stem = id.replace(/-c\d+$/, '').slice(0, 56);
  let n = lowest?.get(stem) ?? 1;
  while (taken(`${stem}-c${n}`)) n += 1;
  lowest?.set(stem, n);
  return `${stem}-c${n}`;
}

export interface Cloned {
  rootId: string;
  /** Root first, then descendants. */
  nodes: DesignNode[];
  ids: Map<string, string>;
}

/**
 * Copy `id` and its descendants. Links, instance targets and override keys that
 * point inside the copy are remapped; those that point outside stay.
 */
export function cloneSubtree(
  doc: DesignDocument,
  id: string,
  lowest: Map<string, number> = new Map(),
): Cloned {
  const source = subtreeIds(doc, id);
  const ids = new Map<string, string>();
  const made = new Set<string>();
  for (const old of source) {
    const next = freshId(old, (c) => made.has(c) || Object.hasOwn(doc.nodes, c), lowest);
    made.add(next);
    ids.set(old, next);
  }
  const to = (old: string) => ids.get(old) ?? old;
  const nodes = source.map((old) => readdressed(nodeOf(doc, old) as DesignNode, to));
  return { rootId: to(id), nodes, ids };
}

/**
 * A copy of `source` with every field that names a layer following `to`: its own
 * id, its children, what its links open, the component it shows and the paths of
 * its overrides.
 */
export function readdressed(source: DesignNode, to: (id: string) => string): DesignNode {
  const node = structuredClone(source) as DesignNode & Record<string, unknown>;
  node.id = to(node.id);
  if (Array.isArray(node.children)) node.children = childIds(source).map(to);
  if (node.links) node.links = node.links.map((l) => ({ ...l, to: to(l.to) }));
  if (node.type === 'instance') {
    node.component = to(node.component as string);
    for (const field of ['nested', 'orphaned'] as const) {
      const list = node[field] as PathOverride[] | undefined;
      if (list) node[field] = list.map((e) => ({ ...e, at: e.at.split('/').map(to).join('/') }));
    }
    if (node.overrides)
      node.overrides = Object.fromEntries(
        Object.entries(node.overrides as Record<string, Override>).map(([k, v]) => [to(k), v]),
      );
  }
  return node as DesignNode;
}
