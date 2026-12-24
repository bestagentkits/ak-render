/** The layers, tokens and assets of a library as a design holds them. */

import { childIds } from '../../design/tree.js';
import type {
  Asset,
  DesignNode,
  InstanceNode,
  Override,
  PathOverride,
} from '../../design/types.js';
import { sha256 } from './hashes.js';
import type { Library } from './types.js';

/** `<library>:<id>`, shortened with a hash when that is past the id limit. */
export function embeddedId(library: string, local: string): string {
  const full = `${library}:${local}`;
  return full.length <= 64 ? full : `${full.slice(0, 47)}.${sha256(full).slice(0, 16)}`;
}

export interface Embedded {
  nodes: Record<string, DesignNode>;
  /** Root ids in library order. */
  roots: string[];
  assets: Record<string, Asset>;
  /** The id in the design of each component, by its id in the library. */
  rootOf: Map<string, string>;
}

export function embedLibrary(library: Library): Embedded {
  const to = (local: string) => embeddedId(library.id, local);
  const path = (at: string) => at.split('/').map(to).join('/');
  const patch = (override: Override): Override =>
    override.asset === undefined ? override : { ...override, asset: to(override.asset) };
  const nodes: Record<string, DesignNode> = {};
  for (const [local, source] of Object.entries(library.nodes)) {
    const node = structuredClone(source) as unknown as Record<string, unknown>;
    node.id = to(local);
    node.part ??= local;
    if (Array.isArray(node.children)) node.children = childIds(source).map(to);
    if (source.links) node.links = source.links.map((link) => ({ ...link, to: to(link.to) }));
    for (const field of ['asset', 'preview'])
      if (typeof node[field] === 'string') node[field] = to(node[field] as string);
    if (source.type === 'instance') {
      const instance = source as InstanceNode;
      node.component = to(instance.component);
      if (instance.overrides)
        node.overrides = Object.fromEntries(
          Object.entries(instance.overrides).map(([key, value]) => [to(key), patch(value)]),
        );
      for (const field of ['nested', 'orphaned'] as const)
        if (instance[field])
          node[field] = (instance[field] as PathOverride[]).map((entry) => ({
            at: path(entry.at),
            override: patch(entry.override),
          }));
    }
    const variant = node.variant as { set: string } | undefined;
    if (source.type === 'component' && variant) node.variant = { ...variant, set: to(variant.set) };
    nodes[node.id as string] = node as unknown as DesignNode;
  }
  const roots = library.children.map(to);
  // Definitions stay off the canvas until someone shows them.
  for (const root of roots) nodes[root] = { ...(nodes[root] as DesignNode), hidden: true };
  const assets = Object.fromEntries(
    Object.entries(library.assets ?? {}).map(([id, asset]) => [to(id), asset]),
  );
  return {
    nodes,
    roots,
    assets,
    rootOf: new Map(library.children.map((local) => [local, to(local)])),
  };
}
