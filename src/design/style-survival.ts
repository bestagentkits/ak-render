/**
 * Whether an edit of a styled text restyled anything. The style lock of a design
 * and the text editor both ask here, so there is one rule.
 *
 * The edit itself is not known, only the text before and after it. It is read in
 * characters as a person sees them (graphemes), never in halves of one. A reading
 * of it keeps as much of the text as can be kept and replaces the rest. An edit
 * passes when some reading leaves every kept character its style and gives each
 * new character the style of one it replaces or of one beside it.
 */
import { graphemeBoundaries } from '../graphemes.js';
import { canonicalStringify, type JsonValue } from '../json.js';

export interface StyledValue {
  text: string;
  runs?:
    | ReadonlyArray<{ start: number; end: number; textStyle: object; href?: string }>
    | undefined;
}

/**
 * Cells of the comparison one caller may spend. Typing costs a few cells per
 * character, at any length. Replacing a few thousand characters with as many
 * others runs out, and is then refused rather than guessed.
 */
export const STYLE_WORK_LIMIT = 16_000_000;

const NONE = 1_000_000_000;

/** Cells left to spend; `exhausted` is set when a comparison needed more. */
export interface Budget {
  cells: number;
  exhausted?: boolean;
}

/** The style of each character as a number; 0 is unstyled. A link is not a style. */
function styleIds(value: StyledValue, ids: Map<string, number>): Int32Array {
  const out = new Int32Array(value.text.length);
  for (const { start, end, href: _href, ...style } of value.runs ?? []) {
    if (Object.keys(style).length === 1 && Object.keys(style.textStyle).length === 0) continue;
    const key = canonicalStringify(style as unknown as JsonValue);
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size + 1;
      ids.set(key, id);
    }
    out.fill(id, start, end);
  }
  return out;
}

/** A text as its characters, each with one number for how all of it is styled. */
function characters(text: string, units: Int32Array, ids: Map<string, number>) {
  const bounds = graphemeBoundaries(text);
  const chars = new Array<string>(bounds.length - 1);
  const styles = new Int32Array(chars.length);
  for (let g = 0; g < chars.length; g += 1) {
    const [start, end] = [bounds[g] as number, bounds[g + 1] as number];
    chars[g] = text.slice(start, end);
    let style = units[start] as number;
    for (let i = start + 1; i < end; i += 1) {
      if (units[i] === units[start]) continue;
      // Styled in parts: it matches only a character styled the same way.
      const key = `parts ${units.subarray(start, end).join()}`;
      style = ids.get(key) ?? ids.size + 1;
      ids.set(key, style);
      break;
    }
    styles[g] = style;
  }
  return { chars, styles };
}

/** A stretch of both texts, and how new characters in it may be styled. */
interface Middle {
  rows: number;
  columns: number;
  same(i: number, j: number): boolean;
  keeps(i: number, j: number): boolean;
  takes(i: number, j: number): boolean;
}

/**
 * Deletions and insertions between the two middles, counted twice over the
 * diagonals `low` to `high`: any way, and only in ways that restyle nothing.
 */
function distances(middle: Middle, low: number, high: number): [number, number] {
  const { rows, columns } = middle;
  const row = () => new Int32Array(columns + 1).fill(NONE);
  let [any, kept, anyBefore, keptBefore] = [row(), row(), row(), row()];
  for (let i = 0; i <= rows; i += 1) {
    const first = Math.max(0, i + low);
    const last = Math.min(columns, i + high);
    for (let j = first; j <= last; j += 1) {
      let a = i === 0 && j === 0 ? 0 : NONE;
      let k = a;
      if (i > 0) {
        a = Math.min(a, (anyBefore[j] as number) + 1);
        k = Math.min(k, (keptBefore[j] as number) + 1);
      }
      // Left of the first cell of a row is left over from an older one.
      if (j > first) {
        a = Math.min(a, (any[j - 1] as number) + 1);
        if (middle.takes(i, j - 1)) k = Math.min(k, (kept[j - 1] as number) + 1);
      }
      if (i > 0 && j > 0 && middle.same(i - 1, j - 1)) {
        a = Math.min(a, anyBefore[j - 1] as number);
        if (middle.keeps(i - 1, j - 1)) k = Math.min(k, keptBefore[j - 1] as number);
      }
      any[j] = a;
      kept[j] = k;
    }
    [any, anyBefore] = [anyBefore, any];
    [kept, keptBefore] = [keptBefore, kept];
  }
  return [anyBefore[columns] as number, keptBefore[columns] as number];
}

/** Whether the best reading of this stretch restyles nothing; false when out of budget. */
function compare(middle: Middle, budget: Budget): boolean {
  const { rows, columns } = middle;
  if (columns === 0) return true;
  if (rows === 0) {
    for (let j = 0; j < columns; j += 1) if (!middle.takes(0, j)) return false;
    return true;
  }
  // Readings that keep the most stray least from the diagonal, so widen until
  // the best one is inside the band.
  const shift = columns - rows;
  for (let slack = 1; ; slack *= 2) {
    const low = Math.min(0, shift) - slack;
    const high = Math.max(0, shift) + slack;
    const cells = (rows + 1) * Math.min(high - low + 1, columns + 1);
    if (cells > budget.cells) {
      budget.exhausted = true;
      return false;
    }
    budget.cells -= cells;
    const [any, kept] = distances(middle, low, high);
    if (any <= Math.abs(shift) + 2 * slack) return kept === any;
  }
}

/**
 * `budget` is shared by the calls of one check and spent here. False when the
 * edit restyles, or when it is too large to tell.
 */
export function keepsStyles(
  before: StyledValue,
  after: StyledValue,
  budget: Budget = { cells: STYLE_WORK_LIMIT },
): boolean {
  const ids = new Map<string, number>();
  const unitsWas = styleIds(before, ids);
  const unitsIs = styleIds(after, ids);
  // One style throughout: whatever was kept or typed, nothing can be restyled.
  const only = unitsWas[0] ?? 0;
  const uniform = (styles: Int32Array) => styles.every((style) => style === only);
  if (uniform(unitsWas) && uniform(unitsIs)) return true;
  const { chars: a, styles: was } = characters(before.text, unitsWas, ids);
  const { chars: b, styles: is } = characters(after.text, unitsIs, ids);
  const short = Math.min(a.length, b.length);
  let head = 0;
  while (head < short && a[head] === b[head] && was[head] === is[head]) head += 1;
  let tail = 0;
  while (
    tail < short - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail] &&
    was[a.length - 1 - tail] === is[b.length - 1 - tail]
  )
    tail += 1;

  /** Whether new text put before character `at` of `before` may have `style`. */
  const beside = (at: number, style: number) =>
    a.length === 0
      ? style === 0
      : (at > 0 && was[at - 1] === style) || (at < a.length && was[at] === style);
  const stretch = (from: number, to: number): Middle => ({
    rows: a.length - from - to,
    columns: b.length - from - to,
    same: (i, j) => a[from + i] === b[from + j],
    keeps: (i, j) => was[from + i] === is[from + j],
    takes: (i, j) => beside(from + i, is[from + j] as number),
  });
  // With the equal ends matched first, typing costs next to nothing. A pass
  // found that way is a pass; a refusal is confirmed on the whole texts, where
  // repeated characters can still be read another way.
  if (compare(stretch(head, tail), budget)) return true;
  return head + tail > 0 && compare(stretch(0, 0), budget);
}
