import type { DesignNode } from '../../../design/types.js';
import { pathBounds } from '../../vector/path.js';
import type { Subpath } from '../../vector/types.js';

/**
 * The sides a box may not be given, because a size would open a box that what
 * is in it cannot follow: a flat side of a group, which is as large as its
 * layers, or of a path whose drawing has no extent there.
 */
export function flatSides(
  node: DesignNode | undefined,
  box: { width: number; height: number },
): { width?: boolean; height?: boolean } {
  if (node?.type === 'group') return { width: box.width === 0, height: box.height === 0 };
  if (node?.type !== 'path') return {};
  const drawn = pathBounds(node.subpaths as Subpath[]);
  return {
    width: box.width === 0 && !drawn?.width,
    height: box.height === 0 && !drawn?.height,
  };
}
