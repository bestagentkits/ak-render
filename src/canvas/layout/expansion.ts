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
  /**
   * What instances that hold themselves may cost, together: they are the only
   * layers counted more than once. A layer without one never draws on this.
   */
  let loopWork = DESIGN_LIMITS.expandedNodes * 2;
  /** The layers counted for the top-level layer in hand, and whether it loops. */
  let call = { visits: 0, loops: false, cut: false };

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
    call.visits += 1;
    // Every visit is a layer drawn, so this many is past the limit.
    if (call.visits > DESIGN_LIMITS.expandedNodes) {
      call.cut = true;
      return undefined;
    }

    let ids = childIds(node);
    let entered: string | undefined;
    const own = { seen: false };
    if (node.type === 'instance') {
      const component = node.component as string;
      if (used.has(component)) {
        own.seen = true;
        call.loops = true;
        if (loopWork <= 0) {
          loop.seen = true;
          return undefined;
        }
      } else {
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
      // A count cut short says nothing about how deep this layer goes.
      if (!own.seen && !call.cut) deeper.set(id, room + 1);
      return undefined;
    }
    const size = { layers, depth };
    if (!own.seen) known.set(id, size);
    return size;
  };

  return (id) => {
    call = { visits: 0, loops: false, cut: false };
    const fits = measure(id, new Set(), 1, { seen: false }) !== undefined;
    if (call.loops) loopWork -= call.visits;
    return fits;
  };
}
