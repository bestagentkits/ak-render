/** Greedy line filling over measured clusters. */
import { GLUE, HYPHEN, LETTER, WIDE } from './characters.js';
import type { Cluster } from './clusters.js';
import {
  CLOSING,
  CLOSING_QUOTE,
  NOT_AFTER,
  NOT_BEFORE,
  OPENING,
  OPENING_QUOTE,
  QUOTE,
} from './line-break-classes.js';

/** Rounding slack, so a box as wide as its text does not wrap it. */
const SLACK = 0.001;

export interface LineSpan {
  /** Cluster indexes; `to` is exclusive and includes hanging spaces. */
  from: number;
  to: number;
  breakKind: 'hard' | 'wrap' | 'end';
  /** The line breaks at a soft hyphen, which now shows. */
  hyphen: boolean;
}

/** The class of a cluster is that of its first character. */
const first = (c: Cluster): string => String.fromCodePoint(c.source.codePointAt(0) as number);

const isSoftHyphen = (c: Cluster | undefined): boolean => c?.source === '\u00ad';

/**
 * Narrow marks Chromium breaks a line after even with no space, and what may
 * then start the next line.
 */
const AFTER_MARK: ReadonlyArray<readonly [mark: RegExp, next: RegExp]> = [
  [/\?/, /[\p{L}\p{N}\p{Sc}([{+#\-\u2014]/u],
  [/[\u2013\u2025\u2026\u203c\u2047]/, /[\p{L}\p{N}\p{Sc}([{+#\u2014]/u],
  [/\u2014/, /[\p{L}\p{N}\p{Sc}([{+#]/u],
];
/** After these Chromium also breaks before an em dash. */
const BEFORE_EM_DASH = /[\p{L}\p{N})\]}.,:;!?\-\u2013\u2025\u2026\u203c\u2047]/u;

function breaksAtMark(clusters: readonly Cluster[], i: number): boolean {
  const before = clusters[i - 1] as Cluster;
  const [left, right] = [first(before), first(clusters[i] as Cluster)];
  if (right === '\u2014' && BEFORE_EM_DASH.test(left)) return true;
  if (!AFTER_MARK.some(([mark, next]) => mark.test(left) && next.test(right))) return false;
  // An en dash that starts a word stays with it, as a minus sign does.
  const leading = i < 2 || clusters[i - 2]?.kind === 'space' || clusters[i - 2]?.kind === 'tab';
  return !(left === '\u2013' && leading && LETTER.test(right));
}

/** May a line break between clusters `i - 1` and `i`? */
function canBreak(clusters: readonly Cluster[], i: number): boolean {
  const before = clusters[i - 1] as Cluster;
  const after = clusters[i] as Cluster;
  if (after.kind === 'space' || after.kind === 'tab' || after.kind === 'newline') return false;
  if (GLUE.test(before.source) || GLUE.test(after.source)) return false;
  if (before.kind === 'space' || before.kind === 'tab') return true;
  if (before.source === '\u200b' || isSoftHyphen(before)) return true;
  const narrow = !WIDE.test(before.shaped) && !WIDE.test(after.shaped);
  if (narrow && breaksAtMark(clusters, i)) return true;
  if (HYPHEN.test(before.source)) {
    const two = clusters[i - 2]?.source ?? '';
    return LETTER.test(after.source) && (LETTER.test(two) || two === '?');
  }
  if (narrow) return false;
  const [left, right] = [first(before), first(after)];
  if (CLOSING.test(right) || NOT_BEFORE.test(right)) return false;
  // Beside wide text a curly quote binds only on the side it faces.
  if (QUOTE.test(right) && !OPENING_QUOTE.test(right)) return false;
  if (QUOTE.test(left) && !CLOSING_QUOTE.test(left)) return false;
  return !OPENING.test(left) && !NOT_AFTER.test(left);
}

function hyphenWidth(c: Cluster): number {
  const { face, style } = c.segment;
  const units = face.advance(0x2d, style.fontWeight) ?? face.unitsPerEm / 3;
  return (units * style.fontSize) / face.unitsPerEm + style.letterSpacing;
}

const hangs = (c: Cluster): boolean => c.kind === 'space' || c.kind === 'tab';

/**
 * Lines of one paragraph, `[from, to)`, its newline excluded. A word wider than
 * the line is split between characters, at least one per line.
 */
export function breakParagraph(
  clusters: readonly Cluster[],
  from: number,
  to: number,
  maxWidth: number | undefined,
): Array<Pick<LineSpan, 'from' | 'to' | 'hyphen'>> {
  const lines: Array<Pick<LineSpan, 'from' | 'to' | 'hyphen'>> = [];
  if (maxWidth === undefined) return [{ from, to, hyphen: false }];
  const limit = Math.max(0, maxWidth) + SLACK;
  let start = from;
  /** Advance of the current line, and its width up to the last drawn character. */
  let advance = 0;
  let cursor = from;
  const emit = (end: number): void => {
    // A soft hyphen alone on its line stays invisible.
    lines.push({
      from: start,
      to: end,
      hyphen: end - start > 1 && isSoftHyphen(clusters[end - 1]),
    });
    start = end;
    advance = 0;
  };
  /** End of the unit starting at `at`, and its width without hanging spaces. */
  const unit = (at: number, stop: (end: number) => boolean) => {
    let end = at;
    let total = 0;
    let solid = 0;
    do {
      const c = clusters[end] as Cluster;
      total += c.advance;
      if (!hangs(c)) solid = total;
      end += 1;
    } while (end < to && !stop(end));
    return { end, total, solid };
  };
  /** The unbreakable word being placed, kept so that a long one is scanned once. */
  let word = { end: from, total: 0, solid: 0 };
  while (cursor < to) {
    if (cursor >= word.end)
      word = unit(cursor, (i) => canBreak(clusters, i) && !isSoftHyphen(clusters[i - 1]));
    if (advance + word.solid <= limit) {
      advance += word.total;
      cursor = word.end;
      continue;
    }
    // The whole word does not fit: try it up to a soft hyphen.
    const part = unit(cursor, (i) => canBreak(clusters, i));
    const last = clusters[part.end - 1] as Cluster;
    const shown = isSoftHyphen(last) ? hyphenWidth(last) : 0;
    if (part.end < word.end && advance + part.solid + shown <= limit) {
      advance += part.total;
      word = { end: word.end, total: word.total - part.total, solid: word.solid - part.total };
      cursor = part.end;
      continue;
    }
    if (cursor > start) {
      emit(cursor);
      continue;
    }
    // Alone on a line and still too wide: split all of it between characters.
    let width = 0;
    for (; cursor < part.end; cursor += 1) {
      const c = clusters[cursor] as Cluster;
      // The hyphen shows when the line ends at the soft hyphen, so it needs room too.
      const reserve = cursor >= part.end - 2 ? shown : 0;
      if (!hangs(c) && width + c.advance + reserve > limit && cursor > start) {
        // A line ending at a soft hyphen shows one: end before it when that has
        // no room. A soft hyphen has no width, so what follows keeps its own.
        let end = cursor;
        for (; end - start > 1; end -= 1) {
          const last = clusters[end - 1] as Cluster;
          if (!isSoftHyphen(last) || width + hyphenWidth(last) <= limit) break;
        }
        emit(end);
        width = 0;
      }
      width += c.advance;
    }
    advance = width;
    word = { end: word.end, total: word.total - part.total, solid: word.solid - part.total };
  }
  if (start < to || lines.length === 0) lines.push({ from: start, to, hyphen: false });
  return lines;
}

/** Splits the clusters into the lines of every paragraph. */
export function breakLines(clusters: readonly Cluster[], maxWidth: number | undefined): LineSpan[] {
  const out: LineSpan[] = [];
  let from = 0;
  for (let i = 0; i <= clusters.length; i += 1) {
    const newline = clusters[i]?.kind === 'newline';
    if (i < clusters.length && !newline) continue;
    const lines = breakParagraph(clusters, from, i, maxWidth);
    lines.forEach((line, index) => {
      const final = index === lines.length - 1;
      out.push({
        from: line.from,
        // The newline belongs to the line it ends.
        to: final && newline ? i + 1 : line.to,
        hyphen: line.hyphen,
        breakKind: !final ? 'wrap' : newline ? 'hard' : 'end',
      });
    });
    from = i + 1;
  }
  return out;
}
