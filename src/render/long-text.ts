/**
 * Text that can be longer than the room a plain `stats` block or a `quote`
 * attribution has: a figure such as "$1,250,000", or a word with no place to
 * break. A figure never breaks inside a number. It stays whole and shrinks to
 * its cell, a phrase wraps only between its words, and a word with nowhere to
 * break is broken rather than clipped. A page with nothing this long carries
 * none of it.
 */

import {
  STAT_FIGURE,
  STAT_FIGURE_PHONE,
  STAT_FIGURE_WIDE,
  STAT_HEADLINE,
  STAT_HEADLINE_PHONE,
} from './style-units.js';

/** Opens a stats list that holds long text; its presence turns on `stat-fit`. */
export const STAT_FIT_MARKUP = 'class="ak-stats" data-ak-fit';
/** Marks an attribution with a long word; its presence turns on `quote-break`. */
export const QUOTE_BREAK_MARKUP = 'data-ak-break="cite"';

/** Widths are counted in quarters of an em of the figure's own size. */
const QUARTER = 4;
/**
 * A value is long when it is wider than three ems, which is about what the
 * narrowest cells of a stats list hold.
 */
const LONG = 3 * QUARTER;
/** The sizes the sheet has a rule for: finer where figures usually fall. */
const SIZES: readonly number[] = [
  ...Array.from({ length: 20 }, (_, index) => LONG + 1 + index),
  ...Array.from({ length: 16 }, (_, index) => 34 + index * 2),
  ...Array.from({ length: 8 }, (_, index) => 68 + index * 4),
];
/**
 * Up to this width the figures of one list share the size of the longest, so
 * none reads as ranked above another; one very long value would otherwise make
 * all of them unreadable.
 */
const SHARED = 40;
/** Past this width a figure needs a wider column than the list usually gives. */
const WIDE = 20;
/** A word without a digit that is longer than this is broken, not shrunk. */
const WORD_MAX = 24;
/**
 * A plain word this short beside a number, as in "47 min" or "3.1 times", is its
 * unit: the phrase wraps before it, so it does not decide that a value is long.
 */
const UNIT_WORD = 6;
/** Glyphs a label word and an attribution word can have before they may spill. */
const LABEL_WORD = 12;
const CITE_WORD = 20;

/** An estimate in em of one glyph of a heading face, leaning wide. */
function glyphEm(glyph: string): number {
  if (/[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFF60]/u.test(glyph)) return 1.05;
  if (/[MWmw@#]/u.test(glyph)) return 1.05;
  if (glyph === '%') return 0.92;
  if (/[.,:;'!| ijlI]/u.test(glyph)) return 0.45;
  if (/\p{Lu}/u.test(glyph)) return 0.8;
  return /\p{Ll}/u.test(glyph) ? 0.6 : 0.65;
}

const words = (text: string): string[] => text.split(/\s+/u).filter((word) => word !== '');
const longerThan = (text: string, limit: number): boolean =>
  words(text).some((word) => [...word].length > limit);

interface Value {
  /** Quarters of an em the widest unbreakable run takes. */
  reach: number;
  /** `reach` when the value is long enough to be fitted, otherwise 0. */
  size: number;
  /** A run too long to shrink: it is broken where it must be. */
  broken: boolean;
  /** Digit groups spaced apart, as in "1 250 000", which are one number. */
  whole: boolean;
  figure: boolean;
}

const quarters = (run: string): number =>
  Math.ceil([...run].reduce((sum, glyph) => sum + glyphEm(glyph), 0) * QUARTER);

function measure(value: string): Value {
  const whole = /\d \d{3}(?!\d)/u.test(value);
  const figure = /\d/u.test(value);
  const runs = whole ? [value.trim()] : words(value);
  const widest = Math.max(0, ...runs.map(quarters));
  const decisive = runs.filter((run) => !figure || /\d/u.test(run) || [...run].length > UNIT_WORD);
  const long = Math.max(0, ...decisive.map(quarters)) > LONG;
  const broken = widest > (SIZES.at(-1) as number) || (!figure && longerThan(value, WORD_MAX));
  const reach = broken ? 0 : (SIZES.find((step) => step >= widest) as number);
  return { reach, size: long ? reach : 0, broken, whole, figure };
}

export interface StatFit {
  /** Attributes of the list, empty when nothing in it is long. */
  list: string;
  /** Attributes of each value, in item order. */
  values: readonly string[];
}

export function statFit(items: readonly { label: string; value: string }[]): StatFit {
  const values = items.map((item) => measure(item.value));
  const shared = Math.max(
    0,
    ...values.map((entry) => (entry.figure && entry.size <= SHARED ? entry.size : 0)),
  );
  const sizes = values.map((entry) => {
    if (entry.broken) return 0;
    if (!entry.figure || entry.size > SHARED || shared === 0) return entry.size;
    return Math.max(shared, entry.reach);
  });
  const long =
    sizes.some((size) => size > 0) ||
    values.some((entry) => entry.broken) ||
    items.some((item) => longerThan(item.label, LABEL_WORD));
  const wide = sizes.some((size) => size > WIDE);
  return {
    list: long ? ` data-ak-fit${wide ? ' data-ak-wide' : ''}` : '',
    values: sizes.map((size, index) => {
      if (size === 0) return '';
      return ` data-ak-em="${size}"${values[index]?.whole ? ' data-ak-whole' : ''}`;
    }),
  };
}

export const breaksAttribution = (cite: string): boolean => longerThan(cite, CITE_WORD);

// Scoped to the page's main element: a slide sizes its own figures.
const LIST = '.ak-main .ak-stats[data-ak-fit]';
const WIDE_LIST = '.ak-main .ak-stats[data-ak-wide]';
const HEADLINE = 'html[data-r-metrics="headline"]';
const FIGURE = `${LIST} > .ak-stat > dd[data-ak-em]`;

export const STAT_FIT_CSS = [
  // The cell is the measure its figure shrinks to, and never grows with it.
  `${LIST} > .ak-stat{min-width:0;container-type:inline-size}`,
  `${LIST} :is(dt,dd){overflow-wrap:anywhere}`,
  `${LIST} dt::before{flex:none}`,
  // A linked figure is its anchor. The sheet of linked figures may not be here,
  // so the anchor is named by its place.
  `${FIGURE},${FIGURE} > a{overflow-wrap:normal}`,
  `${FIGURE}[data-ak-whole]{white-space:nowrap}`,
  // A link keeps its 44px target below a fitted figure, not around its middle.
  `${FIGURE} > a{align-items:flex-start}`,
  // The size the theme gives a figure stays the cap.
  `${LIST}{--ak-stat-cap:${STAT_FIGURE}}`,
  `@media (min-width:769px){${LIST}{--ak-stat-cap:${STAT_FIGURE_WIDE}}}`,
  `${HEADLINE} ${LIST}{--ak-stat-cap:${STAT_HEADLINE}}`,
  `@media (max-width:480px){${LIST}{--ak-stat-cap:${STAT_FIGURE_PHONE}}${HEADLINE} ${LIST}{--ak-stat-cap:${STAT_HEADLINE_PHONE}}}`,
  // A browser that cannot compute the cap keeps the theme's own size.
  `@supports (font-size:calc(1px * pow(2,2))){${SIZES.map(
    (size) =>
      `${LIST} > .ak-stat > dd[data-ak-em="${size}"]{font-size:min(var(--ak-stat-cap),${((100 * QUARTER) / size).toFixed(2)}cqi)}`,
  ).join('')}}`,
  `@media (min-width:481px){${WIDE_LIST}{grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))}}`,
  `@media (max-width:480px){${WIDE_LIST}{display:grid;grid-template-columns:minmax(0,1fr)}}`,
].join('\n');

export const QUOTE_BREAK_CSS = [
  `.ak-quote cite[data-ak-break]{overflow-wrap:anywhere}`,
  `.ak-quote cite[data-ak-break]::before{flex:none}`,
].join('\n');
