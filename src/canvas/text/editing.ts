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
import { isSafeHref, linkSpans, wholeRuns } from '../../design/run-links.js';
import { keepsStyles } from '../../design/style-survival.js';
import type { TextRun, TextStyle } from '../../design/types.js';
import { boundaryIndex, graphemeBoundaries, snapOffset } from '../../graphemes.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import {
  applyLink,
  applyStyle,
  attributesAt,
  insertRuns,
  linkFor,
  normalizeRuns,
  type RunExtra,
  replaceRange,
  type StyledText,
  type StylePatch,
  styleAt,
} from './runs.js';
import { wordEdge } from './words.js';

export type EditKind = 'type' | 'delete' | 'paste' | 'style' | 'link';

export type Refusal =
  | 'too-long'
  | 'too-many-runs'
  | 'style-locked'
  | 'content-locked'
  | 'invalid-range'
  | 'unsafe-link'
  | 'nothing-to-link';

/**
 * What the current typing burst has put in place of the text it started on: one
 * continuous replacement, however the input method deletes and retypes in it.
 */
interface Typed {
  start: number;
  end: number;
  style: TextStyle;
  extra: RunExtra;
  href: string | null;
}

export interface EditState extends StyledText {
  /** The layer being edited; empty when the block had no id. */
  nodeId: string;
  /** Tells the gestures of one editing session from those of any other. */
  session: string;
  /** The layer's style is locked: edits that would restyle are refused. */
  styleLocked?: boolean | undefined;
  /** The layer's content is locked: text and links stay as they are. */
  contentLocked?: boolean | undefined;
  anchor: number;
  focus: number;
  /** Style chosen with nothing selected, for the next typed text. */
  pending?: TextStyle | undefined;
  composition?:
    | {
        start: number;
        length: number;
        style: TextStyle;
        extra: RunExtra;
        href: string | null;
        /** The burst this composition continues, if it continues one. */
        typed: Typed | undefined;
        /** What the composition replaced, restored when its commit is refused. */
        before: StyledText & { end: number; pending: TextStyle | undefined };
      }
    | undefined;
  /** Edits sharing a number are one undo step. */
  burst: number;
  lastKind?: EditKind | undefined;
  typed?: Typed | undefined;
  /**
   * The value last handed to the design, while what the burst typed is being
   * taken back. Typing that follows makes it a correction; a burst that ends
   * first makes it a deletion.
   */
  held?: StyledText | undefined;
  /** The control being dragged by the last style change. */
  styleGesture?: string | undefined;
  /** Why the last call changed nothing. */
  refused?: Refusal | undefined;
}

/** Sessions made in this process, for callers that supply no token. */
let sessions = 0;

export function createEditState(
  block: { id?: string; text: string; runs?: readonly TextRun[] | undefined },
  options: { session?: string; styleLocked?: boolean; contentLocked?: boolean } = {},
): EditState {
  const at = block.text.length;
  return {
    nodeId: block.id ?? '',
    session: options.session ?? String(++sessions),
    ...(options.styleLocked ? { styleLocked: true } : {}),
    ...(options.contentLocked ? { contentLocked: true } : {}),
    text: block.text,
    runs: [...(block.runs ?? [])],
    anchor: at,
    focus: at,
    burst: 0,
  };
}

export const selectionOf = (state: EditState): [number, number] =>
  state.anchor <= state.focus ? [state.anchor, state.focus] : [state.focus, state.anchor];

/** Moves the selection to grapheme boundaries and ends the typing burst. */
export function setSelection(state: EditState, anchor: number, focus = anchor): EditState {
  if (state.composition) return state;
  const bounds = graphemeBoundaries(state.text);
  const forward = focus > anchor;
  const next = {
    anchor: snapOffset(bounds, anchor, !forward && anchor !== focus),
    focus: snapOffset(bounds, focus, forward),
  };
  if (next.anchor === state.anchor && next.focus === state.focus) return state;
  return { ...endBurst(state), ...next, pending: undefined };
}

/**
 * Ends the typing burst where the caret is, as leaving the field does. What was
 * taken back with nothing typed after it was deleted: it is then the editor's to
 * store, as a step of its own, so that undo brings the text back.
 */
export function endBurst(state: EditState): EditState {
  if (state.composition) return state;
  const burst = state.held ? state.burst + 1 : state.burst;
  return { ...state, burst, lastKind: undefined, typed: undefined, held: undefined };
}

/** The gesture key the session groups this state's edit under. */
export const gestureOf = (state: EditState): string =>
  `text-${state.nodeId}-${state.session}-${state.burst}`;

/**
 * Moves run edges inside a character to its end: a character has the style of
 * its first code unit, so this is what was already drawn.
 */
function wholeClusters(value: StyledText, bounds: number[]): TextRun[] {
  const edge = (offset: number) => snapOffset(bounds, offset, true);
  return normalizeRuns(
    value.text,
    value.runs.map((run) => ({ ...run, start: edge(run.start), end: edge(run.end) })),
  );
}

/** Why `next` may not replace `before`, or undefined when it may. */
function refusal(state: EditState, before: StyledText, next: StyledText): Refusal | undefined {
  if (next.text.length > DESIGN_LIMITS.stringLength) return 'too-long';
  if (next.runs.length > DESIGN_LIMITS.runs) return 'too-many-runs';
  const links = ({ text, runs }: StyledText) =>
    canonicalStringify(linkSpans(wholeRuns(text, runs)) as unknown as JsonValue);
  if (state.contentLocked && (next.text !== before.text || links(next) !== links(before)))
    return 'content-locked';
  // The rule the design's style lock applies.
  if (state.styleLocked && !keepsStyles(before, next)) return 'style-locked';
  return undefined;
}

function commit(
  state: EditState,
  next: StyledText,
  caret: number,
  kind: EditKind,
  newBurst = false,
  typed?: Typed,
): EditState {
  if (next.text.length > DESIGN_LIMITS.stringLength) return { ...state, refused: 'too-long' };
  const bounds = graphemeBoundaries(next.text);
  const value = { text: next.text, runs: wholeClusters(next, bounds) };
  const refused = refusal(state, state.held ?? state, value);
  if (refused) return { ...state, refused };
  // Inserted text can join its neighbour into one cluster; never stop inside it.
  const at = snapOffset(bounds, caret, true);
  const burst = newBurst || state.lastKind !== kind ? state.burst + 1 : state.burst;
  return {
    ...state,
    ...value,
    anchor: at,
    focus: at,
    burst,
    lastKind: kind,
    typed,
    held: undefined,
    pending: undefined,
    refused: undefined,
  };
}

/** The burst's record, when `[start, end)` is an edit of what it has typed. */
function typedAt(state: EditState, start: number, end: number): Typed | undefined {
  const { typed } = state;
  if (state.lastKind !== 'type' || !typed) return undefined;
  const inside = start < end ? typed.start <= start && end <= typed.end : start === typed.end;
  return inside ? typed : undefined;
}

/** What text typed over `[start, end)` looks like and links to. */
function typingAt(state: EditState, start: number, end: number) {
  const typed = typedAt(state, start, end);
  const source = attributesAt(state.runs, start, end);
  return {
    typed,
    style: state.pending ?? typed?.style ?? source.textStyle,
    extra: typed?.extra ?? source.extra,
    href: typed ? typed.href : (linkFor(state.runs, start, end) ?? null),
  };
}

/** Puts typed `data` in place of `[start, end)`, as part of the burst if it is one. */
function typeOver(
  state: EditState,
  start: number,
  end: number,
  data: string,
  caret: number,
  newBurst: boolean,
): EditState {
  const { typed, style, extra, href } = typingAt(state, start, end);
  const next = replaceRange(state, start, end, data, style, href, extra);
  const from = typed && !newBurst ? typed.start : start;
  const to = typed && !newBurst ? typed.end + data.length - (end - start) : start + data.length;
  const record = { start: from, end: to, style, extra, href };
  return commit(state, next, caret, 'type', newBurst, record);
}

/**
 * Removes `[start, end)`. Taking back what the current burst typed, from its end,
 * stays part of the burst, which is how an input method deletes and retypes, and
 * is not stored until something follows. Any other deletion is deliberate and is
 * a step of its own, as is a run of take-backs that reaches from one word into
 * another.
 */
function remove(state: EditState, start: number, end: number, unit = 'grapheme'): EditState {
  const next = replaceRange(state, start, end, '');
  const typed = unit === 'grapheme' ? typedAt(state, start, end) : undefined;
  if (!typed || end !== typed.end) return commit(state, next, start, 'delete');
  const held = state.held ?? { text: state.text, runs: state.runs };
  // Everything the run has taken: it ends where the caret was when it began.
  const gone = held.text.slice(start, start + held.text.length - next.text.length);
  // The design still has the text the run began with, so the step holds all of it.
  if (/\S\s+\S/.test(gone)) return commit(state, next, start, 'delete', true);
  const done = commit({ ...state, held: undefined }, next, start, 'type', false, {
    ...typed,
    end: start,
  });
  if (done.refused) return { ...state, refused: done.refused };
  return { ...done, pending: state.pending, held };
}

/**
 * A field or a range lost `[start, end)` and gained nothing. One character may be
 * an input method taking it back; more than that is a deletion, and its own step.
 */
function cut(state: EditState, start: number, end: number, caret: number): EditState {
  const next = replaceRange(state, start, end, '');
  const bounds = graphemeBoundaries(state.text);
  if ((bounds[boundaryIndex(bounds, start) + 1] ?? end) < end) {
    const done = commit(state, next, caret, 'delete', true);
    return done.refused ? done : { ...done, lastKind: undefined };
  }
  const typed = typedAt(state, start, end);
  if (typed && end === typed.end && caret === start) return remove(state, start, end);
  return commit(state, next, caret, 'delete');
}

function insert(state: EditState, data: string, kind: 'type' | 'paste'): EditState {
  if (state.composition) return state;
  const [start, end] = selectionOf(state);
  if (data === '' && (kind === 'paste' || start === end)) return state;
  const caret = start + data.length;
  if (kind === 'paste') {
    const next = replaceRange(state, start, end, data, state.pending, undefined);
    return commit(state, next, caret, 'paste', true);
  }
  const newBurst = /[\n\r\u2028\u2029]/.test(data) || start !== end;
  return typeOver(state, start, end, data, caret, newBurst);
}

export const insertText = (state: EditState, data: string): EditState =>
  insert(state, data, 'type');

export const insertStyled = (state: EditState, value: StyledText): EditState => {
  if (state.composition) return state;
  const [start, end] = selectionOf(state);
  // Under a style lock pasted text takes the style typing there would, links kept.
  const { textStyle, extra } = attributesAt(state.runs, start, end);
  const pasted = state.styleLocked
    ? {
        text: value.text,
        runs: [{ ...extra, start: 0, end: value.text.length, textStyle }],
        links: linkSpans(value.runs),
      }
    : undefined;
  const given = pasted
    ? pasted.links.reduce<StyledText>(
        (done, link) => applyLink(done, link.start, link.end, link.href),
        pasted,
      )
    : value;
  // All pasted runs go in at once and are normalised once.
  const next = insertRuns(state, start, end, given);
  return commit(state, next, start + value.text.length, 'paste', true);
};

export const pasteText = (state: EditState, data: string): EditState =>
  insert(state, data, 'paste');

/**
 * The input method or spelling correction replaces a range with other text. The
 * ends may come in either order; a range outside the text is refused.
 */
export function replaceText(state: EditState, start: number, end: number, data: string): EditState {
  if (state.composition) return state;
  const valid = (n: number) => Number.isInteger(n) && n >= 0 && n <= state.text.length;
  if (!valid(start) || !valid(end)) return { ...state, refused: 'invalid-range' };
  const bounds = graphemeBoundaries(state.text);
  const from = snapOffset(bounds, Math.min(start, end), false);
  // An insertion point stays one; a range takes the whole characters it touches.
  const to = start === end ? from : snapOffset(bounds, Math.max(start, end), true);
  if (from === to && data === '') return state;
  if (data === '') return cut(state, from, to, from);
  // Text put in at the caret is typed there. A correction keeps the style of what
  // it corrects, and the one chosen for the next character stays chosen.
  const typing = from === to && from === state.focus;
  const given = typing ? state : { ...state, pending: undefined };
  const done = typeOver(given, from, to, data, from + data.length, false);
  if (done.refused) return { ...state, refused: done.refused };
  return !typing && to === state.focus ? { ...done, pending: state.pending } : done;
}

function erase(state: EditState, step: -1 | 1, unit: 'grapheme' | 'word'): EditState {
  if (state.composition) return state;
  let [start, end] = selectionOf(state);
  if (start === end) {
    const bounds = graphemeBoundaries(state.text);
    const index = boundaryIndex(bounds, start);
    const other =
      unit === 'word'
        ? wordEdge(state.text, bounds, index, step)
        : (bounds[index + step] ?? bounds[index] ?? start);
    [start, end] = step < 0 ? [other, start] : [start, other];
    if (start === end) return state;
  }
  return remove(state, start, end, step < 0 ? unit : 'forward');
}

export const deleteBackward = (state: EditState, unit: 'grapheme' | 'word' = 'grapheme') =>
  erase(state, -1, unit);
export const deleteForward = (state: EditState, unit: 'grapheme' | 'word' = 'grapheme') =>
  erase(state, 1, unit);

/**
 * Restyles the selection, or remembers the style for the next typed text.
 * Calls that share a `gesture`, as one dragged control does, are one undo step.
 */
export function setStyle(state: EditState, patch: StylePatch, gesture?: string): EditState {
  if (state.composition) return state;
  if (state.styleLocked) return { ...state, refused: 'style-locked' };
  const [start, end] = selectionOf(state);
  if (start === end) {
    const merged: Record<string, unknown> = {
      ...(state.pending ?? styleAt(state.runs, Math.max(0, start - 1))),
      ...patch,
    };
    for (const [key, entry] of Object.entries(merged)) if (entry === null) delete merged[key];
    return { ...state, pending: merged as TextStyle, refused: undefined };
  }
  const next = applyStyle(state, start, end, patch);
  const continued =
    gesture !== undefined && state.lastKind === 'style' && state.styleGesture === gesture;
  const done = commit(state, next, end, 'style', !continued);
  return done.refused
    ? done
    : { ...done, anchor: state.anchor, focus: state.focus, styleGesture: gesture };
}

/** Grapheme by grapheme, the range without the spaces at its ends. */
function trimmed(text: string, start: number, end: number): [number, number] {
  const bounds = graphemeBoundaries(text);
  const blank = (index: number) => /^\s+$/u.test(text.slice(bounds[index], bounds[index + 1]));
  let from = boundaryIndex(bounds, start);
  let to = boundaryIndex(bounds, end);
  while (from < to && blank(from)) from += 1;
  while (to > from && blank(to - 1)) to -= 1;
  return [bounds[from] ?? start, bounds[to] ?? end];
}

/**
 * Sets or changes the link of the selection, or of the whole link at the caret;
 * `null` removes it. A new link leaves out spaces at the ends of its range. One
 * call is one undo step.
 */
export function setLink(state: EditState, href: string | null): EditState {
  if (state.composition) return state;
  if (href !== null && !isSafeHref(href)) return { ...state, refused: 'unsafe-link' };
  if (state.contentLocked) return { ...state, refused: 'content-locked' };
  let [start, end] = selectionOf(state);
  if (start === end) {
    const spans = linkSpans(state.runs);
    const at = start;
    const found =
      spans.find((l) => l.start < at && at < l.end) ??
      spans.find((l) => l.end === at) ??
      spans.find((l) => l.start === at);
    if (!found) return { ...state, refused: 'nothing-to-link' };
    [start, end] = [found.start, found.end];
  }
  let next = applyLink(state, start, end, null);
  if (href !== null) {
    const [from, to] = trimmed(state.text, start, end);
    if (from >= to) return { ...state, refused: 'nothing-to-link' };
    next = applyLink(next, from, to, href);
  }
  const done = commit(state, next, end, 'link', true);
  return done.refused ? done : { ...done, anchor: state.anchor, focus: state.focus };
}

export function compositionStart(state: EditState): EditState {
  if (state.composition) return state;
  const [start, end] = selectionOf(state);
  const { typed, style, extra, href } = typingAt(state, start, end);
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
    typed: undefined,
    pending: undefined,
    composition: {
      start,
      length: 0,
      style,
      extra,
      href,
      typed: end > start ? undefined : typed,
      before: { text: state.text, runs: state.runs, end, pending: state.pending },
    },
  };
}

/** The preedit string changed; it is replaced whole, as input methods report it. */
export function compositionUpdate(state: EditState, data: string): EditState {
  const composing = state.composition ? state : compositionStart(state);
  const composition = composing.composition as NonNullable<EditState['composition']>;
  const { start, length, style, extra, href } = composition;
  const next = replaceRange(composing, start, start + length, data, style, href, extra);
  return {
    ...composing,
    ...next,
    anchor: start + data.length,
    focus: start + data.length,
    composition: { ...composition, length: data.length },
  };
}

/** The input method committed `data`; an empty string means it was cancelled. */
export function compositionEnd(state: EditState, data: string): EditState {
  if (!state.composition) return state;
  const done = compositionUpdate(state, data);
  const composition = done.composition as NonNullable<EditState['composition']>;
  const { start, before, style, extra, href, typed } = composition;
  const bounds = graphemeBoundaries(done.text);
  const runs = wholeClusters(done, bounds);
  const refused = refusal(state, state.held ?? before, { text: done.text, runs });
  // A refused commit puts back what was there, the replaced selection included.
  if (refused)
    return {
      ...done,
      text: before.text,
      runs: before.runs,
      anchor: start,
      focus: before.end,
      pending: before.pending,
      composition: undefined,
      refused,
    };
  const at = snapOffset(bounds, done.focus, true);
  return {
    ...done,
    runs,
    anchor: at,
    focus: at,
    typed: { start: typed?.start ?? start, end: start + data.length, style, extra, href },
    held: data === '' ? state.held : undefined,
    // A cancelled composition keeps the style chosen for the next text.
    pending: data === '' ? before.pending : undefined,
    composition: undefined,
    refused: undefined,
  };
}

/**
 * Takes the value of a plain text field that owns its own input, as the smallest
 * single replacement. It covers any input method, including ones that delete and
 * retype instead of composing.
 */
export function syncText(state: EditState, value: string, caret = value.length): EditState {
  if (state.composition || value === state.text) return state;
  const before = state.text;
  let [start, end] = selectionOf(state);
  // When the value is the selection typed over, that says what was replaced,
  // which the two texts alone may not: a link over the selection stays.
  const overSelected =
    start < end &&
    caret > start &&
    value.slice(0, start) === before.slice(0, start) &&
    value.slice(caret) === before.slice(end);
  if (!overSelected) {
    const limit = Math.min(before.length, value.length);
    // The caret sits right after what was typed, which places repeated letters.
    const delta = value.length - before.length;
    start = 0;
    const maxStart = Math.min(limit, Math.max(0, caret - Math.max(0, delta)));
    while (start < maxStart && before[start] === value[start]) start += 1;
    let tail = 0;
    while (
      tail < limit - start &&
      before[before.length - 1 - tail] === value[value.length - 1 - tail]
    )
      tail += 1;
    end = before.length - tail;
  }
  const data = value.slice(start, value.length - (before.length - end));
  if (data === '') return cut(state, start, end, caret);
  // The same undo grouping as typing through `insertText`.
  const newBurst = state.anchor !== state.focus || /[\n\r\u2028\u2029]/.test(data);
  return typeOver(state, start, end, data, caret, newBurst);
}

/**
 * The command that stores the state, or undefined while there is nothing to
 * store yet: during composition, and while a take-back may still be a correction.
 */
export function editCommand(nodeId: string, state: EditState): Command | undefined {
  if (state.composition || state.held) return undefined;
  return {
    type: 'set',
    id: nodeId,
    props: { text: state.text, runs: state.runs.length ? state.runs : null },
  };
}
