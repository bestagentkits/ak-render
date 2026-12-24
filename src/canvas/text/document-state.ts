/**
 * Edit states made from a design: with the locks in force on the layer, and
 * again after the document changed under an editor.
 */
import { effectiveLocks } from '../../design/commands/locks.js';
import type { ApplyOptions, DesignSession } from '../../design/commands/session.js';
import type { DesignDocument, TextNode } from '../../design/types.js';
import { graphemeBoundaries, snapOffset } from '../../graphemes.js';
import { jsonEqual } from '../../spec/json-patch.js';
import {
  compositionEnd,
  createEditState,
  type EditState,
  editCommand,
  endBurst,
  gestureOf,
  setSelection,
} from './editing.js';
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
    composition: {
      ...composition,
      start: at,
      before: { text: fresh.text, runs: fresh.runs, end: stop, pending: before.pending },
    },
  };
}

const same = (a: Pick<EditState, 'text' | 'runs'>, b: Pick<EditState, 'text' | 'runs'>) =>
  a.text === b.text && jsonEqual(a.runs, b.runs);

/**
 * The state read again from the document. Use it after any change the editor did
 * not make: an outside edit, undo, redo or restore. When the layer still holds
 * what the state does, the state goes on as it was. Otherwise it takes the new
 * text, keeps the selection as far as that allows, and the next edit is a new
 * undo step. A composition stays open, its preedit set into the fresh text.
 * Undefined when the layer is gone.
 */
export function rebaseEditState(state: EditState, doc: DesignDocument): EditState | undefined {
  const fresh = editStateFor(doc, state.nodeId, { session: state.session });
  if (!fresh) return undefined;
  if (same(fresh, state.composition?.before ?? state))
    return { ...state, styleLocked: fresh.styleLocked, contentLocked: fresh.contentLocked };
  const burst = state.burst + 1;
  if (state.composition) return { ...recompose(state, fresh), burst };
  const clamp = (offset: number) => Math.min(offset, fresh.text.length);
  return {
    ...setSelection(fresh, clamp(state.anchor), clamp(state.focus)),
    burst,
  };
}

/**
 * Stores what an editing call made of `before`, and returns the state to go on
 * with. The whole contract of a host:
 *
 * 1. Open a layer with `editStateFor(session.document, id)`.
 * 2. On each input event, `state = storeEdit(session, state, op(state))`, and
 *    reset a plain field whose value differs from `state.text`.
 * 3. After any other change of the document (an outside edit, undo, redo or
 *    restore), call `rebaseEditState`, and close the editor on undefined.
 * 4. Nothing on blur, save or autosave. `endBurst` is optional and only makes
 *    the next typing a new undo step.
 *
 * When the layer no longer holds what `before` does, or the session refuses the
 * edit, nothing is stored and the state returned is the document's, with
 * `refused` saying so. A composition that `after` has ended is dropped with it,
 * and the next edit starts afresh: it takes no style or link from the refused
 * one. Undefined when the layer is gone.
 */
export function storeEdit(
  session: DesignSession,
  before: EditState,
  after: EditState,
  options: Pick<ApplyOptions, 'allowLockChanges' | 'label'> = {},
): EditState | undefined {
  const refused = (reason: EditState['refused']) => {
    // The input method is done once `after` is: nothing would close it again.
    const kept = after.composition ? before : compositionEnd(before, '');
    const fresh = rebaseEditState(kept, session.document);
    return fresh && { ...endBurst(fresh), pending: undefined, refused: reason };
  };
  const layer = editStateFor(session.document, before.nodeId);
  if (!layer || !same(layer, before.composition?.before ?? before)) return refused('conflict');
  const command = editCommand(after.nodeId, after);
  if (!command || same(layer, after)) return after;
  const result = session.apply([command], {
    ...options,
    gesture: gestureOf(after),
    ...(after.joins === undefined ? {} : { joins: gestureOf(after, after.joins) }),
  });
  if (result.ok) return after;
  if (result.code !== 'LOCKED') return refused('conflict');
  const aspect = result.locked?.[0]?.aspect;
  return refused(aspect === 'content' ? 'content-locked' : 'style-locked');
}
