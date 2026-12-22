/**
 * Edit states made from a design: with the locks in force on the layer, and
 * again after the document changed under an editor.
 */
import { effectiveLocks } from '../../design/commands/locks.js';
import type { DesignDocument, TextNode } from '../../design/types.js';
import { graphemeBoundaries, snapOffset } from '../../graphemes.js';
import { createEditState, type EditState, setSelection } from './editing.js';
import { replaceRange } from './runs.js';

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
 * Where `[start, end)` of `before` lies in `after`, read as one change between
 * them. A range the change touched is not replaced: it collapses to a point.
 */
function carry(before: string, after: string, start: number, end: number): [number, number] {
  const short = Math.min(before.length, after.length);
  let head = 0;
  while (head < short && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < short - head && before[before.length - 1 - tail] === after[after.length - 1 - tail])
    tail += 1;
  const delta = after.length - before.length;
  if (end <= head) return [start, end];
  if (start >= before.length - tail) return [start + delta, end + delta];
  const at = start <= head ? start : after.length - tail;
  return [at, at];
}

/** The fresh state with the composition of `state` still open in it. */
function recompose(state: EditState, fresh: EditState): EditState {
  const composition = state.composition as NonNullable<EditState['composition']>;
  const { before, start, length, style, extra, href } = composition;
  const data = state.text.slice(start, start + length);
  const [from, to] = carry(before.text, fresh.text, start, before.end);
  const bounds = graphemeBoundaries(fresh.text);
  const at = snapOffset(bounds, from, false);
  const stop = from === to ? at : snapOffset(bounds, to, true);
  const next = replaceRange(fresh, at, stop, data, style, href, extra);
  return {
    ...fresh,
    ...next,
    anchor: at + data.length,
    focus: at + data.length,
    lastKind: 'type',
    composition: {
      ...composition,
      start: at,
      typed: undefined,
      before: { text: fresh.text, runs: fresh.runs, end: stop, pending: before.pending },
    },
  };
}

/**
 * The state read again from the document, keeping the selection as far as the
 * new text allows. Use it after `REVISION_CONFLICT`, undo or any outside edit.
 * The next edit is a new undo step. A composition stays open, its preedit set
 * into the fresh text. Undefined when the layer is gone.
 */
export function rebaseEditState(state: EditState, doc: DesignDocument): EditState | undefined {
  const fresh = editStateFor(doc, state.nodeId, { session: state.session });
  if (!fresh) return undefined;
  const burst = state.burst + 1;
  if (state.composition) return { ...recompose(state, fresh), burst };
  const clamp = (offset: number) => Math.min(offset, fresh.text.length);
  return {
    ...setSelection(fresh, clamp(state.anchor), clamp(state.focus)),
    burst,
  };
}
