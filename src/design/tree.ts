/** Read helpers over the flat node map. The tree has one parent per node. */
import type { DesignDocument, DesignNode } from './types.js';

export function nodeOf(doc: DesignDocument, id: string): DesignNode | undefined {
  return Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined;
}

export function childIds(node: DesignNode): readonly string[] {
  const { children } = node as { children?: unknown };
  return Array.isArray(children) ? (children as string[]) : [];
}

export function isContainer(node: DesignNode): boolean {
  return Array.isArray((node as { children?: unknown }).children);
}

/** Parent id of every node; top-level nodes map to `null`. */
export function parentIndex(doc: DesignDocument): Map<string, string | null> {
  const index = new Map<string, string | null>();
  for (const id of doc.children) index.set(id, null);
  for (const [id, node] of Object.entries(doc.nodes))
    for (const child of childIds(node)) index.set(child, id);
  return index;
}

/** `id` and all its descendants, parents before children. */
export function subtreeIds(doc: DesignDocument, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const next = stack.pop() as string;
    const node = nodeOf(doc, next);
    if (node === undefined || seen.has(next)) continue;
    seen.add(next);
    out.push(next);
    const children = childIds(node);
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i] as string);
  }
  return out;
}

/** Ancestor ids from the parent up to the top level. */
export function ancestorIds(parents: Map<string, string | null>, id: string): string[] {
  const out: string[] = [];
  const seen = new Set([id]);
  for (let at = parents.get(id); at != null && !seen.has(at); at = parents.get(at)) {
    out.push(at);
    seen.add(at);
  }
  return out;
}
