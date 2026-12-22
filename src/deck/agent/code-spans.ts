/**
 * Where the code spans of a Markdown text are, found once for the whole text so
 * that looking them up costs the same however many backticks it holds.
 */

/** A closer for the backtick run at `at`: where the span ends, or undefined. */
export type SpanEnd = (at: number) => number | undefined;

export function codeSpans(source: string): SpanEnd {
  const runs = new Map<number, number[]>();
  const starts = new Map<number, number>();
  for (const match of source.matchAll(/`+/gu)) {
    const length = match[0].length;
    const found = runs.get(length) ?? [];
    found.push(match.index);
    runs.set(length, found);
    starts.set(match.index, length);
  }
  const blanks = [...source.matchAll(/\n(?=[ \t]*\n)/gu)].map((match) => match.index);
  const next = new Map<number, number>();
  let blank = 0;
  // Callers ask in reading order, so both cursors only move forward.
  return (at) => {
    const length = starts.get(at);
    if (length === undefined) return undefined;
    const found = runs.get(length) as number[];
    let i = next.get(length) ?? 0;
    while (i < found.length && (found[i] as number) <= at) i += 1;
    next.set(length, i);
    const close = found[i];
    if (close === undefined) return undefined;
    while (blank < blanks.length && (blanks[blank] as number) < at) blank += 1;
    // A span does not cross into the next paragraph.
    return (blanks[blank] ?? source.length) < close ? undefined : close + length;
  };
}
