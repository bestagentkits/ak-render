/**
 * A design may hold layers and files of its own under ids a library also uses.
 * They can take other ids, with everything that names them following.
 */
import { freshId, readdressed } from '../../design/clone.js';
import type { Command } from '../../design/commands/types.js';
import { ancestorIds, parentIndex, subtreeIds } from '../../design/tree.js';
import type {
  DesignDocument,
  DesignNode,
  LibraryUse,
  Override,
  PathOverride,
} from '../../design/types.js';
import { jsonEqual } from '../../spec/json-patch.js';
import { embedLibrary } from './embed.js';
import { holdsFileId } from './hashes.js';
import { swapTrees } from './moves.js';
import type { Library } from './types.js';

export interface FreedIds {
  /** One batch, so one undo step; empty when the design holds none of the ids. */
  commands: Command[];
  /** What takes another id, by the name it goes by. */
  names: string[];
}

export function freeTakenIds(doc: DesignDocument, library: Library): FreedIds {
  const embedded = embedLibrary(library);
  const held = doc.libraries?.find((entry) => entry.id === library.id);
  const own = new Set((held?.components ?? []).flatMap(({ id }) => subtreeIds(doc, id)));
  const ownFiles = new Set(held?.assets.map((entry) => entry.id));
  const nodes = new Map<string, string>();
  const assets = new Map<string, string>();
  const made = new Set<string>();
  const free = (id: string, holds: (at: string) => boolean) => {
    const next = freshId(id, (at) => made.has(at) || holds(at));
    made.add(next);
    return next;
  };
  for (const id of Object.keys(embedded.nodes))
    if (Object.hasOwn(doc.nodes, id) && !own.has(id))
      nodes.set(
        id,
        free(id, (at) => Object.hasOwn(doc.nodes, at) || Object.hasOwn(embedded.nodes, at)),
      );
  for (const [id, asset] of Object.entries(embedded.assets)) {
    const mine = Object.hasOwn(doc.assets ?? {}, id) ? doc.assets?.[id] : undefined;
    if (holdsFileId(mine, asset, ownFiles.has(id)))
      assets.set(
        id,
        free(id, (at) => Object.hasOwn(doc.assets ?? {}, at) || Object.hasOwn(embedded.assets, at)),
      );
  }
  const names = [
    ...[...nodes.keys()].map((id) => doc.nodes[id]?.name ?? id),
    ...[...assets.keys()].map((id) => doc.assets?.[id]?.name ?? doc.assets?.[id]?.family ?? id),
  ];
  return { commands: renaming(doc, nodes, assets), names };
}

function renaming(
  doc: DesignDocument,
  ids: ReadonlyMap<string, string>,
  assets: ReadonlyMap<string, string>,
): Command[] {
  const to = (id: string) => ids.get(id) ?? id;
  const file = (id: string) => assets.get(id) ?? id;
  const after: Record<string, DesignNode> = {};
  for (const [id, node] of Object.entries(doc.nodes)) {
    const next = readdressed(node, to) as DesignNode & {
      orphaned?: PathOverride[];
    } & Record<string, unknown>;
    // A layer kept aside is not in the definition, so it is not one that moves.
    if (node.type === 'instance' && node.orphaned !== undefined)
      next.orphaned = node.orphaned as PathOverride[];
    pointAt(next, file);
    after[to(id)] = next;
  }
  // The topmost layers that move; what is inside them moves with them.
  const parents = parentIndex(doc);
  const roots = [...ids.keys()].filter((id) => !ancestorIds(parents, id).some((up) => ids.has(up)));
  const replaced = new Set(roots.flatMap((root) => subtreeIds(doc, root)));
  const view = { ...doc, nodes: after } as DesignDocument;
  const commands: Command[] = [];
  for (const [from, id] of assets)
    commands.push({ type: 'setAsset', id, asset: doc.assets?.[from] ?? null });
  commands.push(
    ...swapTrees(
      doc,
      view,
      new Set(roots),
      roots.map((root) => ({ root: to(root), was: root })),
    ),
  );
  for (const [id, node] of Object.entries(doc.nodes)) {
    if (replaced.has(id)) continue;
    const next = after[id] as unknown as Record<string, unknown>;
    const was = node as unknown as Record<string, unknown>;
    // What a layer holds follows from the trees; only what it names is set.
    const props = Object.fromEntries(
      Object.keys(was)
        .filter((key) => key !== 'children' && !jsonEqual(was[key], next[key]))
        .map((key) => [key, next[key]]),
    );
    if (Object.keys(props).length > 0) commands.push({ type: 'set', id, props });
  }
  for (const from of assets.keys()) commands.push({ type: 'setAsset', id: from, asset: null });
  for (const use of doc.libraries ?? []) {
    const library = recorded(use, to);
    if (library !== use) commands.push({ type: 'setLibrary', id: use.id, library });
  }
  return commands;
}

/** A layer's pictures, its own and those its overrides give. */
function pointAt(node: Record<string, unknown>, file: (id: string) => string): void {
  for (const key of ['asset', 'preview'])
    if (typeof node[key] === 'string') node[key] = file(node[key] as string);
  if (node.type !== 'instance') return;
  const give = (override: Override) => {
    if (override.asset !== undefined) override.asset = file(override.asset);
  };
  for (const override of Object.values((node.overrides ?? {}) as Record<string, Override>))
    give(override);
  for (const list of [node.nested, node.orphaned] as Array<Array<{ override: Override }>>)
    for (const entry of list ?? []) give(entry.override);
}

/** What a library recorded about layers of the design, under their new ids. */
function recorded(use: LibraryUse, to: (id: string) => string): LibraryUse {
  const unlinked = use.previous?.unlinked;
  if (!unlinked?.some((entry) => to(entry.id) !== entry.id)) return use;
  return {
    ...use,
    previous: {
      ...(use.previous as NonNullable<LibraryUse['previous']>),
      unlinked: unlinked.map((entry) => ({ ...entry, id: to(entry.id) })),
    },
  };
}
