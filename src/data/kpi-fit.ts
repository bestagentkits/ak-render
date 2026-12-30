/**
 * How a KPI value is set in its card. A figure never breaks inside a number:
 * it stays on one line and shrinks to the card. A sentence with figures in it
 * wraps between words, each numbered word kept whole.
 */

/** The sizes the KPI sheet has a `data-ak-len` rule for. */
export const KPI_FIT_LENGTHS: readonly number[] = [
  ...Array.from({ length: 16 }, (_, index) => index + 1),
  18,
  20,
  22,
  24,
  28,
  32,
  36,
  40,
  44,
  48,
];

/** Past this many characters a card needs a wider column to keep a figure readable. */
export const KPI_WIDE_LENGTH = 10;

/**
 * Past this many characters a figure shrinks on its own. Up to it, the figures
 * of a grid share the size of the longest, so none reads as ranked above
 * another; one very long value would otherwise make all of them unreadable.
 */
export const KPI_SHARED_LENGTH = 16;

/** A value without a digit is a phrase once it is longer than this. */
const WORDS_MAX = 12;
/** A word of a sentence this long is sized to the card rather than left to spill. */
const LONG_WORD = 8;
/** Currencies and units written beside a figure: "₫", "US$", "triệu". */
const UNIT_MAX = 5;

export interface KpiFit {
  /** The `data-ak-len` size this value needs; 0 leaves it at the heading size. */
  length: number;
  /** A sentence, split on its spaces, that may wrap between these words. */
  words?: string[];
}

/** A wide glyph counts for one and three quarters. */
function measure(text: string): number {
  const glyphs = [...text];
  if (glyphs.length === 0) return 0;
  const wide = glyphs.filter((glyph) => /[MWmw%@]/u.test(glyph)).length;
  const length = glyphs.length + Math.ceil(wide * 0.75);
  return KPI_FIT_LENGTHS.find((size) => size >= length) ?? (KPI_FIT_LENGTHS.at(-1) as number);
}

export function kpiFit(value: string): KpiFit {
  if (!/\d/u.test(value)) {
    return { length: [...value].length > WORDS_MAX ? 0 : measure(value) };
  }
  const words = value.trim().split(/[ \t\r\n]+/u);
  // "1 250 000" is one number, however its groups are spaced.
  const spacedGroups = /\d \d{3}(?!\d)/u.test(value);
  const figure =
    spacedGroups ||
    (words.length <= 3 && words.every((word) => /\d/u.test(word) || [...word].length <= UNIT_MAX));
  if (figure) return { length: measure(value) };
  const longest = Math.max(...words.map((word) => (/\d/u.test(word) ? measure(word) : 0)));
  return { length: longest > LONG_WORD ? longest : 0, words };
}
