/**
 * Layers addressed from an instance: by id inside its definition, or by a path
 * of ids through the instances that definition holds.
 */
import { DESIGN_LIMITS } from './limits.js';
import { nodeOf, subtreeIds } from './tree.js';
import type { DesignDocument, DesignNode, InstanceNode } from './types.js';

/** The definition layer `path` names under `component`, if there is one. */
export type PathResolver = (component: string, path: string) => DesignNode | undefined;

/** Lists each definition once, however many paths are resolved against it. */
export function createPathResolver(doc: DesignDocument): PathResolver {
  const insides = new Map<string, Set<string>>();
  const inside = (component: string) => {
    let found = insides.get(component);
    if (!found) {
      found = new Set(subtreeIds(doc, component).slice(1));
      insides.set(component, found);
    }
    return found;
  };
  return (component, path) => {
    const segments = path.split('/');
    if (segments.length > DESIGN_LIMITS.expandedDepth) return undefined;
    let definition = component;
    for (let i = 0; i < segments.length; i += 1) {
      const id = segments[i] as string;
      if (nodeOf(doc, definition)?.type !== 'component' || !inside(definition).has(id))
        return undefined;
      const node = nodeOf(doc, id) as DesignNode;
      if (i === segments.length - 1) return node;
      if (node.type !== 'instance') return undefined;
      definition = (node as InstanceNode).component;
    }
    return undefined;
  };
}
