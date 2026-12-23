import type { DesignNode } from '../../../design/types.js';
import { pathBounds } from '../../vector/path.js';
import type { Subpath } from '../../vector/types.js';

/**
 * The sides a path's box may not be given: where the drawing has no extent and
 * the box is flat, a size would open a box the drawing cannot follow.
 */
export function flatSides(
  node: DesignNode | undefined,
  box: { width: number; height: number },
): { width?: boolean; height?: boolean } {
  if (node?.type !== 'path') return {};
  const drawn = pathBounds(node.subpaths as Subpath[]);
  return {
    width: box.width === 0 && !drawn?.width,
    height: box.height === 0 && !drawn?.height,
  };
}
