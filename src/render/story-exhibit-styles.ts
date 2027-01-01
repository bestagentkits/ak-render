/**
 * The sheet for the blocks a story holds: its figures, chart, quote or table.
 * They sit in the story's reading column, a step quieter than the same block on
 * the open page, so the headline stays the loudest thing in the article. A
 * figure is never set larger than that headline, in any theme or width, and a
 * long one takes a row of its own rather than break inside its digits. A page
 * whose stories hold nothing carries none of it.
 */

/** Opens the exhibits of a story; its presence turns on this sheet. */
export const STORY_EXHIBIT_MARKUP = 'class="ak-story-exhibits"';

const unit = (factor: number): string => `calc(var(--ak-space-unit) * ${factor})`;

/** Marks exhibits that hold a chart; its presence turns on the chart rule. */
export const STORY_CHART_MARKUP = `${STORY_EXHIBIT_MARKUP} data-ak-charted`;

// The full-page drawing scales its labels down with its box, and a story column
// is rarely wide enough to keep them readable. Phones already choose a drawing
// by whether the labels fit, so this only reaches wider screens.
const CHARTED = '.ak-story-exhibits[data-ak-charted] .ak-chart[data-ak-compact] .ak-chart-canvas';

/** A story's figure size before the headline above it caps it. */
const FIGURE = 'calc(var(--ak-font-size-base) * 1.75)';

export const STORY_CHART_CSS = [
  '@media screen and (min-width:561px){@container ak-chart (max-width:719px){',
  `${CHARTED}>svg:not(.ak-chart-compact){display:none}`,
  `${CHARTED}>svg.ak-chart-compact{display:block;min-width:0;max-width:420px;margin-inline:auto}`,
  '}}',
].join('\n');

/** Marks exhibits that hold figure cards; inside a tag it turns on their rules. */
export const STORY_KPI_ATTRIBUTE = 'data-ak-holds="kpi"';

// The card's own fit rules read this size, so a value too wide for its card
// still shrinks to one line.
export const STORY_KPI_CSS = [
  `.ak-story-exhibits .ak-kpi-grid > .ak-kpi-card{--ak-kpi-size:var(--ak-figure)}`,
  `.ak-story-exhibits .ak-kpi-grid > .ak-kpi-card > .ak-kpi-value:not([data-ak-len]){font-size:var(--ak-kpi-size)}`,
].join('\n');

export const STORY_EXHIBIT_CSS = [
  // Words may break here only when nothing else fits, so a table column keeps
  // its words whole although the story around it breaks anywhere.
  `.ak-story-exhibits{display:flex;flex-direction:column;gap:${unit(2)};min-width:0;overflow-wrap:break-word}`,
  `.ak-story-exhibits > .ak-block,.ak-story-exhibits > [data-ak-when] > .ak-block{min-width:0;margin:0}`,
  `.ak-story-exhibits .ak-section-head{margin-bottom:${unit(1)}}`,
  `.ak-story-exhibits .ak-section-head :is(h3,h4){font-size:1.05rem;line-height:1.3;letter-spacing:0}`,
  // Each cap is the smallest size the headline of that story can take.
  `.ak-story-exhibits{--ak-figure:min(${FIGURE},clamp(1.35rem,2.6vw,1.95rem))}`,
  `.ak-story[data-prominence="lead"] .ak-story-exhibits{--ak-figure:min(${FIGURE},1.6rem)}`,
  `.ak-story[data-prominence="brief"] .ak-story-exhibits{--ak-figure:1.12rem}`,
  `@media (min-width:1100px){.ak-broadsheet[data-regions~="secondary"] .ak-bs-aside .ak-story-exhibits{--ak-figure:min(${FIGURE},clamp(1.2rem,1.7vw,1.5rem))}}`,
  // Figures run as many across as the column holds, two on a phone when they
  // are short. A flex item is never narrower than its longest word, so a long
  // figure moves to its own row.
  `.ak-story-exhibits .ak-stats{display:flex;flex-wrap:wrap}`,
  `.ak-story-exhibits .ak-stats > .ak-stat{flex:1 1 8.5rem;max-width:100%;padding:${unit(1.5)} ${unit(2)}}`,
  // The extra classes outrank the larger figures of a theme.
  `.ak-story-exhibits .ak-stats .ak-stat dd{font-size:var(--ak-figure)}`,
  `.ak-story-exhibits figure[data-ak-kind]{padding:${unit(2)}}`,
  `.ak-story-exhibits .ak-quote p{font-size:calc(var(--ak-font-size-base) * 1.15)}`,
  // A story column is narrower than the page, so its tables sit tighter and take
  // the column's width instead of the page table's minimum.
  `.ak-story-exhibits .ak-table-wrap table{min-width:0;font-size:.875em}`,
  `.ak-story-exhibits .ak-table-wrap :is(th,td){padding-inline:${unit(1)}}`,
  `.ak-story-exhibits .ak-table-wrap thead th{letter-spacing:.04em}`,
  `@media print{.ak-story-exhibits > .ak-block{break-inside:avoid}}`,
].join('\n');
