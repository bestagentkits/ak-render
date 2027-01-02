import { OFF_SLIDE } from './style-units.js';

/** Every stat list opens with this. */
export const STAT_HOLD_MARKUP = 'class="ak-stats"';

// Twelve figures are at most four rows on a sheet, which can be moved whole.
const SHORT = '.ak-stats:not(:has(>:nth-child(13)))';
// A longer list has to run over. A sheet does not keep a title with the first row
// of a grid, so on paper the list is set as wrapping rows. A slide never runs
// over, and keeps the columns its layout gave it.
const LONG = `.ak-stats:has(>:nth-child(13))${OFF_SLIDE}`;

/**
 * A grid's columns of `cell`, as the share of the list one cell takes: as many
 * as fit, up to `most`. A row that is not full leaves the rest of it free, so a
 * figure stands under the one above. The large factor turns each comparison
 * into a switch without a container query.
 */
const share = (cell: string, most: number) =>
  `max(calc(100% / ${most}),${Array.from(
    { length: most - 1 },
    (_, at) => `min(calc(100% / ${at + 1}),calc((${cell} * ${at + 2} - 100%) * 10000))`,
  ).join(',')})`;

/** On paper no figure card is cut in two, and a short list is held whole. */
export const STAT_HOLD_CSS = `@media print{.ak-stat{break-inside:avoid}
${SHORT}{break-inside:avoid}
${LONG}{display:flex;flex-wrap:wrap}
${LONG}>.ak-stat{flex:0 0 ${share('180px', 6)};min-width:0}
${LONG}[data-ak-wide]>.ak-stat{flex-basis:${share('18rem', 4)}}}`;
