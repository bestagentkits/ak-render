/**
 * The model behind inline editing, as pure functions of an immutable state. A
 * DOM editor turns key, IME and clipboard events into these calls and writes the
 * result back with one `set` command per gesture.
 *
 * While an input method composes, the state holds the preedit text and the
 * editor must send no command: `editCommand` returns undefined until it ends.
 */
import type { Command } from '../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import type { TextRun, TextStyle } from '../../design/types.js';
import { boundaryIndex, graphemeBoundaries, snapOffset } from './graphemes.js';
import { applyStyle, replaceRange, type StyledText, type StylePatch, styleAt } from './runs.js';

export type EditKind = 'type' | 'delete' | 'paste' | 'style';

export interface EditState extends StyledText {
  anchor: number;
  focus: number;
  /** Style chosen with nothing selected, for the next typed text. */
  pending?: TextStyle | undefined;
  composition?:
    | {
        start: number;
        length: number;
        style: TextStyle;
        /** What the composition replaced, restored when its commit is refused. */
        before: StyledText & { end: number };
      }
    | undefined;
  /** Edits sharing a number are one undo step. */
  burst: number;
  lastKind?: EditKind | undefined;
  /** Why the last call changed nothing. */
  refused?: 'too-long' | 'too-many-runs' | undefined;
}

export function createEditState(block: {
  text: string;
  runs?: readonly TextRun[] | undefined;
}): EditState {
  const at = block.text.length;
  return { text: block.text, runs: [...(block.runs ?? [])], anchor: at, focus: at, burst: 0 };
}

export const selectionOf = (state: EditState): [number, number] =>
  state.anchor <= state.focus ? [state.anchor, state.focus] : [state.focus, state.anchor];

/** Moves the selection to grapheme boundaries and ends the typing burst. */
export function setSelection(state: EditState, anchor: number, focus = anchor): EditState {
  if (state.composition) return state;
  const bounds = graphemeBoundaries(state.text);
  const forward = focus > anchor;
  return {
    ...state,
    anchor: snapOffset(bounds, anchor, !forward && anchor !== focus),
    focus: snapOffset(bounds, focus, forward),
    pending: undefined,
    lastKind: undefined,
  };
}

/** The gesture key the session groups this state's edit under. */
export const gestureOf = (state: EditState): string => `text-${state.burst}`;

function commit(
  state: EditState,
  next: StyledText,
  caret: number,
  kind: EditKind,
  newBurst = false,
): EditState {
  if (next.text.length > DESIGN_LIMITS.stringLength) return { ...state, refused: 'too-long' };
  if (next.runs.length > DESIGN_LIMITS.runs) return { ...state, refused: 'too-many-runs' };
  // Inserted text can join its neighbour into one cluster; never stop inside it.
  const at = snapOffset(graphemeBoundaries(next.text), caret, true);
  const burst = newBurst || state.lastKind !== kind ? state.burst + 1 : state.burst;
  return {
    ...state,
    ...next,
    anchor: at,
    focus: at,
    burst,
    lastKind: kind,
    pending: undefined,
    refused: undefined,
  };
}

function insert(state: EditState, data: string, kind: EditKind): EditState {
  if (state.composition) return state;
  const [start, end] = selectionOf(state);
  if (data === '' && start === end) return state;
  const next = replaceRange(state, start, end, data, state.pending);
  const newBurst = kind === 'paste' || /[\n\r\u2028\u2029]/.test(data) || start !== end;
  return commit(state, next, start + data.length, kind, newBurst);
}

export const insertText = (state: EditState, data: string): EditState =>
  insert(state, data, 'type');

export const insertStyled = (state: EditState, value: StyledText): EditState => {
  if (state.composition) return state;
  const [start, end] = selectionOf(state);
  let next = replaceRange(state, start, end, value.text, {});
  for (const run of value.runs)
    next = applyStyle(next, start + run.start, start + run.end, run.textStyle);
  return commit(state, next, start + value.text.length, 'paste', true);
};

export const pasteText = (state: EditState, data: string): EditState =>
  insert(state, data, 'paste');

/** The input method or spelling correction replaces a range with other text. */
export function replaceText(state: EditState, start: number, end: number, data: string): EditState {
  if (state.composition) return state;
  return commit(state, replaceRange(state, start, end, data), start + data.length, 'type');
}

function wordEdge(state: EditState, bounds: number[], index: number, step: -1 | 1): number {
  const space = (i: number): boolean =>
    /^\s+$/.test(state.text.slice(bounds[i], bounds[i + 1] as number));
  let at = index;
  const cluster = () => (step < 0 ? at - 1 : at);
  while (bounds[at + step] !== undefined && space(cluster())) at += step;
  while (bounds[at + step] !== undefined && !space(cluster())) at += step;
  return bounds[at] as number;
}

function erase(state: EditState, step: -1 | 1, unit: 'grapheme' | 'word'): EditState {
  if (state.composition) return state;
  let [start, end] = selectionOf(state);
  if (start === end) {
    const bounds = graphemeBoundaries(state.text);
    const index = boundaryIndex(bounds, start);
    const other =
      unit === 'word'
        ? wordEdge(state, bounds, index, step)
        : (bounds[index + step] ?? bounds[index] ?? start);
    [start, end] = step < 0 ? [other, start] : [start, other];
    if (start === end) return state;
  }
  return commit(state, replaceRange(state, start, end, ''), start, 'delete');
}

export const deleteBackward = (state: EditState, unit: 'grapheme' | 'word' = 'grapheme') =>
  erase(state, -1, unit);
export const deleteForward = (state: EditState, unit: 'grapheme' | 'word' = 'grapheme') =>
  erase(state, 1, unit);

/** Restyles the selection, or remembers the style for the next typed text. */
export function setStyle(state: EditState, patch: StylePatch): EditState {
  if (state.composition) return state;
  const [start, end] = selectionOf(state);
  if (start === end) {
    const merged: Record<string, unknown> = {
      ...(state.pending ?? styleAt(state.runs, Math.max(0, start - 1))),
      ...patch,
    };
    for (const [key, entry] of Object.entries(merged)) if (entry === null) delete merged[key];
    return { ...state, pending: merged as TextStyle };
  }
  const next = applyStyle(state, start, end, patch);
  const done = commit(state, next, end, 'style', true);
  return done.refused ? done : { ...done, anchor: state.anchor, focus: state.focus };
}

export function compositionStart(state: EditState): EditState {
  if (state.composition) return state;
  const [start, end] = selectionOf(state);
  const style =
    state.pending ?? styleAt(state.runs, start < end || start === 0 ? start : start - 1);
  const cleared = end > start ? replaceRange(state, start, end, '') : state;
  return {
    ...state,
    text: cleared.text,
    runs: cleared.runs,
    anchor: start,
    focus: start,
    // Composing over a selection is its own undo step; plain typing continues.
    burst: end > start || state.lastKind !== 'type' ? state.burst + 1 : state.burst,
    lastKind: 'type',
    pending: undefined,
    composition: {
      start,
      length: 0,
      style,
      before: { text: state.text, runs: state.runs, end },
    },
  };
}

/** The preedit string changed; it is replaced whole, as input methods report it. */
export function compositionUpdate(state: EditState, data: string): EditState {
  const composing = state.composition ? state : compositionStart(state);
  const { start, length, style } = composing.composition as NonNullable<EditState['composition']>;
  const next = replaceRange(composing, start, start + length, data, style);
  return {
    ...composing,
    ...next,
    anchor: start + data.length,
    focus: start + data.length,
    composition: {
      ...(composing.composition as NonNullable<EditState['composition']>),
      length: data.length,
    },
  };
}

/** The input method committed `data`; an empty string means it was cancelled. */
export function compositionEnd(state: EditState, data: string): EditState {
  if (!state.composition) return state;
  const done = compositionUpdate(state, data);
  const { start, before } = done.composition as NonNullable<EditState['composition']>;
  // A refused commit puts back what was there, the replaced selection included.
  if (done.text.length > DESIGN_LIMITS.stringLength)
    return {
      ...done,
      text: before.text,
      runs: before.runs,
      anchor: start,
      focus: before.end,
      composition: undefined,
      refused: 'too-long',
    };
  const at = snapOffset(graphemeBoundaries(done.text), done.focus, true);
  return { ...done, anchor: at, focus: at, composition: undefined, refused: undefined };
}

/**
 * Takes the value of a plain text field that owns its own input, as the smallest
 * single replacement. It covers any input method, including ones that delete and
 * retype instead of composing.
 */
export function syncText(state: EditState, value: string, caret = value.length): EditState {
  if (state.composition || value === state.text) return state;
  const before = state.text;
  const limit = Math.min(before.length, value.length);
  // The caret sits right after what was typed, which places repeated letters.
  const delta = value.length - before.length;
  let start = 0;
  const maxStart = Math.min(limit, Math.max(0, caret - Math.max(0, delta)));
  while (start < maxStart && before[start] === value[start]) start += 1;
  let tail = 0;
  while (
    tail < limit - start &&
    before[before.length - 1 - tail] === value[value.length - 1 - tail]
  )
    tail += 1;
  const data = value.slice(start, value.length - tail);
  const next = replaceRange(state, start, before.length - tail, data);
  return commit(state, next, caret, data ? 'type' : 'delete');
}

/** The command that stores the state, or undefined while composing. */
export function editCommand(nodeId: string, state: EditState): Command | undefined {
  if (state.composition) return undefined;
  return {
    type: 'set',
    id: nodeId,
    props: { text: state.text, runs: state.runs.length ? state.runs : null },
  };
}
