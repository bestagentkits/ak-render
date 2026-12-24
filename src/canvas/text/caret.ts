/** Caret and selection geometry over a layout. Offsets move by grapheme cluster. */
import { boundaryIndex } from '../../graphemes.js';
import type { TextLayout, TextLine } from './types.js';
import { wordBoundary } from './words.js';

/** At a wrap, `upstream` is the end of the upper line, `downstream` the start of the lower. */
export type Affinity = 'upstream' | 'downstream';

export interface CaretPosition {
  line: number;
  x: number;
  top: number;
  height: number;
  baseline: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function lineOfOffset(
  layout: TextLayout,
  offset: number,
  affinity: Affinity = 'downstream',
): number {
  const lines = layout.lines;
  let found = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as TextLine;
    if (line.start > offset) break;
    if (affinity === 'upstream' && line.start === offset && lines[i - 1]?.breakKind === 'wrap')
      break;
    found = i;
  }
  return found;
}

/** x of the last stop at or before `offset` on a line. */
function xAt(line: TextLine, offset: number): number {
  let x = line.x;
  for (const stop of line.stops) {
    if (stop.offset > offset) break;
    x = stop.x;
  }
  return x;
}

export function caretAt(
  layout: TextLayout,
  offset: number,
  affinity: Affinity = 'downstream',
): CaretPosition {
  const index = lineOfOffset(layout, offset, affinity);
  const line = layout.lines[index] as TextLine;
  return {
    line: index,
    x: xAt(line, offset),
    top: line.top,
    height: line.height,
    baseline: line.baseline,
  };
}

/** The boundary nearest to `x` on one line. */
function nearest(line: TextLine, x: number): { offset: number; affinity: Affinity } {
  let best = line.stops[0] ?? { offset: line.start, x: line.x };
  for (const stop of line.stops) {
    if (stop.offset > line.contentEnd) break;
    if (Math.abs(stop.x - x) < Math.abs(best.x - x)) best = stop;
  }
  const wrapped = line.breakKind === 'wrap' && best.offset === line.end;
  return { offset: best.offset, affinity: wrapped ? 'upstream' : 'downstream' };
}

export function offsetAtPoint(
  layout: TextLayout,
  x: number,
  y: number,
): { offset: number; affinity: Affinity } {
  const lines = layout.lines;
  const line = lines.find((l) => y < l.top + l.height) ?? (lines.at(-1) as TextLine);
  return nearest(line, x);
}

/** One rectangle per line the range touches. A selected line break shows as a short tail. */
export function selectionRects(layout: TextLayout, from: number, to: number): Rect[] {
  const [start, end] = from <= to ? [from, to] : [to, from];
  const out: Rect[] = [];
  if (start === end) return out;
  for (const line of layout.lines) {
    if (end <= line.start || start >= line.end) continue;
    if (line.stops.some((stop) => stop.end !== undefined)) {
      out.push(...visualRects(line, start, end));
      continue;
    }
    const left = xAt(line, Math.max(start, line.start));
    let right = xAt(line, Math.min(end, line.contentEnd));
    if (line.breakKind === 'hard' && end > line.contentEnd) right += line.height / 4;
    if (right > left) out.push({ x: left, y: line.top, width: right - left, height: line.height });
  }
  return out;
}

/** A range that is one stretch of text may show as several stretches of a mixed line. */
function visualRects(line: TextLine, start: number, end: number): Rect[] {
  const spans = line.stops
    .filter((s) => s.end !== undefined && s.offset >= start && s.offset < end)
    .map((s) => [Math.min(s.x, s.end as number), Math.max(s.x, s.end as number)] as const)
    .sort((a, b) => a[0] - b[0]);
  const out: Rect[] = [];
  for (const [left, right] of spans) {
    if (right <= left) continue;
    const previous = out.at(-1);
    if (previous && left - (previous.x + previous.width) < 0.001)
      previous.width = right - previous.x;
    else out.push({ x: left, y: line.top, width: right - left, height: line.height });
  }
  return out;
}

export type CaretMove =
  | 'left'
  | 'right'
  | 'word-left'
  | 'word-right'
  | 'up'
  | 'down'
  | 'line-start'
  | 'line-end';

export interface CaretState {
  offset: number;
  affinity?: Affinity;
  /** The column vertical movement tries to keep. */
  goalX?: number;
}

/**
 * The caret after one key press; `boundaries` come from `graphemeBoundaries`.
 * The word moves also need the `text` that was laid out.
 */
export function moveCaret(
  layout: TextLayout,
  boundaries: readonly number[],
  caret: CaretState,
  move: CaretMove,
  text?: string,
): CaretState {
  if (move === 'word-left' || move === 'word-right') {
    if (text === undefined) throw new TypeError('word movement needs the text');
    return { offset: wordBoundary(text, caret.offset, move === 'word-left' ? -1 : 1) };
  }
  if (move === 'left' || move === 'right') {
    let index = boundaryIndex(boundaries, caret.offset);
    const onBoundary = boundaries[index] === caret.offset;
    if (move === 'right') index += 1;
    else if (onBoundary) index -= 1;
    const clamped = Math.max(0, Math.min(boundaries.length - 1, index));
    return { offset: boundaries[clamped] ?? 0 };
  }
  const at = caretAt(layout, caret.offset, caret.affinity);
  const line = layout.lines[at.line] as TextLine;
  if (move === 'line-start') return { offset: line.start, affinity: 'downstream' };
  if (move === 'line-end')
    return {
      offset: line.contentEnd,
      affinity: line.breakKind === 'wrap' ? 'upstream' : 'downstream',
    };
  const goalX = caret.goalX ?? at.x;
  const target = layout.lines[at.line + (move === 'up' ? -1 : 1)];
  if (!target) {
    const offset = move === 'up' ? 0 : (boundaries.at(-1) ?? 0);
    return { offset, goalX };
  }
  return { ...nearest(target, goalX), goalX };
}
