/**
 * Which top-level layers can be expanded at all. `expandNode` only finds out by
 * doing the work, so once one has failed this counts what the others would
 * draw, each layer once.
 */
import { DESIGN_LIMITS } from '../../design/limits.js';
import { childIds, nodeOf } from '../../design/tree.js';
import type { DesignDocument } from '../../design/types.js';

interface Size {
  layers: number;
  depth: number;
}

/** Whether expanding a layer of `doc` stays within the limits of `expandNode`. */
export function expansionCheck(doc: DesignDocument): (id: string) => boolean {
  const known = new Map<string, Size>();
  /** A depth a layer is known to reach at least, where counting stopped early. */
  const deeper = new Map<string, number>();
  /** Only instances that hold themselves are counted more than once. */
  let visits = DESIGN_LIMITS.expandedNodes * 2;

  const measure = (
    id: string,
    used: Set<string>,
    level: number,
    loop: { seen: boolean },
  ): Size | undefined => {
    const room = DESIGN_LIMITS.expandedDepth - level + 1;
    const counted = known.get(id);
    if (counted) return counted.depth <= room ? counted : undefined;
    if (room < 1 || (deeper.get(id) ?? 0) > room) return undefined;
    const node = nodeOf(doc, id);
    if (!node) return { layers: 0, depth: 0 };
    visits -= 1;
    if (visits < 0) return undefined;

    let ids = childIds(node);
    let entered: string | undefined;
    const own = { seen: false };
    if (node.type === 'instance') {
      const component = node.component as string;
      if (used.has(component)) own.seen = true;
      else {
        const definition = nodeOf(doc, component);
        ids = definition ? childIds(definition) : [];
        entered = component;
        used.add(component);
      }
    }
    let layers = 1;
    let depth = 1;
    let fits = true;
    for (const child of ids) {
      const size = measure(child, used, level + 1, own);
      if (size) {
        layers += size.layers;
        depth = Math.max(depth, size.depth + 1);
      }
      if (!size || layers > DESIGN_LIMITS.expandedNodes) {
        fits = false;
        break;
      }
    }
    if (entered !== undefined) used.delete(entered);
    // What was counted around a loop depends on where the loop was entered.
    if (own.seen) loop.seen = true;
    if (!fits) {
      if (!own.seen) deeper.set(id, room + 1);
      return undefined;
    }
    const size = { layers, depth };
    if (!own.seen) known.set(id, size);
    return size;
  };

  return (id) => measure(id, new Set(), 1, { seen: false }) !== undefined;
}
