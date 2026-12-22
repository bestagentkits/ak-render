/**
 * Carry the styling of one text onto another, for a reset that changes text or
 * styling. It reads the change as the style lock does: as much text as possible
 * is kept and the rest replaced, and a new character may have the style of one
 * it replaces or of one beside it.
 */
import { graphemeBoundaries } from '../graphemes.js';
import { canonicalStringify, type JsonValue } from '../json.js';
import { STYLE_WORK_LIMIT } from './style-survival.js';
import type { TextRun } from './types.js';

/** Outweighs any number of agreeing styles: keeping text always comes first. */
const KEPT = 2 ** 20;
const [UP, LEFT, KEEP] = [1, 2, 3];

/** Characters the two stretches have in common, as `target index -> source index`. */
function matchMiddle(
  a: readonly string[],
  b: readonly string[],
  agrees: (i: number, j: number) => boolean,
): Array<[number, number]> {
  const [rows, columns] = [a.length, b.length];
  const shift = columns - rows;
  for (let slack = 1; ; slack *= 2) {
    const low = Math.min(0, shift) - slack;
    const high = Math.max(0, shift) + slack;
    const width = Math.min(high - low + 1, columns + 1);
    // Too much was replaced to line up: all of this stretch counts as replaced.
    if ((rows + 1) * width > STYLE_WORK_LIMIT) return [];
    const moves = new Uint8Array((rows + 1) * width);
    // -1 marks a cell no reading reaches. A row only looks past the one before at
    // its right end, which neither buffer has written yet, so none needs clearing.
    const blank = () => new Float64Array(columns + 1).fill(-1);
    let [row, before] = [blank(), blank()];
    const origin = (i: number) => Math.min(Math.max(0, i + low), columns + 1 - width);
    for (let i = 0; i <= rows; i += 1) {
      const first = Math.max(0, i + low);
      const last = Math.min(columns, i + high);
      for (let j = first; j <= last; j += 1) {
        let score = i === 0 && j === 0 ? 0 : -1;
        let move = 0;
        const take = (value: number, how: number) => {
          if (value > score) [score, move] = [value, how];
        };
        if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && (before[j - 1] as number) >= 0)
          take((before[j - 1] as number) + KEPT + (agrees(i - 1, j - 1) ? 1 : 0), KEEP);
        if (i > 0) take(before[j] as number, UP);
        if (j > first) take(row[j - 1] as number, LEFT);
        row[j] = score;
        moves[i * width + j - origin(i)] = move;
      }
      [row, before] = [before, row];
    }
    const kept = Math.floor((before[columns] as number) / KEPT);
    // Outside the band a reading loses more than this many characters.
    if (rows + columns - 2 * kept > Math.abs(shift) + 2 * slack) continue;
    const pairs: Array<[number, number]> = [];
    for (let i = rows, j = columns; i > 0 || j > 0; ) {
      const move = moves[i * width + j - origin(i)];
      if (move === KEEP) pairs.push([--j, --i]);
      else if (move === UP) i -= 1;
      else j -= 1;
    }
    return pairs;
  }
}

/** For each character of `b`, the one of `a` it is, or -1 when it is new. */
function match(
  a: readonly string[],
  b: readonly string[],
  agrees: (i: number, j: number) => boolean,
): Int32Array {
  const from = new Int32Array(b.length).fill(-1);
  const short = Math.min(a.length, b.length);
  let head = 0;
  while (head < short && a[head] === b[head] && agrees(head, head)) from[head] = head++;
  let tail = 0;
  while (
    tail < short - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail] &&
    agrees(a.length - 1 - tail, b.length - 1 - tail)
  ) {
    from[b.length - 1 - tail] = a.length - 1 - tail;
    tail += 1;
  }
  const middle = matchMiddle(
    a.slice(head, a.length - tail),
    b.slice(head, b.length - tail),
    (i, j) => agrees(head + i, head + j),
  );
  for (const [j, i] of middle) from[head + j] = head + i;
  return from;
}

/**
 * For a style, the positions of the old text where a new character may have it:
 * those with a character of that style on either side.
 */
function besides(styles: Int32Array): (style: number) => number[] {
  let found: Map<number, number[]> | undefined;
  return (style) => {
    if (!found) {
      found = new Map();
      // With no old text there is nothing to be beside: new text is unstyled.
      for (let at = 0; at <= styles.length; at += 1)
        for (const near of new Set([styles[at - 1], styles[at] ?? (at === 0 ? 0 : undefined)])) {
          if (near === undefined) continue;
          const list = found.get(near);
          if (list) list.push(at);
          else found.set(near, [at]);
        }
    }
    return found.get(style) ?? [];
  };
}

/** The first of the sorted `positions` that is at least `at`. */
function firstFrom(positions: number[], at: number): number {
  let [low, high] = [0, positions.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((positions[middle] as number) < at) low = middle + 1;
    else high = middle;
  }
  return positions[low] ?? Number.POSITIVE_INFINITY;
}

/** Style of each character as a number, 0 for none, with the styles they stand for. */
function spread(
  length: number,
  runs: readonly TextRun[],
  styles: Array<Omit<TextRun, 'start' | 'end'>>,
  ids: Map<string, number>,
): Int32Array {
  const out = new Int32Array(length);
  for (const { start, end, ...style } of runs) {
    const key = canonicalStringify(style as unknown as JsonValue);
    let id = ids.get(key);
    if (id === undefined) {
      id = styles.push(style);
      ids.set(key, id);
    }
    out.fill(id, start, end);
  }
  return out;
}

/**
 * What a character is once a Latin letter's marks are off, \u0111 counting as d.
 * Any other character is only itself.
 */
function base(char: string): string {
  const parts = char.normalize('NFD');
  if (!/^\p{Script=Latin}/u.test(parts)) return char;
  return parts
    .replace(/\p{M}/gu, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'D');
}

/** For a letter, the positions of the old characters that are the same letter. */
function builtOn(chars: readonly string[]): (char: string) => number[] {
  let found: Map<string, number[]> | undefined;
  return (char) => {
    if (!found) {
      found = new Map();
      for (let at = 0; at < chars.length; at += 1) {
        const key = base(chars[at] as string);
        const list = found.get(key);
        if (list) list.push(at);
        else found.set(key, [at]);
      }
    }
    return found.get(base(char)) ?? [];
  };
}

export interface Styled {
  text: string;
  /** Styling only: no links. */
  runs?: readonly TextRun[] | undefined;
}

/** A text as its characters (graphemes), with the style of every code unit. */
function characters(value: Styled, units: Int32Array, ids: Map<string, number>) {
  const bounds = graphemeBoundaries(value.text);
  const chars: string[] = [];
  /** One number for how all of a character is styled. */
  const whole = new Int32Array(bounds.length - 1);
  const mixed = new Map<number, number>();
  for (let g = 0; g < whole.length; g += 1) {
    const [start, end] = [bounds[g] as number, bounds[g + 1] as number];
    chars.push(value.text.slice(start, end));
    const first = units[start] as number;
    whole[g] = first;
    if (units.subarray(start, end).every((id) => id === first)) continue;
    const key = `parts ${units.subarray(start, end).join()}`;
    const id = ids.get(key) ?? -1 - ids.size;
    ids.set(key, id);
    mixed.set(id, first);
    whole[g] = id;
  }
  /** The one style a new character takes for `id`. */
  const plain = (id: number) => mixed.get(id) ?? id;
  return { chars, bounds, whole, plain };
}

/**
 * Runs for `to.text`, taking kept characters' styles from `from`, as does a
 * character that replaces one built on the same letter, such as one that gained
 * an accent. Any other new character takes the style `to.runs` gives it; with `keepRules`, only when the
 * style lock would allow that, and otherwise the style of a neighbour.
 */
export function carryStyles(from: Styled, to: Styled, keepRules: boolean): TextRun[] {
  const styles: Array<Omit<TextRun, 'start' | 'end'>> = [];
  const ids = new Map<string, number>();
  const unitsWas = spread(from.text.length, from.runs ?? [], styles, ids);
  const unitsWanted = spread(to.text.length, to.runs ?? [], styles, ids);
  const parts = new Map<string, number>();
  const old = characters(from, unitsWas, parts);
  const next = characters(to, unitsWanted, parts);
  const was = old.whole;
  const source = match(old.chars, next.chars, (i, j) => was[i] === next.whole[j]);
  const out = new Int32Array(to.text.length);
  const paint = (j: number, id: number) =>
    out.fill(old.plain(next.plain(id)), next.bounds[j] as number, next.bounds[j + 1] as number);
  const places = besides(was);
  const variants = builtOn(old.chars);
  for (let j = 0; j < next.chars.length; ) {
    const kept = source[j] as number;
    if (kept >= 0) {
      // The same characters, so the same units, styled as they were.
      out.set(unitsWas.subarray(old.bounds[kept], old.bounds[kept + 1]), next.bounds[j]);
      j += 1;
      continue;
    }
    // A stretch of new characters, between two kept ones or an end of the text.
    const previous = j > 0 ? (source[j - 1] as number) : -1;
    let end = j;
    while (end < next.chars.length && (source[end] as number) < 0) end += 1;
    const last = end < next.chars.length ? (source[end] as number) : was.length;
    // Where in the old text the stretch is read as typed; it only moves forward.
    let at = previous + 1;
    /** The first replaced character no new one has yet been read as a form of. */
    let spare = previous + 1;
    for (; j < end; j += 1) {
      // Not one before the point the stretch has been read to.
      const variant = firstFrom(variants(next.chars[j] as string), Math.max(spare, at - 1));
      if (variant < last) {
        paint(j, was[variant] as number);
        spare = variant + 1;
        at = Math.max(at, variant);
        continue;
      }
      const style = next.whole[j] as number;
      if (!keepRules) paint(j, style);
      else {
        const place = firstFrom(places(style), at);
        if (place <= last) {
          at = place;
          paint(j, style);
        } else paint(j, (at > 0 ? was[at - 1] : was[at]) ?? 0);
      }
    }
  }
  const runs: TextRun[] = [];
  for (let start = 0; start < out.length; ) {
    const id = out[start] as number;
    let end = start + 1;
    while (end < out.length && out[end] === id) end += 1;
    if (id > 0) runs.push({ ...(styles[id - 1] as Omit<TextRun, 'start' | 'end'>), start, end });
    start = end;
  }
  return runs;
}
