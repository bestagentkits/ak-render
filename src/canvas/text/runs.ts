/**
 * Pure operations on a text and its style runs. Runs are ordered, do not
 * overlap, are not empty, carry a style, and neighbours never share one.
 */
import type { TextRun, TextStyle } from '../../design/types.js';
import { type InlineSpan, MAX_INLINE_SPANS } from '../../inline-text.js';
import { canonicalStringify, type JsonValue } from '../../json.js';

export interface StyledText {
  text: string;
  runs: TextRun[];
}

/** A change of style; `null` removes a property so the block style shows through. */
export type StylePatch = { [K in keyof TextStyle]?: TextStyle[K] | null };

const keyOf = (style: TextStyle): string => canonicalStringify(style as unknown as JsonValue);

/** Moves an offset off the middle of a surrogate pair. */
const wholeCodePoint = (text: string, offset: number, forward: boolean): number => {
  const low = text.charCodeAt(offset);
  const high = text.charCodeAt(offset - 1);
  const inside = low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff;
  return inside ? offset + (forward ? 1 : -1) : offset;
};

export function normalizeRuns(text: string, runs: readonly TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  let end = 0;
  for (const run of [...runs].sort((a, b) => a.start - b.start)) {
    let from = wholeCodePoint(text, Math.max(end, run.start), false);
    from = Math.max(end, from);
    const to = wholeCodePoint(text, Math.min(text.length, run.end), true);
    if (to <= from || Object.keys(run.textStyle).length === 0) continue;
    end = to;
    const previous = out.at(-1);
    if (previous && previous.end === from && keyOf(previous.textStyle) === keyOf(run.textStyle))
      previous.end = to;
    else out.push({ start: from, end: to, textStyle: { ...run.textStyle } });
  }
  return out;
}

/** The run style at a code unit, or an empty style. */
export function styleAt(runs: readonly TextRun[], offset: number): TextStyle {
  return runs.find((r) => r.start <= offset && offset < r.end)?.textStyle ?? {};
}

/**
 * Replaces `[start, end)`. New text takes `style`, else the style of what it
 * replaces, else of the character before it.
 */
export function replaceRange(
  value: StyledText,
  start: number,
  end: number,
  insert: string,
  style?: TextStyle,
): StyledText {
  const inherited = style ?? styleAt(value.runs, start < end || start === 0 ? start : start - 1);
  const text = value.text.slice(0, start) + insert + value.text.slice(end);
  const delta = insert.length - (end - start);
  const runs: TextRun[] = [];
  for (const run of value.runs) {
    if (run.start < start) runs.push({ ...run, end: Math.min(run.end, start) });
    if (run.end > end)
      runs.push({ ...run, start: Math.max(run.start, end) + delta, end: run.end + delta });
  }
  if (insert) runs.push({ start, end: start + insert.length, textStyle: inherited });
  return { text, runs: normalizeRuns(text, runs) };
}

/** Splits runs at the range and patches the style of everything inside it. */
export function applyStyle(
  value: StyledText,
  start: number,
  end: number,
  patch: StylePatch,
): StyledText {
  const points = new Set([0, value.text.length, start, end]);
  for (const run of value.runs) points.add(run.start).add(run.end);
  const sorted = [...points].filter((p) => p >= 0 && p <= value.text.length).sort((a, b) => a - b);
  const runs: TextRun[] = [];
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    const from = sorted[i] as number;
    const to = sorted[i + 1] as number;
    let style: TextStyle = styleAt(value.runs, from);
    if (from >= start && to <= end) {
      const merged: Record<string, unknown> = { ...style, ...patch };
      for (const [key, entry] of Object.entries(merged)) if (entry === null) delete merged[key];
      style = merged as TextStyle;
    }
    runs.push({ start: from, end: to, textStyle: style });
  }
  return { text: value.text, runs: normalizeRuns(value.text, runs) };
}

export function sliceRuns(value: StyledText, start: number, end: number): StyledText {
  const text = value.text.slice(start, end);
  const runs = value.runs
    .filter((r) => r.end > start && r.start < end)
    .map((r) => ({ ...r, start: Math.max(0, r.start - start), end: Math.min(end, r.end) - start }));
  return { text, runs: normalizeRuns(text, runs) };
}

/** How the typed marks of prose values read as canvas styles. */
const MARK_STYLES = {
  strong: { fontWeight: 700 },
  em: { italic: true },
  code: { fontFamily: 'AK JetBrains Mono' },
} as const satisfies Record<NonNullable<InlineSpan['marks']>[number], TextStyle>;

/**
 * Canvas text from typed spans. A design has no field for a link inside text, so
 * link targets are returned in `droppedLinks` for the caller to report.
 */
export function fromInlineSpans(
  spans: readonly InlineSpan[],
): StyledText & { droppedLinks: Array<{ start: number; end: number; href: string }> } {
  if (spans.length > MAX_INLINE_SPANS) throw new RangeError('too many text spans');
  let text = '';
  const runs: TextRun[] = [];
  const droppedLinks: Array<{ start: number; end: number; href: string }> = [];
  for (const span of spans) {
    const start = text.length;
    text += span.text;
    const textStyle: TextStyle = Object.assign(
      {},
      ...(span.marks ?? []).map((m) => MARK_STYLES[m]),
    );
    runs.push({ start, end: text.length, textStyle });
    if (span.href !== undefined) droppedLinks.push({ start, end: text.length, href: span.href });
  }
  return { text, runs: normalizeRuns(text, runs), droppedLinks };
}
