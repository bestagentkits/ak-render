/**
 * What the stylesheet draws around slide text and table cells. `styles.ts`
 * writes these into CSS and `rows.ts` measures with them, so a box cannot grow
 * on screen without the fit check knowing.
 *
 * Lengths are stage units unless the name ends in `Em`.
 */

/** Table cells; the header is uppercase, spaced and never below `headMin`. */
export const CELL = {
  x: 8,
  y: 6,
  headScale: 0.82,
  headMin: 13.5,
  headSpacingEm: 0.06,
  headRule: 2,
  rule: 1,
} as const;

/** Numbered agenda rows. */
export const AGENDA = { indentEm: 2.6, padEm: 0.2, rule: 1, basis: 104 } as const;

/** How far a comparison card reaches past the sides of its column's frame. */
export const CARD_REACH = 8;

/** Comparison cards: a ruled heading over hairline rows. */
export const COMPARISON = {
  side: 16,
  /** Above and below the words; with the outline's 6 px this matches the sides. */
  padY: 16,
  /** Above and below each row under the heading, the last one excepted below. */
  rowPad: 10,
  headGapEm: 0.7,
  headPadEm: 0.45,
  headRule: 3,
  rowRule: 1,
} as const;

/** Process and roadmap cards: a heading over smaller detail lines. */
export const CARD = { scale: 0.86, min: 16, gapEm: 0.6 } as const;
export const PROCESS_TOP = 28;
export const ROADMAP = { top: 56, rule: 6, side: 20, bottom: 16 } as const;

/** The accent bar above a quotation's source. */
export const ATTRIBUTION = { bar: 3, gap: 14 } as const;

/** Letter spacing of the uppercase kicker. */
export const KICKER_SPACING_EM = 0.18;
