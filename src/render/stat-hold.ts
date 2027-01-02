/** Every stat list opens with this. */
export const STAT_HOLD_MARKUP = 'class="ak-stats"';

// Twelve figures are at most four rows on a sheet, which can be moved whole.
const SHORT = '.ak-stats:not(:has(>:nth-child(13)))';
// A longer list has to run over. A grid lets a sheet cut through its cards there,
// so it is set as wrapping rows on paper.
const LONG = '.ak-stats:has(>:nth-child(13))';

/** On paper no figure card is cut in two, and a short list is held whole. */
export const STAT_HOLD_CSS = `@media print{.ak-stat{break-inside:avoid}
${SHORT}{break-inside:avoid}
${LONG}{display:flex;flex-wrap:wrap}
${LONG}>.ak-stat{flex:1 1 180px}
${LONG}[data-ak-wide]>.ak-stat{flex-basis:min(100%,18rem)}}`;
