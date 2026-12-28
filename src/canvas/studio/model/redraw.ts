/** Only reuse a root whose complete, immutable source subtree is still shared.
 * A definition edit can change an instance by reference. Asset-backed fonts
 * and token modes can also change the result without touching a layer.
 */
import { childIds } from '../../../design/tree.js';
import type { DesignDocument } from '../../../design/types.js';

export function sameTree(
  before: DesignDocument | undefined,
  after: DesignDocument,
  root: string,
): boolean {
  if (
    !before ||
    before.assets ||
    after.assets ||
    before.tokens !== after.tokens ||
    before.mode !== after.mode ||
    before.libraries !== after.libraries
  )
    return false;
  const pending = [root];
  while (pending.length) {
    const key = pending.pop() as string;
    const node = after.nodes[key];
    if (!node || node !== before.nodes[key] || node.type === 'instance') return false;
    for (const child of childIds(node)) pending.push(child);
  }
  return true;
}
