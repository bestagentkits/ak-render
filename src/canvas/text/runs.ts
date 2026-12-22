/**
 * Pure operations on a text and its runs. Runs are ordered, do not overlap, are
 * not empty, carry a style, a link or a field of a later format version, and
 * neighbours never share all of them.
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

/** The fields of a run this version does not know. A design preserves them. */
export type RunExtra = Record<string, unknown>;

export function extraOf(run: TextRun | undefined): RunExtra {
  const { start: _start, end: _end, textStyle: _style, href: _href, ...extra } = run ?? {};
  return extra;
}

/** A run with its link left out, rather than set to undefined, when it has none. */
const runOf = (
  start: number,
  end: number,
  textStyle: TextStyle,
  href: string | undefined,
  extra: RunExtra = {},
): TextRun => ({ ...extra, start, end, textStyle, ...(href === undefined ? {} : { href }) });

const extraKey = (run: TextRun): string => canonicalStringify(extraOf(run) as JsonValue);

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
    const bare = Object.keys(run.textStyle).length === 0 && run.href === undefined;
    if (to <= from || (bare && Object.keys(extraOf(run)).length === 0)) continue;
    end = to;
    const previous = out.at(-1);
    if (
      previous &&
      previous.end === from &&
      previous.href === run.href &&
      keyOf(previous.textStyle) === keyOf(run.textStyle) &&
      extraKey(previous) === extraKey(run)
    )
      previous.end = to;
    else out.push(runOf(from, to, { ...run.textStyle }, run.href, extraOf(run)));
  }
  return out;
}

const runAt = (runs: readonly TextRun[], offset: number): TextRun | undefined =>
  runs.find((r) => r.start <= offset && offset < r.end);

/** The run style at a code unit, or an empty style. */
export function styleAt(runs: readonly TextRun[], offset: number): TextStyle {
  return runAt(runs, offset)?.textStyle ?? {};
}

/** The style and unknown fields that new text in place of `[start, end)` takes. */
export function attributesAt(
  runs: readonly TextRun[],
  start: number,
  end: number,
): { textStyle: TextStyle; extra: RunExtra } {
  const run = runAt(runs, start < end || start === 0 ? start : start - 1);
  return { textStyle: run?.textStyle ?? {}, extra: extraOf(run) };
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
  extra?: RunExtra,
): StyledText {
  const source = attributesAt(value.runs, start, end);
  const linked = href === undefined ? linkFor(value.runs, start, end) : (href ?? undefined);
  const text = value.text.slice(0, start) + insert + value.text.slice(end);
  const delta = insert.length - (end - start);
  const runs: TextRun[] = [];
  for (const run of value.runs) {
    if (run.start < start) runs.push({ ...run, end: Math.min(run.end, start) });
    if (run.end > end)
      runs.push({ ...run, start: Math.max(run.start, end) + delta, end: run.end + delta });
  }
  if (insert)
    runs.push(
      runOf(start, start + insert.length, style ?? source.textStyle, linked, extra ?? source.extra),
    );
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
    runs.push(runOf(start + run.start, at, run.textStyle, run.href ?? surrounding, extraOf(run)));
  }
  if (at < stop) runs.push(runOf(at, stop, {}, surrounding));
  return { text: cleared.text, runs: normalizeRuns(cleared.text, runs) };
}

/** Splits runs at the range and at their own edges, and rebuilds each piece. */
function rebuild(
  value: StyledText,
  start: number,
  end: number,
  piece: (from: number, to: number, inside: boolean) => TextRun,
): StyledText {
  const points = new Set([0, value.text.length, start, end]);
  for (const run of value.runs) points.add(run.start).add(run.end);
  const sorted = [...points].filter((p) => p >= 0 && p <= value.text.length).sort((a, b) => a - b);
  const runs: TextRun[] = [];
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    const from = sorted[i] as number;
    const to = sorted[i + 1] as number;
    runs.push(piece(from, to, from >= start && to <= end));
  }
  return { text: value.text, runs: normalizeRuns(value.text, runs) };
}

/** Patches the style of everything inside the range. */
export function applyStyle(
  value: StyledText,
  start: number,
  end: number,
  patch: StylePatch,
): StyledText {
  return rebuild(value, start, end, (from, to, inside) => {
    let style: TextStyle = styleAt(value.runs, from);
    if (inside) {
      const merged: Record<string, unknown> = { ...style, ...patch };
      for (const [key, entry] of Object.entries(merged)) if (entry === null) delete merged[key];
      style = merged as TextStyle;
    }
    const run = runAt(value.runs, from);
    return runOf(from, to, style, run?.href, extraOf(run));
  });
}

/** Links everything inside the range to `href`, or unlinks it with `null`. */
export function applyLink(
  value: StyledText,
  start: number,
  end: number,
  href: string | null,
): StyledText {
  return rebuild(value, start, end, (from, to, inside) => {
    const run = runAt(value.runs, from);
    const linked = inside ? (href ?? undefined) : run?.href;
    return runOf(from, to, run?.textStyle ?? {}, linked, extraOf(run));
  });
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
