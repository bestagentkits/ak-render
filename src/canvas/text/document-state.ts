/**
 * Edit states made from a design: with the locks in force on the layer, and
 * again after the document changed under an editor.
 */
import { effectiveLocks } from '../../design/commands/locks.js';
import type { DesignDocument, TextNode } from '../../design/types.js';
import { createEditState, type EditState, setSelection } from './editing.js';

/** A state for one text layer, or undefined when there is no such text layer. */
export function editStateFor(
  doc: DesignDocument,
  nodeId: string,
  options: { session?: string } = {},
): EditState | undefined {
  const node = doc.nodes[nodeId];
  if (node?.type !== 'text') return undefined;
  const locks = effectiveLocks(doc, nodeId);
  return createEditState(node as TextNode, {
    ...options,
    styleLocked: locks.includes('style'),
    contentLocked: locks.includes('content'),
  });
}

/**
 * The state read again from the document, keeping the selection as far as the
 * new text allows. Use it after `REVISION_CONFLICT`, undo or any outside edit.
 * The next edit is a new undo step. Undefined when the layer is gone.
 */
export function rebaseEditState(state: EditState, doc: DesignDocument): EditState | undefined {
  const fresh = editStateFor(doc, state.nodeId, { session: state.session });
  if (!fresh) return undefined;
  const clamp = (offset: number) => Math.min(offset, fresh.text.length);
  return {
    ...setSelection(fresh, clamp(state.anchor), clamp(state.focus)),
    burst: state.burst + 1,
  };
}
