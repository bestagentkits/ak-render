/**
 * An entry's headline answers to `<id>-title`, and so does the title of a digest
 * list. A block that an author may link to by that same id is never reached:
 * `#<id>-title` lands on the headline. Compose refuses such an id; a
 * hand-written spec is told here.
 */

import { type DiagnosticBag, pathKey } from '../diagnostics.js';
import type { IrNode } from '../ir.js';

/** The blocks a `#<id>` link is aimed at. */
const LINKED = new Set(['story', 'card', 'section']);

function takesTitleId(node: IrNode): boolean {
  if (node.type === 'story') return true;
  return (
    node.type === 'digest-list' && typeof node.props.title === 'string' && node.props.title !== ''
  );
}

export function checkHeadlineIds(
  nodes: readonly IrNode[],
  byId: ReadonlyMap<string, IrNode>,
  bag: DiagnosticBag,
): void {
  for (const node of nodes) {
    if (!takesTitleId(node)) continue;
    const id = `${node.id}-title`;
    const other = byId.get(id);
    if (other === undefined || !LINKED.has(other.type)) continue;
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: pathKey(other.path, 'id'),
      nodeId: other.id,
      message: `a link to #${id} lands on the headline of "${node.id}", not on this ${other.type}: give this ${other.type} another id`,
    });
  }
}
