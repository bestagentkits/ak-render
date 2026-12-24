/**
 * A release may move a layer from one definition to another, or turn a
 * definition into a layer of one. What stays in the design under an id that
 * arrives takes another, so an arriving layer is never refused or removed.
 */
import type { Command } from '../../design/commands/types.js';
import { ancestorIds, childIds, nodeOf, parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode, InstanceNode } from '../../design/types.js';
import { sha256 } from './hashes.js';

/** An id for `id` that nothing holds. */
function freeId(id: string, used: (candidate: string) => boolean): string {
  for (let n = 1; ; n += 1) {
    const plain = n === 1 ? `${id}.kept` : `${id}.kept${n}`;
    const next =
      plain.length <= 64 ? plain : `${id.slice(0, 40)}.kept.${sha256(`${id} ${n}`).slice(0, 16)}`;
    if (!used(next)) return next;
  }
}

export interface Renamed {
  /** New id by old. */
  ids: Map<string, string>;
  /** Top-level trees, by their old root id, that hold a renamed layer. */
  trees: Set<string>;
}

/**
 * Moves, in `nodes`, the layers that stay and hold an id in `arriving` to ids of
 * their own. What the layers say is left to `rewrite`.
 */
export function makeRoom(
  nodes: Record<string, DesignNode>,
  roots: Iterable<string>,
  arriving: ReadonlySet<string>,
  taken: (id: string) => boolean,
): Renamed {
  const ids = new Map<string, string>();
  const trees = new Set<string>();
  const view = { nodes } as unknown as DesignDocument;
  const given = new Set<string>();
  for (const root of roots) {
    if (!nodeOf(view, root)) continue;
    const clash = subtreeIds(view, root).filter((id) => arriving.has(id));
    if (clash.length === 0) continue;
    trees.add(root);
    for (const id of clash) {
      const next = freeId(id, (at) => taken(at) || given.has(at) || arriving.has(at));
      given.add(next);
      ids.set(id, next);
    }
  }
  const moved = [...ids].map(([from, to]) => [to, nodes[from] as DesignNode] as const);
  for (const from of ids.keys()) delete nodes[from];
  for (const [to, node] of moved) nodes[to] = node;
  return { ids, trees };
}

/**
 * `node` under the id `id`, with every field that names a layer following `to`:
 * its children, what its links open and the component it shows. The paths of an
 * instance's overrides name layers too, and are settled by `reconcile`, which is
 * given the same map. Returns `node` itself when nothing about it changes.
 */
export function rewrite(node: DesignNode, id: string, to: ReadonlyMap<string, string>): DesignNode {
  const next = (held: string) => to.get(held) ?? held;
  const out: Record<string, unknown> = {};
  if (node.id !== id) out.id = id;
  const children = childIds(node);
  if (children.some((child) => to.has(child))) out.children = children.map(next);
  if (node.links?.some((link) => to.has(link.to)))
    out.links = node.links.map((link) => ({ ...link, to: next(link.to) }));
  if (node.type === 'instance' && to.has((node as InstanceNode).component))
    out.component = next((node as InstanceNode).component);
  return Object.keys(out).length > 0 ? ({ ...node, ...out } as DesignNode) : node;
}

/**
 * Commands that make the trees `gone` leave and the trees `back` come, all the
 * former first, so that which definition is listed first cannot matter. Each
 * tree that comes back takes its old place.
 */
export function swapTrees(
  before: DesignDocument,
  after: DesignDocument,
  gone: ReadonlySet<string>,
  back: ReadonlyArray<{ root: string; was: string; at?: number }>,
): Command[] {
  const parents = parentIndex(before);
  const depth = (id: string) => ancestorIds(parents, id).length;
  const commands: Command[] = [...gone]
    .filter((id) => nodeOf(before, id))
    .sort((a, b) => depth(b) - depth(a))
    .map((id) => ({ type: 'delete', id }));
  const reborn = new Map(back.filter((e) => e.was !== '').map((e) => [e.was, e.root]));
  const placeOf = (was: string) => (nodeOf(before, was) ? (parents.get(was) ?? null) : null);
  // What each parent will list: what stays, what takes a leaving tree's place,
  // then what returns to a recorded place.
  const lists = new Map<string | null, string[]>();
  const listOf = (parent: string | null): string[] => {
    let list = lists.get(parent);
    if (list) return list;
    const held = parent === null ? before.children : childIds(before.nodes[parent] as DesignNode);
    list = held.flatMap((id) => {
      const next = reborn.get(id);
      return next !== undefined ? [next] : gone.has(id) ? [] : [id];
    });
    lists.set(parent, list);
    return list;
  };
  const places = back.map(({ root, was, at }) => {
    const kept = nodeOf(before, was) !== undefined;
    return { root, parent: placeOf(was), at: kept ? undefined : at, level: kept ? depth(was) : 0 };
  });
  const returning = places
    .filter(({ root, parent }) => !listOf(parent).includes(root))
    .sort((a, b) => (a.at ?? Number.MAX_SAFE_INTEGER) - (b.at ?? Number.MAX_SAFE_INTEGER));
  for (const { root, parent, at } of returning) {
    const list = listOf(parent);
    list.splice(Math.min(at ?? list.length, list.length), 0, root);
  }
  const index = ({ root, parent }: (typeof places)[number]) => listOf(parent).indexOf(root);
  places.sort((a, b) => a.level - b.level || index(a) - index(b));
  const coming = new Set(places.map((place) => place.root));
  const inserted = new Set<string>();
  for (const place of places) {
    const { root, parent } = place;
    const ahead = listOf(parent).slice(0, index(place));
    commands.push({
      type: 'insert',
      parent,
      index: ahead.filter((id) => !coming.has(id) || inserted.has(id)).length,
      nodes: subtreeIds(after, root).map((id) => after.nodes[id] as DesignNode),
    });
    inserted.add(root);
  }
  return commands;
}
