/**
 * A transparent layer takes its place in the layout, and inside a component
 * that place can differ from one instance to the next, which one definition
 * cannot say without the words that made the difference. Such instances are
 * drawn out into plain frames of their own, each layer at the size and place
 * the design gives it there. Browser-safe.
 */

import { type ExpandedNode, expandNode } from '../../design/resolve.js';
import { nodeOf, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { sha256Bytes } from '../../spec/sha256.js';
import type { ResolvedScene } from '../render/resolved.js';

type Record_ = Record<string, unknown>;

const PAINT = ['fills', 'strokes', 'radius', 'shadows'] as const;
const INSTANCE_ONLY = ['component', 'overrides', 'nested', 'orphaned'];

const holdsUnseen = (at: ExpandedNode): boolean =>
  at.node.hidden !== true && (at.node.opacity === 0 || at.children.some(holdsUnseen));

/** The id a second or later copy of the layer `id` takes. */
const copyId = (id: string, key: string) =>
  `${id.slice(0, 55)}.${sha256Bytes(new TextEncoder().encode(key)).slice(0, 8)}`;

/**
 * `source` with every instance under the frame that holds a transparent layer
 * turned into a frame. Undefined when there is none.
 */
export function detached(
  source: DesignDocument,
  frameId: string,
  scene: ResolvedScene,
): DesignDocument | undefined {
  const expanded = expandNode(source, frameId);
  if (!expanded.ok) return undefined;
  const nodes: Record<string, DesignNode> = { ...source.nodes };
  const copies: Array<{ id: string; from: string }> = [];

  /** The layer as it is shown at `at`, as a plain layer. */
  const plain = (at: ExpandedNode, id: string): DesignNode => {
    const out = { ...at.node, id } as unknown as Record_;
    if (at.node.type === 'instance') {
      const definition = (nodeOf(source, at.node.component as string) ?? {}) as unknown as Record_;
      for (const field of [...PAINT, 'layout', 'clip'])
        if (out[field] === undefined && definition[field] !== undefined)
          out[field] = definition[field];
      const sizing = { ...(definition.layoutItem as object), ...(out.layoutItem as object) };
      if (Object.keys(sizing).length) out.layoutItem = sizing;
      for (const field of INSTANCE_ONLY) delete out[field];
      out.type = 'frame';
      out.children = [];
    }
    if (Array.isArray(out.children))
      out.children = at.children.filter((c) => c.node.hidden !== true).map(copy);
    return out as unknown as DesignNode;
  };

  const copy = (at: ExpandedNode): string => {
    const from = at.node.id;
    const id = copyId(from, at.key);
    const shown = scene.items.get(at.key)?.shown;
    const node = plain(at, id);
    if (shown) {
      const { x, y, width, height } = shown;
      Object.assign(node, { x, y, width, height });
    }
    nodes[id] = node;
    copies.push({ id, from });
    return id;
  };

  let found = false;
  const walk = (at: ExpandedNode) => {
    if (at.node.hidden === true) return;
    if (at.node.type !== 'instance') {
      at.children.forEach(walk);
      return;
    }
    if (!holdsUnseen(at)) return;
    found = true;
    const shown = scene.items.get(at.key)?.shown;
    const node = plain(at, at.node.id);
    if (shown) Object.assign(node, { width: shown.width, height: shown.height });
    nodes[at.node.id] = node;
  };
  walk(expanded.root);
  if (!found) return undefined;

  // A copy takes the layer's own id when nothing that is left draws the original.
  const doc = { ...source, nodes };
  const taken = new Set(subtreeIds(doc, frameId));
  for (let grown = true; grown; ) {
    grown = false;
    for (const id of [...taken]) {
      const node = nodeOf(doc, id);
      if (node?.type !== 'instance') continue;
      for (const inner of subtreeIds(doc, node.component as string))
        if (!taken.has(inner)) {
          taken.add(inner);
          grown = true;
        }
    }
  }
  const renamed = new Map<string, string>();
  for (const { id, from } of copies) {
    if (taken.has(from)) continue;
    taken.add(from);
    renamed.set(id, from);
  }
  return {
    ...doc,
    nodes: Object.fromEntries(
      Object.entries(nodes)
        // An original whose id a copy takes over is drawn by nothing any more.
        .filter(([id]) => renamed.has(id) || ![...renamed.values()].includes(id))
        .map(([id, node]) => {
          const name = renamed.get(id) ?? id;
          const children = (node as { children?: string[] }).children;
          return [
            name,
            {
              ...node,
              id: name,
              ...(children ? { children: children.map((c) => renamed.get(c) ?? c) } : {}),
            } as DesignNode,
          ];
        }),
    ),
  };
}
