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
import { isSafeHref, linkSpans } from '../../design/run-links.js';
import { keepsStyles } from '../../design/style-survival.js';
import type { TextRun, TextStyle } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { boundaryIndex, graphemeBoundaries, snapOffset } from './graphemes.js';
import {
  applyLink,
  applyStyle,
  insertRuns,
  linkFor,
  normalizeRuns,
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

interface Linking {
  end: number;
  href: string;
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
        href: string | null;
        /** Whether typing after the commit goes on replacing a linked selection. */
        replacing: boolean;
        /** What the composition replaced, restored when its commit is refused. */
        before: StyledText & { end: number; pending: TextStyle | undefined };
      }
    | undefined;
  /** Edits sharing a number are one undo step. */
  burst: number;
  lastKind?: EditKind | undefined;
  /** Typing at `end` is still replacing a selection that was linked. */
  linking?: Linking | undefined;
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
  return {
    ...state,
    anchor: snapOffset(bounds, anchor, !forward && anchor !== focus),
    focus: snapOffset(bounds, focus, forward),
    pending: undefined,
    lastKind: undefined,
    linking: undefined,
  };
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
  const links = (value: StyledText) =>
    canonicalStringify(linkSpans(value.runs) as unknown as JsonValue);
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
  href?: string,
): EditState {
  if (next.text.length > DESIGN_LIMITS.stringLength) return { ...state, refused: 'too-long' };
  const bounds = graphemeBoundaries(next.text);
  const value = { text: next.text, runs: wholeClusters(next, bounds) };
  const refused = refusal(state, state, value);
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
    linking: href === undefined ? undefined : { end: at, href },
    pending: undefined,
    refused: undefined,
  };
}

/**
 * The link of text typed over `[start, end)`, and whether the typing that follows
 * belongs to the same replacement, as the rest of a retyped label does.
 */
function linkAt(state: EditState, start: number, end: number) {
  const { linking } = state;
  const continued =
    start === end && state.lastKind === 'type' && linking?.end === start ? linking.href : undefined;
  const href = continued ?? linkFor(state.runs, start, end);
  return { href, replacing: href !== undefined && (start < end || continued !== undefined) };
}

function insert(state: EditState, data: string, kind: EditKind): EditState {
  if (state.composition) return state;
  const [start, end] = selectionOf(state);
  if (data === '' && start === end) return state;
  const link = kind === 'type' ? linkAt(state, start, end) : { href: undefined, replacing: false };
  const href = kind === 'type' ? (link.href ?? null) : undefined;
  const next = replaceRange(state, start, end, data, state.pending, href);
  const newBurst = kind === 'paste' || /[\n\r\u2028\u2029]/.test(data) || start !== end;
  const typing = data && link.replacing ? link.href : undefined;
  return commit(state, next, start + data.length, kind, newBurst, typing);
}

export const insertText = (state: EditState, data: string): EditState =>
  insert(state, data, 'type');

export const insertStyled = (state: EditState, value: StyledText): EditState => {
  if (state.composition) return state;
  const [start, end] = selectionOf(state);
  // Under a style lock pasted text takes the style typing there would, links kept.
  const style = styleAt(state.runs, start < end || start === 0 ? start : start - 1);
  const pasted = state.styleLocked
    ? {
        text: value.text,
        runs: [{ start: 0, end: value.text.length, textStyle: style }],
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
  return commit(state, replaceRange(state, from, to, data), from + data.length, 'type');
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
  return commit(state, replaceRange(state, start, end, ''), start, 'delete');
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
  const style =
    state.pending ?? styleAt(state.runs, start < end || start === 0 ? start : start - 1);
  const link = linkAt(state, start, end);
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
    linking: undefined,
    pending: undefined,
    composition: {
      start,
      length: 0,
      style,
      href: link.href ?? null,
      replacing: link.replacing,
      before: { text: state.text, runs: state.runs, end, pending: state.pending },
    },
  };
}

/** The preedit string changed; it is replaced whole, as input methods report it. */
export function compositionUpdate(state: EditState, data: string): EditState {
  const composing = state.composition ? state : compositionStart(state);
  const { start, length, style, href } = composing.composition as NonNullable<
    EditState['composition']
  >;
  const next = replaceRange(composing, start, start + length, data, style, href);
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
  const { start, before, href, replacing } = done.composition as NonNullable<
    EditState['composition']
  >;
  const bounds = graphemeBoundaries(done.text);
  const runs = wholeClusters(done, bounds);
  const refused = refusal(state, before, { text: done.text, runs });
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
    linking: data && replacing && href !== null ? { end: at, href } : undefined,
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
  const link = linkAt(state, start, end);
  const next = replaceRange(
    state,
    start,
    end,
    data,
    data ? state.pending : undefined,
    link.href ?? null,
  );
  // The same undo grouping as typing through `insertText`.
  const overSelection = data !== '' && state.anchor !== state.focus;
  const newBurst = overSelection || /[\n\r\u2028\u2029]/.test(data);
  const typing = data && link.replacing ? link.href : undefined;
  return commit(state, next, caret, data ? 'type' : 'delete', newBurst, typing);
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
