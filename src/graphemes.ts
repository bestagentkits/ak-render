/**
 * Grapheme cluster boundaries, the unit of caret movement and deletion.
 *
 * AK implements UAX #29 rules GB3 to GB13 itself instead of using
 * `Intl.Segmenter`, whose answers follow the ICU version of the runtime. The
 * Indic conjunct rule (GB9c) is left out, because runtimes disagree about it.
 */

const EXTEND = /[\p{Grapheme_Extend}\p{Emoji_Modifier}\u200c]/u;
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const SPACING_MARK = /[\p{Mc}\u0e33\u0eb3]/u;
const PREPEND = /[\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u0d4e\u{110bd}\u{110cd}]/u;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const REGIONAL = /\p{Regional_Indicator}/u;

type Hangul = 'L' | 'V' | 'T' | 'LV' | 'LVT' | undefined;

function hangul(cp: number): Hangul {
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0xa960 && cp <= 0xa97c)) return 'L';
  if ((cp >= 0x1160 && cp <= 0x11a7) || (cp >= 0xd7b0 && cp <= 0xd7c6)) return 'V';
  if ((cp >= 0x11a8 && cp <= 0x11ff) || (cp >= 0xd7cb && cp <= 0xd7fb)) return 'T';
  if (cp >= 0xac00 && cp <= 0xd7a3) return (cp - 0xac00) % 28 === 0 ? 'LV' : 'LVT';
  return undefined;
}

/** Every boundary of `text`, from 0 to its length, in UTF-16 code units. */
export function graphemeBoundaries(text: string): number[] {
  const out = [0];
  let previous = '';
  let previousHangul: Hangul;
  /** Inside `Pictographic Extend*`, and whether a ZWJ followed it. */
  let pictographic = false;
  let joined = false;
  let regionals = 0;
  let at = 0;
  for (const char of text) {
    const cp = char.codePointAt(0) as number;
    const extend = EXTEND.test(char);
    const zwj = cp === 0x200d;
    const control = !extend && !zwj && CONTROL.test(char) && !PREPEND.test(char);
    const syllable = hangul(cp);
    if (at > 0) {
      const previousControl =
        CONTROL.test(previous) && !EXTEND.test(previous) && previous !== '\u200d';
      let join = false;
      if (previous === '\r' && char === '\n') join = true;
      else if (control || (previousControl && !PREPEND.test(previous))) join = false;
      else if (extend || zwj || SPACING_MARK.test(char) || PREPEND.test(previous)) join = true;
      else if (previousHangul === 'L') join = syllable !== undefined && syllable !== 'T';
      else if (previousHangul === 'LV' || previousHangul === 'V')
        join = syllable === 'V' || syllable === 'T';
      else if (previousHangul === 'LVT' || previousHangul === 'T') join = syllable === 'T';
      if (!join && joined && PICTOGRAPHIC.test(char)) join = true;
      if (!join && REGIONAL.test(char) && regionals % 2 === 1) join = true;
      if (!join) out.push(at);
    }
    joined = zwj && pictographic;
    pictographic = PICTOGRAPHIC.test(char) || (pictographic && extend);
    regionals = REGIONAL.test(char) ? regionals + 1 : 0;
    previous = char;
    previousHangul = syllable;
    at += char.length;
  }
  if (text.length > 0) out.push(text.length);
  return out;
}

/** Index of the last boundary at or before `offset`. */
export function boundaryIndex(boundaries: readonly number[], offset: number): number {
  let low = 0;
  let high = boundaries.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((boundaries[middle] as number) <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** `offset` moved to a boundary: backwards unless `forward` is set. */
export function snapOffset(boundaries: readonly number[], offset: number, forward = false): number {
  const index = boundaryIndex(boundaries, Math.max(0, offset));
  const at = boundaries[index] as number;
  if (at === offset || !forward) return at;
  return boundaries[Math.min(index + 1, boundaries.length - 1)] as number;
}
