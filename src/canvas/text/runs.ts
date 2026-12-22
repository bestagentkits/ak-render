/**
 * Pure operations on a text and its runs. Runs are ordered, do not overlap, are
 * not empty, carry a style or a link, and neighbours never share both.
 */
import { isSafeHref, linkSpans } from '../../design/run-links.js';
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

/** A run with its link left out, rather than set to undefined, when it has none. */
const runOf = (
  start: number,
  end: number,
  textStyle: TextStyle,
  href: string | undefined,
): TextRun => ({ start, end, textStyle, ...(href === undefined ? {} : { href }) });

/**
 * Moves an offset off a low surrogate, paired or not, since a design refuses a
 * run edge there.
 */
const wholeCodePoint = (text: string, offset: number, forward: boolean): number => {
  const low = (at: number) => text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff;
  let at = offset;
  if (!forward) while (at > 0 && low(at)) at -= 1;
  while (at < text.length && low(at)) at += 1;
  return at;
};

export function normalizeRuns(text: string, runs: readonly TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  let end = 0;
  for (const run of [...runs].sort((a, b) => a.start - b.start)) {
    let from = wholeCodePoint(text, Math.max(end, run.start), false);
    from = Math.max(end, from);
    const to = wholeCodePoint(text, Math.min(text.length, run.end), true);
    if (to <= from || (Object.keys(run.textStyle).length === 0 && run.href === undefined)) continue;
    end = to;
    const previous = out.at(-1);
    if (
      previous &&
      previous.end === from &&
      previous.href === run.href &&
      keyOf(previous.textStyle) === keyOf(run.textStyle)
    )
      previous.end = to;
    else out.push(runOf(from, to, { ...run.textStyle }, run.href));
  }
  return out;
}

/** The style of each position as a key; unstyled positions are empty. */
function styleKeys(value: StyledText): string[] {
  const out = new Array<string>(value.text.length).fill('');
  for (const run of value.runs)
    if (Object.keys(run.textStyle).length > 0) out.fill(keyOf(run.textStyle), run.start, run.end);
  return out;
}

/**
 * Whether `after` is `before` with other text and no restyling: some smallest
 * replacement leaves every kept character its style, and what is new takes the
 * style of a neighbour, of what it replaced, or none. Offsets may move.
 */
export function stylesSurvive(before: StyledText, after: StyledText): boolean {
  const [a, b] = [before.text, after.text];
  const [was, is] = [styleKeys(before), styleKeys(after)];
  const short = Math.min(a.length, b.length);
  let head = 0;
  while (head < short && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < short && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const kept = Math.min(short, head + tail);
  let headStyled = 0;
  while (headStyled < head && was[headStyled] === is[headStyled]) headStyled += 1;
  let tailStyled = 0;
  while (tailStyled < tail && was[a.length - 1 - tailStyled] === is[b.length - 1 - tailStyled])
    tailStyled += 1;
  const low = Math.max(0, kept - tail, kept - tailStyled);
  const high = Math.min(head, kept, headStyled);
  if (low > high) return false;
  return [low, high].some((from) => {
    const resume = a.length - (kept - from);
    const allowed = new Set(['', was[from - 1], was[resume], ...was.slice(from, resume)]);
    return is.slice(from, b.length - (kept - from)).every((key) => allowed.has(key));
  });
}

const runAt = (runs: readonly TextRun[], offset: number): TextRun | undefined =>
  runs.find((r) => r.start <= offset && offset < r.end);

/** The run style at a code unit, or an empty style. */
export function styleAt(runs: readonly TextRun[], offset: number): TextStyle {
  return runAt(runs, offset)?.textStyle ?? {};
}

/**
 * The link that new text in place of `[start, end)` takes: the one the caret is
 * strictly inside, or the one the whole selection lies in.
 */
export function linkFor(runs: readonly TextRun[], start: number, end: number): string | undefined {
  return linkSpans(runs).find((link) =>
    start < end ? link.start <= start && end <= link.end : link.start < start && start < link.end,
  )?.href;
}

/**
 * Replaces `[start, end)`. New text takes `style`, else the style of what it
 * replaces, else of the character before it. Its link is `href`, or none when
 * that is `null`, and by default the one `linkFor` finds.
 */
export function replaceRange(
  value: StyledText,
  start: number,
  end: number,
  insert: string,
  style?: TextStyle,
  href?: string | null,
): StyledText {
  const inherited = style ?? styleAt(value.runs, start < end || start === 0 ? start : start - 1);
  const linked = href === undefined ? linkFor(value.runs, start, end) : (href ?? undefined);
  const text = value.text.slice(0, start) + insert + value.text.slice(end);
  const delta = insert.length - (end - start);
  const runs: TextRun[] = [];
  for (const run of value.runs) {
    if (run.start < start) runs.push({ ...run, end: Math.min(run.end, start) });
    if (run.end > end)
      runs.push({ ...run, start: Math.max(run.start, end) + delta, end: run.end + delta });
  }
  if (insert) runs.push(runOf(start, start + insert.length, inherited, linked));
  return { text, runs: normalizeRuns(text, runs) };
}

/**
 * Puts the styled text `value` in place of `[start, end)`. It keeps its own
 * styles; where it has no link it takes the one typing there would.
 */
export function insertRuns(
  base: StyledText,
  start: number,
  end: number,
  value: StyledText,
): StyledText {
  const surrounding = linkFor(base.runs, start, end);
  const cleared = replaceRange(base, start, end, value.text, {}, null);
  const stop = start + value.text.length;
  const runs = cleared.runs.filter((r) => r.end <= start || r.start >= stop);
  let at = start;
  for (const run of normalizeRuns(value.text, value.runs)) {
    if (at < start + run.start) runs.push(runOf(at, start + run.start, {}, surrounding));
    at = start + run.end;
    runs.push(runOf(start + run.start, at, run.textStyle, run.href ?? surrounding));
  }
  if (at < stop) runs.push(runOf(at, stop, {}, surrounding));
  return { text: cleared.text, runs: normalizeRuns(cleared.text, runs) };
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
    runs.push(runOf(from, to, style, runAt(value.runs, from)?.href));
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
 * Canvas text from typed spans. A link target a design refuses is left out and
 * returned in `droppedLinks` for the caller to report.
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
    const safe = isSafeHref(span.href);
    runs.push(runOf(start, text.length, textStyle, safe ? span.href : undefined));
    if (span.href !== undefined && !safe)
      droppedLinks.push({ start, end: text.length, href: span.href });
  }
  return { text, runs: normalizeRuns(text, runs), droppedLinks };
}
