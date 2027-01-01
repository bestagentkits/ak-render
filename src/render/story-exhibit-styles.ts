/**
 * The sheet for the blocks a story holds: its figures, chart, quote or table.
 * They sit in the story's reading column, a step quieter than the same block on
 * the open page, so the headline stays the loudest thing in the article. A page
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

export const STORY_CHART_CSS = [
  '@media screen and (min-width:561px){@container ak-chart (max-width:719px){',
  `${CHARTED}>svg:not(.ak-chart-compact){display:none}`,
  `${CHARTED}>svg.ak-chart-compact{display:block;min-width:0;max-width:420px;margin-inline:auto}`,
  '}}',
].join('\n');

export const STORY_EXHIBIT_CSS = [
  // Words may break here only when nothing else fits, so a table column keeps
  // its words whole although the story around it breaks anywhere.
  `.ak-story-exhibits{display:flex;flex-direction:column;gap:${unit(2)};min-width:0;overflow-wrap:break-word}`,
  `.ak-story-exhibits > .ak-block,.ak-story-exhibits > [data-ak-when] > .ak-block{min-width:0;margin:0}`,
  `.ak-story-exhibits .ak-section-head{margin-bottom:${unit(1)}}`,
  `.ak-story-exhibits .ak-section-head :is(h3,h4){font-size:1.05rem;line-height:1.3;letter-spacing:0}`,
  // Figures run as many across as the column holds, two even on a phone.
  `.ak-story-exhibits .ak-stats{grid-template-columns:repeat(auto-fit,minmax(min(100%,8.5rem),1fr))}`,
  `.ak-story-exhibits .ak-stat{padding:${unit(1.5)} ${unit(2)}}`,
  `.ak-story-exhibits .ak-stat dd{font-size:calc(var(--ak-font-size-base) * 1.75);overflow-wrap:anywhere}`,
  `.ak-story-exhibits figure[data-ak-kind]{padding:${unit(2)}}`,
  `.ak-story-exhibits .ak-quote p{font-size:calc(var(--ak-font-size-base) * 1.15)}`,
  // A story column is narrower than the page, so its tables sit tighter and take
  // the column's width instead of the page table's minimum.
  `.ak-story-exhibits .ak-table-wrap table{min-width:0;font-size:.875em}`,
  `.ak-story-exhibits .ak-table-wrap :is(th,td){padding-inline:${unit(1)}}`,
  `.ak-story-exhibits .ak-table-wrap thead th{letter-spacing:.04em}`,
  `@media print{.ak-story-exhibits > .ak-block{break-inside:avoid}}`,
].join('\n');
