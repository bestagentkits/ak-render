/**
 * Text that can be longer than the room it has: a figure such as "$1,250,000" in
 * a plain `stats` block, or a word with no place to break in one, in a `quote`
 * attribution, a hero line or a line of code. A figure never breaks inside a
 * number. It stays whole and shrinks to its cell, a phrase wraps only between its
 * words, and a word with nowhere to break is broken rather than clipped. A page
 * without such a block, or with nothing this long, carries none of the rules.
 */

import type { FaceWidths } from './figure-widths.js';
import {
  STAT_FIGURE,
  STAT_FIGURE_PHONE,
  STAT_FIGURE_WIDE,
  STAT_HEADLINE,
  STAT_HEADLINE_PHONE,
  STILL_MARK,
} from './style-units.js';

/** Opens a stats list that holds long text; its presence turns on `stat-fit`. */
export const STAT_FIT_MARKUP = 'class="ak-stats" data-ak-fit';
/** Marks an attribution with a long word; its presence turns on `quote-break`. */
export const QUOTE_BREAK_MARKUP = 'data-ak-break="cite"';

/** The classes of a hero; their presence turns on `hero-text`. */
export const HERO_MARKUP = 'ak-block ak-hero';

// The body only breaks a long word once it overflows, which does not narrow the
// room a flex item or a column sized to its text asks for. A hero is both, so
// its lines of text may break anywhere and never widen the page.
export const HERO_TEXT_CSS = '.ak-hero p{overflow-wrap:anywhere}';

/** The head every code panel opens with; its presence turns on `code-wrap`. */
export const CODE_MARKUP = 'class="ak-code-head"';

// A code line scrolls sideways while the page is read. A picture of the whole
// page and paper cannot be scrolled, so there the line wraps, and a numbered
// line wraps clear of the numbers.
const wrapped = (pre: string): string =>
  `${pre}{white-space:pre-wrap;overflow-wrap:anywhere}${pre}:has(.ak-line~.ak-line) .ak-line{display:inline-block;width:100%;padding-inline-start:3.6em;text-indent:-3.6em;vertical-align:top}${pre} .ak-line::before{text-indent:0}`;
// Printed from the page, paper carries no still mark; a slide has no `.ak-main`.
export const CODE_WRAP_CSS = `@media screen{${wrapped(`html[${STILL_MARK}] .ak-code pre`)}}@media print{${wrapped('.ak-main .ak-code pre')}}`;

/** Widths are counted in quarters of an em of the figure's own size. */
const QUARTER = 4;
/**
 * A value is long when it is wider than two and a half ems, about what the
 * narrowest cells of a stats list hold.
 */
const LONG = 10;
/**
 * The width, in ems of a figure, the narrowest cell of a stats list holds at the
 * largest size a bundled theme draws one. A wider word is split there, a short
 * one or a unit such as "month" included, so its value is fitted too.
 */
const HELD = 2.1;
/** The sizes the sheet has a rule for: finer where figures usually fall. */
const SIZES: readonly number[] = [
  ...Array.from({ length: 24 }, (_, index) => Math.ceil(HELD * QUARTER) + index),
  ...Array.from({ length: 16 }, (_, index) => 34 + index * 2),
  ...Array.from({ length: 8 }, (_, index) => 68 + index * 4),
];
/**
 * Up to this width the values of one list, worded ones such as "light + dark"
 * included, share the size of the widest, so none reads as ranked above another;
 * one very long value would otherwise make all of them unreadable.
 */
const SHARED = 34;
/** Past this width a figure needs a wider column than the list usually gives. */
const WIDE = 18;
/**
 * The widths, in ems of a figure, a list can name for a parent that sizes
 * itself to it. The last one holds the widest size.
 */
const ROOMS: readonly number[] = [3, 4, 5, 6, 7, 8, 10, 12, 16, 20, 24];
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

/** An estimate in em of one glyph of a face with no table, leaning wide. */
function wideEm(glyph: string): number {
  if (/[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFF60]/u.test(glyph)) return 1.05;
  if (/[MWmw@#]/u.test(glyph)) return 1.05;
  if (glyph === '%') return 0.92;
  if (glyph === '\u20ac') return 0.8;
  if (/[.,:;'!| ijlI]/u.test(glyph)) return 0.45;
  if (/\p{Lu}/u.test(glyph)) return 0.8;
  return /\p{Ll}/u.test(glyph) ? 0.6 : 0.65;
}

/**
 * The places a line can break. A no-break space, narrow or not, and a figure
 * space are not among them: they hold "12 500 000,00 \u20ac" together.
 */
const BREAKING = /[\t\n\f\r ]+/u;

const words = (text: string): string[] => text.split(BREAKING).filter((word) => word !== '');
const longerThan = (text: string, limit: number): boolean =>
  words(text).some((word) => [...word].length > limit);

/**
 * Holds together what reads as one figure, so a line breaks between the words
 * around it and never inside it: the digit groups of a spaced number such as
 * "1 250 000", and a currency or percent sign with its number, on either side.
 * A sign that already closes a number does not also open the next one.
 */
export const joinFigureParts = (value: string): string =>
  value
    .replace(/(?<!\d)\d{1,3}(?: \d{3})+(?!\d)/gu, (number) => number.replaceAll(' ', '\u00a0'))
    .replace(/(?<=\d) (?=[\p{Sc}%‰‱])/gu, '\u00a0')
    .replace(/(?<!\d[ \u00a0]?[\p{Sc}%‰‱]?)(?<=[\p{Sc}%‰‱]) (?=[-+−]?\d)/gu, '\u00a0');

// Tags and code spans of rendered prose, which stay as they are written.
const AS_WRITTEN = /(<code>[\s\S]*?<\/code>|<[^>]*>)/u;
const ISO_DATE = /(?<![\w-])\d{4}-\d{2}-\d{2}(?![\w-])/gu;

/**
 * Holds the figures and ISO dates of a table cell's rendered prose to one line:
 * a column is then never narrower than one, and no line breaks inside it.
 */
export const holdFigures = (html: string): string =>
  html
    .split(AS_WRITTEN)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : joinFigureParts(part).replace(ISO_DATE, '<span class="ak-whole">$&</span>'),
    )
    .join('');

interface Value {
  /**
   * Quarters of an em the widest unbreakable run takes, or 0 when the value has
   * no word to fit.
   */
  size: number;
  /** Wider than a cell holds at any width of the page, not just in a narrow one. */
  long: boolean;
  /** A run too long to shrink: it is broken where it must be. */
  broken: boolean;
}

function measure(value: string, widths: FaceWidths | undefined): Value {
  const ems = (run: string): number =>
    [...run].reduce((sum, glyph) => sum + (widths?.(glyph) ?? wideEm(glyph)), 0);
  // Sums of thousandths carry float error, which must not cost a whole step.
  const quarters = (run: string): number => Math.ceil(ems(run) * QUARTER - 1e-6);
  const figure = /\d/u.test(value);
  const runs = words(value);
  const widest = Math.max(0, ...runs.map(quarters));
  const decisive = runs.filter((run) => !figure || /\d/u.test(run) || [...run].length > UNIT_WORD);
  const long = Math.max(0, ...decisive.map(quarters)) > LONG;
  const held = runs.every((run) => ems(run) <= HELD);
  const broken = widest > (SIZES.at(-1) as number) || (!figure && longerThan(value, WORD_MAX));
  const fitted = !broken && (long || !held);
  return { size: fitted ? (SIZES.find((step) => step >= widest) as number) : 0, long, broken };
}

export interface StatFit {
  /** Attributes of the list, empty when nothing in it is long. */
  list: string;
  /** Attributes of each value, in item order. */
  values: readonly string[];
}

export function statFit(
  items: readonly { label: string; value: string }[],
  widths?: FaceWidths,
): StatFit {
  const values = items.map((item) => measure(item.value, widths));
  const shared = Math.max(0, ...values.map((entry) => (entry.size <= SHARED ? entry.size : 0)));
  // A value broken where it must be keeps the theme's size, as does every value
  // of a list with nothing to fit; one past the shared limit keeps its own.
  const sizes = values.map((entry) =>
    entry.broken ? 0 : entry.size > SHARED || shared === 0 ? entry.size : shared,
  );
  const long =
    values.some((entry) => entry.long || entry.broken) ||
    items.some((item) => longerThan(item.label, LABEL_WORD));
  const widest = Math.max(0, ...sizes);
  const room = widest === 0 ? undefined : ROOMS.find((ems) => ems * QUARTER >= widest);
  // A list with only a word that a narrow cell would split is a phrase list: it
  // is fitted where the cells have a fixed width, and left alone on a phone.
  const fit = long ? ' data-ak-fit' : widest > 0 ? ' data-ak-fit="phrase"' : '';
  return {
    list:
      fit === ''
        ? ''
        : `${fit}${room === undefined ? '' : ` data-ak-room="${room}"`}${widest > WIDE ? ' data-ak-wide' : ''}`,
    values: sizes.map((size) => (size === 0 ? '' : ` data-ak-em="${size}"`)),
  };
}

export const breaksAttribution = (cite: string): boolean => longerThan(cite, CITE_WORD);

// Scoped to the page's main element: a slide sizes its own figures.
const LIST = '.ak-main .ak-stats[data-ak-fit]';
const LONG_LIST = '.ak-main .ak-stats[data-ak-fit=""]';
const PHRASE_LIST = '.ak-main .ak-stats[data-ak-fit="phrase"]';
const WIDE_LIST = '.ak-main .ak-stats[data-ak-wide]';
/** A list with a figure to fit. */
const SIZED = '.ak-stats[data-ak-room]';
const HEADLINE = 'html[data-r-metrics="headline"]';
const FIGURE = `${LIST} > .ak-stat > dd[data-ak-em]`;

/**
 * Each cell is the measure its figure shrinks to. Containment hides what a cell
 * holds from a parent that sizes itself to the list, so the list names the
 * width it asks for there: its longest figure at the size the theme gives it.
 */
const FIT_RULES = [
  `.ak-main ${SIZED}:not([data-ak-fit="phrase"]) > .ak-stat{container-type:inline-size}`,
  // Two columns on a phone size to their words, which containment would stop.
  `@media (min-width:481px){${PHRASE_LIST} > .ak-stat{container-type:inline-size}}`,
  ...ROOMS.map(
    (ems) =>
      `.ak-main .ak-stats[data-ak-room="${ems}"] > .ak-stat{contain-intrinsic-inline-size:max(9rem,calc(var(--ak-stat-cap) * ${ems}))}`,
  ),
  ...SIZES.map(
    (size) =>
      `${LIST} > .ak-stat > dd[data-ak-em="${size}"]{font-size:min(var(--ak-stat-cap),${((100 * QUARTER) / size).toFixed(2)}cqi)}`,
  ),
].join('');

export const STAT_FIT_CSS = [
  // A cell never grows with its figure.
  `${LONG_LIST} > .ak-stat{min-width:0}`,
  `${LONG_LIST} :is(dt,dd){overflow-wrap:anywhere}`,
  `${LONG_LIST} dt::before{flex:none}`,
  // A linked figure is its anchor. The sheet of linked figures may not be here,
  // so the anchor is named by its place.
  `${FIGURE},${FIGURE} > a{overflow-wrap:normal}`,
  // A link keeps its 44px target below a fitted figure, not around its middle.
  `${FIGURE} > a{align-items:flex-start}`,
  // The size the theme gives a figure stays the cap.
  `${LIST}{--ak-stat-cap:${STAT_FIGURE}}`,
  `@media (min-width:769px){${LIST}{--ak-stat-cap:${STAT_FIGURE_WIDE}}}`,
  `${HEADLINE} ${LIST}{--ak-stat-cap:${STAT_HEADLINE}}`,
  `@media (max-width:480px){${LIST}{--ak-stat-cap:${STAT_FIGURE_PHONE}}${HEADLINE} ${LIST}{--ak-stat-cap:${STAT_HEADLINE_PHONE}}}`,
  // A browser that cannot compute the cap or name the list's width keeps the
  // theme's own size.
  `@supports (font-size:calc(1px * pow(2,2))) and (contain-intrinsic-inline-size:1px){${FIT_RULES}}`,
  // A stack that places the list at its own width still keeps it on the page.
  `.ak-main .ak-stack[data-align] > :has(${SIZED}){min-width:0;max-width:100%}`,
  `@media (min-width:481px){${WIDE_LIST}{grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))}}`,
  `@media (max-width:480px){${WIDE_LIST}{display:grid;grid-template-columns:minmax(0,1fr)}}`,
].join('\n');

export const QUOTE_BREAK_CSS = [
  `.ak-quote cite[data-ak-break]{overflow-wrap:anywhere}`,
  `.ak-quote cite[data-ak-break]::before{flex:none}`,
].join('\n');
