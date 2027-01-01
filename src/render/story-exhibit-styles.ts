/**
 * The sheet for the blocks a story holds: its figures, chart, quote or table.
 * They sit in the story's reading column, a step quieter than the same block on
 * the open page, so the headline stays the loudest thing in the article. A
 * figure is never set larger than that headline, in any theme or width, and a
 * long one takes a row of its own rather than break inside its digits. A page
 * whose stories hold nothing carries none of it.
 */

import { OFF_SLIDE, storySeparator, wholeInStill } from './style-units.js';

/** Opens the exhibits of a story; its presence turns on this sheet. */
export const STORY_EXHIBIT_MARKUP = 'class="ak-story-exhibits"';

const unit = (factor: number): string => `calc(var(--ak-space-unit) * ${factor})`;

/** Marks exhibits that hold a chart; its presence turns on the chart rule. */
export const STORY_CHART_MARKUP = `${STORY_EXHIBIT_MARKUP} data-ak-charted`;

// A drawing scales its labels down with its box, and a story column is rarely
// wide enough for the full-page one: its 800 units print 10.5px labels below
// 10px under an 800px plot, and the narrow drawing's 360 units do so under
// 267px, where the slim one of 220 units takes over.
const FIGURE_IN_STORY = '.ak-story-exhibits[data-ak-charted] .ak-chart';
// Bars and plots start at the title's edge, and the legend, the notes and the
// rule over the data table end where they do. A round drawing stays centred.
const EDGED = `${FIGURE_IN_STORY}[data-ak-compact]:not([data-ak-kind="pie"],[data-ak-kind="donut"],[data-ak-kind="gauge"])`;
const CHARTED = `${FIGURE_IN_STORY}[data-ak-compact] .ak-chart-canvas`;
// Kinds drawn on an 800-unit frame; one with too many bars for a narrow drawing
// keeps it at full size and scrolls.
const WIDE_KINDS = ['bar', 'line', 'area', 'scatter', 'histogram', 'stacked-bar', 'stacked-bar-100']
  .map((kind) => `[data-ak-kind="${kind}"]`)
  .join(',');

/** The label of a figure a story holds. */
const LABEL = '.ak-story-exhibits .ak-stats .ak-stat dt';

/** A story's figure size before the headline above it caps it. */
const FIGURE = 'calc(var(--ak-font-size-base) * 1.75)';

export const STORY_CHART_CSS = [
  `${CHARTED}>svg.ak-chart-slim{display:none}`,
  '@media screen{',
  `${EDGED} > :not(figcaption,.ak-details[open]){max-width:420px}`,
  `${EDGED} .ak-chart-canvas>svg.ak-chart-compact{margin-inline:0 auto}`,
  `${FIGURE_IN_STORY}:not([data-ak-compact]):is(${WIDE_KINDS}) .ak-chart-canvas>svg{min-width:800px}`,
  '@container ak-chart (max-width:799px){',
  `${CHARTED}>svg:not(.ak-chart-compact){display:none}`,
  `${CHARTED}>svg.ak-chart-compact{display:block;min-width:0;max-width:420px;margin-inline:auto}`,
  `${CHARTED}>svg.ak-chart-slim{display:none}`,
  '}',
  '@container ak-chart (max-width:266px){',
  `${CHARTED}>svg.ak-chart-compact:not(.ak-chart-slim){display:none}`,
  `${CHARTED}>svg.ak-chart-slim{display:block;min-width:163px;max-width:257px}`,
  '}}',
  // A note's number is a label too.
  `${FIGURE_IN_STORY} .ak-chart-compact .ak-chart-note-number{font-size:13.5px}`,
].join('\n');

/** Marks exhibits that hold figure cards; inside a tag it turns on their rules. */
export const STORY_KPI_ATTRIBUTE = 'data-ak-holds="kpi"';

// The card's own fit rules read this size, so a value too wide for its card
// still shrinks to one line.
export const STORY_KPI_CSS = [
  // A theme that tapes its cards reaches above them; the tape clears the text.
  `.ak-story > .ak-story-exhibits[data-ak-holds="kpi"]:has(> :first-child .ak-kpi-grid)${OFF_SLIDE}{margin-top:calc(var(--ak-space-unit) * 2)}`,
  `.ak-story-exhibits .ak-kpi-grid > .ak-kpi-card{--ak-kpi-size:var(--ak-figure)}`,
  `.ak-story-exhibits .ak-kpi-grid > .ak-kpi-card > .ak-kpi-value:not([data-ak-len]){font-size:var(--ak-kpi-size)}`,
].join('\n');

export const STORY_EXHIBIT_CSS = [
  // Evidence is set off from the words around it, and from the next story.
  `.ak-story > .ak-story-exhibits${OFF_SLIDE}{margin-block:${unit(1)}}`,
  storySeparator('.ak-story-exhibits'),
  // Words may break here only when nothing else fits, so a table column keeps
  // its words whole although the story around it breaks anywhere.
  `.ak-story-exhibits{display:flex;flex-direction:column;gap:${unit(2)};min-width:0;overflow-wrap:break-word}`,
  // The broadsheet's last column sizes a story to its contents; one that holds
  // figures takes the whole column, so they are not drawn narrower than it.
  `@media (min-width:1100px){.ak-broadsheet[data-regions~="secondary"] .ak-bs-aside > .ak-story:has(> .ak-story-exhibits){align-self:stretch}}`,
  `.ak-story-exhibits > .ak-block,.ak-story-exhibits > [data-ak-when] > .ak-block{min-width:0;margin:0}`,
  `.ak-story-exhibits .ak-section-head{margin-bottom:${unit(1)}}`,
  `.ak-story-exhibits .ak-section-head :is(h3,h4){font-size:1.05rem;line-height:1.3;letter-spacing:0}`,
  // Each cap is the smallest size the headline of that story can take.
  `.ak-story-exhibits{--ak-figure:min(${FIGURE},clamp(1.35rem,2.6vw,1.95rem))}`,
  `.ak-story[data-prominence="lead"] .ak-story-exhibits{--ak-figure:min(${FIGURE},1.6rem)}`,
  `.ak-story[data-prominence="brief"] .ak-story-exhibits{--ak-figure:1.12rem}`,
  // The aside is the narrow third column with a middle column or a rail. A
  // brief's headline is smaller still, so its figures keep their own cap.
  `@media (min-width:1100px){.ak-broadsheet:is([data-regions~="secondary"],[data-regions~="rail"]) .ak-bs-aside .ak-story:not([data-prominence="brief"]) .ak-story-exhibits{--ak-figure:min(${FIGURE},clamp(1.2rem,1.7vw,1.5rem))}}`,
  // Figures run as many across as the column holds, two on a phone when they
  // are short. A flex item is never narrower than its longest word, so a long
  // figure moves to its own row.
  `.ak-story-exhibits .ak-stats{display:flex;flex-wrap:wrap}`,
  `.ak-story-exhibits .ak-stats > .ak-stat{flex:1 1 8.5rem;max-width:100%;padding:${unit(1.5)} ${unit(2)}}`,
  // A flex label is never narrower than its longest word, which the cell then
  // clips. As a block it still widens its cell first, and breaks a word only
  // when the column is narrower than the word. The dot or icon hangs beside it.
  `${LABEL}{display:block;position:relative;padding-inline-start:calc(.4rem + .6em)}`,
  `${LABEL}::before{position:absolute;inset-inline-start:0;top:calc(.5lh - .2rem)}`,
  // An icon is 1.05em wide and stands .6em before the label.
  `${LABEL}:has(> .ak-icon){padding-inline-start:1.65em;text-indent:-1.65em}`,
  `${LABEL} > .ak-icon{display:inline-block;vertical-align:middle;margin-inline-end:.6em}`,
  // A linked figure is as wide as its text until the column is narrower.
  `.ak-story-exhibits .ak-stats .ak-stat dd > a{width:max-content;max-width:100%;overflow-wrap:anywhere}`,
  // The extra classes outrank the larger figures of a theme.
  `.ak-story-exhibits .ak-stats .ak-stat dd{font-size:var(--ak-figure)}`,
  `.ak-story-exhibits figure[data-ak-kind]{padding:${unit(2)}}`,
  `.ak-story-exhibits .ak-quote p{font-size:calc(var(--ak-font-size-base) * 1.15)}`,
  // A story column is narrower than the page, so its tables sit tighter and take
  // the column's width instead of the page table's minimum.
  `.ak-story-exhibits .ak-table-wrap table{min-width:0;font-size:.875em}`,
  `.ak-story-exhibits .ak-table-wrap :is(th,td){padding-inline:${unit(1)}}`,
  `.ak-story-exhibits .ak-table-wrap thead th{letter-spacing:.04em}`,
  // A story column cannot be scrolled in a picture of the whole page. In the
  // narrow columns, a table of five columns or more sits tighter too.
  wholeInStill(
    '.ak-story-exhibits',
    ':is(.ak-bs-secondary,.ak-bs-aside) .ak-story-exhibits table:has(thead tr>:nth-child(5))',
  ),
  `@media print{.ak-story-exhibits > .ak-block{break-inside:avoid}}`,
].join('\n');
