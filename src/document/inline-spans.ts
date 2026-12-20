/**
 * Prose values as typed spans, for editors.
 *
 * A prose prop holds either a string, whose backticks and `**pairs**` render
 * as code and strong (`escapeInlineText`), or typed spans. An editor works on
 * spans only, so it reads a string through `spansOf`, which finds exactly the
 * pairs the renderer finds. Writing back, `proseValue` keeps the author's
 * original value when the spans read the same, and otherwise writes the
 * smallest value that renders the edit: a plain string when nothing in it
 * could read as markup, spans when it could.
 */

import { INLINE_MARKS, type InlineMark, type InlineSpan, isInlineSpans } from '../inline-text.js';
import { canonicalStringify, type JsonValue } from '../json.js';

/** Same patterns as `src/render/escape.ts`, so a string splits where it renders. */
const INLINE_CODE = /`([^`\r\n]+)`/gu;
const INLINE_STRONG = /\*\*(?=[^\s*])([^*\r\n]*[^\s*])\*\*/gu;

/**
 * The spans a prose value renders as. A string becomes spans with the `code`
 * and `strong` marks its backtick and double-asterisk pairs produce; spans
 * come back normalized (`normalizeSpans`). Anything else is no spans.
 */
export function spansOf(value: JsonValue | undefined): InlineSpan[] {
  if (typeof value === 'string') return normalizeSpans(stringSpans(value));
  if (isInlineSpans(value)) return normalizeSpans(value);
  return [];
}

function stringSpans(value: string): InlineSpan[] {
  const code: { start: number; end: number; content: string }[] = [];
  for (const match of value.matchAll(INLINE_CODE)) {
    const content = match[1] ?? '';
    if (content.trim() === '') continue;
    code.push({ start: match.index, end: match.index + match[0].length, content });
  }
  let masked = '';
  let last = 0;
  for (const span of code) {
    masked += value.slice(last, span.start) + 'x'.repeat(span.end - span.start);
    last = span.end;
  }
  masked += value.slice(last);
  const strong: { start: number; end: number }[] = [];
  for (const match of masked.matchAll(INLINE_STRONG)) {
    strong.push({ start: match.index, end: match.index + match[0].length });
  }

  const spans: InlineSpan[] = [];
  const push = (text: string, marks: InlineMark[]): void => {
    if (text === '') return;
    spans.push(marks.length === 0 ? { text } : { text, marks });
  };
  // Emit the plain or strong text of [start, end), cutting out code spans.
  const emit = (start: number, end: number, marks: InlineMark[]): void => {
    let at = start;
    for (const span of code) {
      if (span.end <= start || span.start >= end) continue;
      push(value.slice(at, span.start), marks);
      push(span.content, [...marks, 'code']);
      at = span.end;
    }
    push(value.slice(at, end), marks);
  };
  let at = 0;
  for (const pair of strong) {
    emit(at, pair.start, []);
    emit(pair.start + 2, pair.end - 2, ['strong']);
    at = pair.end;
  }
  emit(at, value.length, []);
  return spans;
}

/**
 * Spans in one canonical form: marks in render order with no duplicates, no
 * empty span, and neighbours with the same marks and link merged.
 */
export function normalizeSpans(spans: readonly InlineSpan[]): InlineSpan[] {
  const out: InlineSpan[] = [];
  for (const span of spans) {
    if (span.text === '') continue;
    const marks = INLINE_MARKS.filter((mark) => span.marks?.includes(mark));
    const next: InlineSpan = { text: span.text };
    if (marks.length > 0) next.marks = marks;
    if (span.href !== undefined) next.href = span.href;
    const previous = out.at(-1);
    if (previous !== undefined && sameFormat(previous, next)) {
      previous.text += next.text;
      continue;
    }
    out.push(next);
  }
  return out;
}

function sameFormat(left: InlineSpan, right: InlineSpan): boolean {
  return left.href === right.href && (left.marks ?? []).join(' ') === (right.marks ?? []).join(' ');
}

/** True when two prose values render the same spans. */
export function sameProse(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
  return (
    canonicalStringify(spansOf(left) as unknown as JsonValue) ===
    canonicalStringify(spansOf(right) as unknown as JsonValue)
  );
}

/**
 * The value to store for edited prose. The original value when the edit reads
 * the same; a plain string when the spans carry no mark or link and the text
 * holds nothing the string form would read as markup; otherwise the spans.
 * An empty edit is the empty string, which validation then reports where the
 * prop is required.
 */
export function proseValue(edited: readonly InlineSpan[], original?: JsonValue): JsonValue {
  const spans = normalizeSpans(edited);
  if (original !== undefined && sameProse(original, spans as unknown as JsonValue)) {
    return original;
  }
  if (spans.length === 0) return '';
  const plain = spans.every((span) => span.marks === undefined && span.href === undefined);
  const text = spans.map((span) => span.text).join('');
  if (plain && !text.includes('`') && !text.includes('**')) return text;
  return spans as unknown as JsonValue;
}
