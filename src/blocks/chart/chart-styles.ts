/** Feature sheet for the chart block, including its data-table disclosure. */

import {
  PHONE_CHART_FONT,
  PHONE_TICK_LIFT,
  ROOM_STEP,
  ROOM_STEPS,
  SHEET_BESIDE,
  SHEET_CHART_FONT,
  SHEET_CHART_ROOM,
  SHEET_UNDER,
} from '../../render/chart-legibility.js';
import { scrollEdges } from '../../render/derived-variables.js';
import { disclosureSummary, TRANSITION } from '../../render/style-units.js';

/*
 * A phone draws chart text larger, so it can reach past the drawing's edge; the
 * SVG is padded by that much of its own width and the text is let into it.
 */
const PHONE_ROOM = (['start', 'end'] as const)
  .flatMap((side) =>
    Array.from({ length: ROOM_STEPS }, (_, index) => {
      const units = (index + 1) * ROOM_STEP;
      return `.ak-chart[data-ak-fit][data-ak-room-${side}="${index + 1}"] .ak-chart-canvas>svg:not(.ak-chart-compact){padding-${side === 'start' ? 'left' : 'right'}:${((100 * units) / (800 + units)).toFixed(2)}%}`;
    }),
  )
  .join('\n');

// The wide drawing on a sheet of paper, which is where a canvas this wide is.
const SHEET = '.ak-main .ak-chart[data-ak-sheet]';
const SHEET_WIDE = `${SHEET} .ak-chart-canvas>svg:not(.ak-chart-compact)`;

const SHEET_CSS = `@container ak-chart (max-width:685px) and (min-width:${SHEET_CHART_ROOM}px){${SHEET_WIDE}{display:block}
${SHEET}[data-ak-compact] .ak-chart-canvas>svg.ak-chart-compact{display:none}
${SHEET_WIDE} :is(.ak-chart-label:not(.ak-chart-label--row),.ak-chart-axis-title,.ak-chart-marker-label,.ak-chart-note-number,.ak-chart-value){font-size:${SHEET_CHART_FONT}px}
${SHEET_WIDE} .ak-chart-value{opacity:0}
${SHEET_WIDE} .ak-chart-value[data-ak-sheet]{opacity:1;paint-order:stroke;stroke:var(--ak-color-surface);stroke-width:3px;stroke-linejoin:round}
${SHEET_WIDE} .ak-chart-value[data-ak-sheet="under"]{translate:0 ${SHEET_UNDER}px}
${SHEET_WIDE} .ak-chart-value[data-ak-sheet="beside"]{text-anchor:start;translate:${SHEET_BESIDE.x}px ${SHEET_BESIDE.y}px}
${SHEET_WIDE} :is(.ak-chart-bar,.ak-chart-point,.ak-chart-heat):is(:hover,:focus-visible)+.ak-chart-value{opacity:1}
.ak-main .ak-chart[data-ak-kind="treemap"][data-ak-compact] .ak-chart-canvas>svg:not(.ak-chart-paper){display:none}
.ak-main .ak-chart[data-ak-kind="treemap"][data-ak-compact] .ak-chart-canvas>svg.ak-chart-paper{display:block;min-width:0}}`;

/**
 * On a page, between 560 and 685px of canvas the wide drawing's 800 units would
 * print 10.5px labels under 9px. From `SHEET_CHART_ROOM` it takes larger labels
 * where they fit (`sheetDrawing`); otherwise the narrow drawing stays,
 * and like its bars and plots it starts at the title's edge, a ring staying
 * centred. A slide has no `.ak-main` and keeps its own.
 *
 * On paper a chart is held whole, which pushes what follows it along, so on a
 * page with charts an accordion item's title is held to what follows, and the
 * colophon stands closer and keeps the last block with it. A sheet breaks
 * early for that only between siblings, so below the outline's width `.ak-main`
 * gives up its box, and so does a section the page ends in, which hands its
 * margin to its first child; a night band keeps its box, which is its ground.
 * The accordion is named by attribute, since a class selector is what tells
 * that its sheet was emitted.
 */
export const CHART_CSS = `.ak-chart{display:flex;flex-direction:column;gap:calc(var(--ak-space-unit) * 2);background:var(--ak-fill);border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);padding:calc(var(--ak-space-unit) * 3);box-shadow:var(--ak-elevation-card);--ak-c0:var(--ak-color-accent);--ak-c1:var(--ak-color-info);--ak-c2:var(--ak-color-success);--ak-c3:var(--ak-color-warning);--ak-c4:var(--ak-color-danger);--ak-c5:var(--ak-color-text-muted)}
@supports (color:oklch(from red l c h)){.ak-chart{--ak-c1:oklch(from var(--ak-color-accent) l max(c,.1) calc(h + 210));--ak-c2:oklch(from var(--ak-color-accent) l max(c,.1) calc(h + 120));--ak-c3:oklch(from var(--ak-color-accent) l max(c,.1) calc(h + 60));--ak-c4:oklch(from var(--ak-color-accent) l max(c,.1) calc(h + 290));--ak-c5:oklch(from var(--ak-color-accent) l max(c,.1) calc(h + 165))}}
.ak-chart svg{display:block;width:100%;height:auto;overflow:visible}
.ak-chart:is([data-ak-kind="pie"],[data-ak-kind="donut"]) svg{max-height:320px}
.ak-chart figcaption{font-family:var(--ak-font-heading);font-weight:600;font-size:calc(var(--ak-font-size-base) * 1.06);letter-spacing:-.01em;color:var(--ak-color-text)}
.ak-chart .ak-chart-s0{--ak-series:var(--ak-c0)}
.ak-chart .ak-chart-s1{--ak-series:var(--ak-c1)}
.ak-chart .ak-chart-s2{--ak-series:var(--ak-c2)}
.ak-chart .ak-chart-s3{--ak-series:var(--ak-c3)}
.ak-chart .ak-chart-s4{--ak-series:var(--ak-c4)}
.ak-chart .ak-chart-s5{--ak-series:var(--ak-c5)}
.ak-chart .ak-chart-bar:not([fill]),.ak-chart .ak-chart-slice{fill:var(--ak-series,var(--ak-c0))}
.ak-chart .ak-chart-bar,.ak-chart .ak-chart-slice{${TRANSITION}}
.ak-chart .ak-chart-slice{stroke:var(--ak-color-surface);stroke-width:3}
.ak-chart .ak-chart-slice:hover,.ak-chart .ak-chart-slice:focus-visible{opacity:.72}
.ak-chart svg:has(.ak-chart-bar:is(:hover,:focus-visible)) .ak-chart-bar:not(:hover,:focus-visible){opacity:.38}
.ak-chart-canvas{overflow-x:auto;overscroll-behavior-x:contain}
.ak-chart:is([data-ak-kind="bar"],[data-ak-kind="line"],[data-ak-kind="area"]) .ak-chart-canvas svg{min-width:560px}
.ak-chart .ak-chart-stop{stop-color:var(--ak-series,var(--ak-c0));stop-opacity:.34}
.ak-chart .ak-chart-stop--end{stop-opacity:0}
.ak-chart .ak-chart-stop--bar{stop-opacity:1}
.ak-chart .ak-chart-stop--bar.ak-chart-stop--end{stop-opacity:.62}
.ak-chart .ak-chart-value{fill:var(--ak-color-text);font-family:var(--ak-font-mono);font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;opacity:0;pointer-events:none;${TRANSITION}}
.ak-chart :is(.ak-chart-bar,.ak-chart-point):is(:hover,:focus-visible) + .ak-chart-value{opacity:1}
.ak-chart .ak-chart-line{fill:none;stroke:var(--ak-series,var(--ak-c0));stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round}
.ak-chart .ak-chart-point{fill:var(--ak-color-surface);stroke:var(--ak-series,var(--ak-c0));stroke-width:2.25;${TRANSITION}}
.ak-chart .ak-chart-point:hover,.ak-chart .ak-chart-point:focus-visible{fill:var(--ak-series,var(--ak-c0));stroke-width:5;stroke-opacity:.35}
.ak-chart .ak-chart-area{stroke:none}
.ak-chart .ak-chart-axis{stroke:color-mix(in srgb,var(--ak-color-text) 28%,var(--ak-color-border));stroke-width:1}
.ak-chart .ak-chart-grid{stroke:var(--ak-color-border);stroke-width:1;stroke-dasharray:1 5;stroke-linecap:round}
.ak-chart .ak-chart-track{fill:color-mix(in srgb,var(--ak-color-text) 7%,var(--ak-color-surface))}
.ak-chart .ak-chart-label{fill:var(--ak-color-text-muted);font-family:var(--ak-font-mono);font-size:10.5px;font-variant-numeric:tabular-nums}
.ak-chart .ak-chart-label--row{fill:var(--ak-color-text);font-family:var(--ak-font-body);font-size:13px;font-weight:500}
.ak-chart .ak-chart-total{fill:var(--ak-color-text);font-family:var(--ak-font-heading);font-size:26px;font-weight:700;letter-spacing:-.02em}
.ak-chart :focus-visible{outline:2px solid var(--ak-color-accent)}
.ak-chart-legend{display:flex;flex-wrap:wrap;gap:.5em 1.4em;list-style:none;margin:0;padding:0;font-size:.82rem;color:var(--ak-color-text-muted)}
.ak-chart:is([data-ak-kind="pie"],[data-ak-kind="donut"]) .ak-chart-legend{justify-content:center}
.ak-chart-legend li{display:inline-flex;align-items:center;gap:.5em}
.ak-chart-swatch{width:.7em;height:.7em;border-radius:2px;background:var(--ak-series,var(--ak-c0))}
.ak-details{border-top:var(--ak-border-width) solid var(--ak-color-border);padding-top:calc(var(--ak-space-unit) * 1.5);margin-top:calc(var(--ak-space-unit) * -.5)}
${disclosureSummary('.ak-details')}
.ak-chart-table-scroll{overflow-x:auto;overscroll-behavior-x:contain}
.ak-details table{font-size:.85rem;border:var(--ak-border-width) solid var(--ak-color-border)}
.ak-details caption{font-size:.8rem}
@media (max-width:768px){.ak-details summary{min-height:44px}}
.ak-chart:is([data-ak-kind="scatter"],[data-ak-kind="histogram"],[data-ak-kind="stacked-bar"],[data-ak-kind="stacked-bar-100"],[data-ak-kind="waterfall"],[data-ak-kind="heatmap"],[data-ak-kind="funnel"],[data-ak-kind="treemap"]) .ak-chart-canvas svg{min-width:560px}
.ak-chart[data-ak-kind="gauge"] svg{max-height:320px}
.ak-chart[data-ak-compact] .ak-chart-canvas{container:ak-chart/inline-size}
.ak-chart .ak-chart-canvas>:is(.ak-chart-compact,.ak-chart-paper){display:none}
html .ak-chart[data-ak-compact] :is(.ak-chart-compact,.ak-chart-paper) .ak-chart-label{font-size:13.5px}
html .ak-chart[data-ak-compact] :is(.ak-chart-compact,.ak-chart-paper) .ak-chart-label--row{font-size:14px}
html .ak-chart[data-ak-compact] .ak-chart-compact .ak-chart-value{font-size:13px}
html .ak-chart[data-ak-compact] .ak-chart-compact .ak-chart-total{font-size:36px}
html .ak-chart[data-ak-compact] .ak-chart-compact .ak-chart-total--long{font-size:30px}
html .ak-chart[data-ak-compact] .ak-chart-compact .ak-chart-total--longest{font-size:20px}
html .ak-chart[data-ak-compact] :is(.ak-chart-compact,.ak-chart-paper) :is(.ak-chart-axis-title,.ak-chart-marker-label,.ak-chart-value--shown,.ak-chart-cell-value){font-size:13.5px}
html .ak-chart[data-ak-compact] :is(.ak-chart-compact,.ak-chart-paper) .ak-chart-cell-label{font-size:14px}
.ak-chart .ak-chart-compact .ak-chart-value--shown{opacity:1}
.ak-chart .ak-chart-compact .ak-chart-area{fill:var(--ak-series,var(--ak-c0));fill-opacity:.16}
.ak-chart .ak-chart-dot{fill:var(--ak-series,var(--ak-c0))}
@media screen and (max-width:360px){.ak-chart[data-ak-compact]{padding-inline:calc(var(--ak-space-unit) * 2)}}
@container ak-chart (max-width:559px){.ak-chart .ak-chart-canvas>svg:not(.ak-chart-compact){display:none}
.ak-chart[data-ak-compact] .ak-chart-canvas>svg.ak-chart-compact{display:block;min-width:0;max-width:420px;margin-inline:auto}}
@container ak-chart (max-width:685px) and (not (max-width:559px)){.ak-main .ak-chart .ak-chart-canvas>svg:not(.ak-chart-compact){display:none}
.ak-main .ak-chart[data-ak-compact] .ak-chart-canvas>svg.ak-chart-compact:not(.ak-chart-slim){display:block;min-width:0;max-width:420px;margin-inline:auto}}
.ak-main .ak-chart[data-ak-compact]:not([data-ak-kind="donut"],[data-ak-kind="gauge"]) .ak-chart-canvas>svg.ak-chart-compact{margin-inline:0 auto}
@media screen and (max-width:560px){@container ak-chart (max-width:559px){.ak-chart[data-ak-fit="labels"] .ak-chart-canvas>svg:not(.ak-chart-compact){display:block}
.ak-chart[data-ak-fit="labels"] .ak-chart-canvas>svg.ak-chart-compact{display:none}}}
.ak-chart .ak-chart-axis-title{fill:var(--ak-color-text-muted);font-family:var(--ak-font-mono);font-size:10.5px;letter-spacing:.06em;text-transform:uppercase}
.ak-chart .ak-chart-value--halo{paint-order:stroke;stroke:var(--ak-color-surface);stroke-width:3px;stroke-linejoin:round}
.ak-chart .ak-chart-up{--ak-series:var(--ak-color-success)}
.ak-chart .ak-chart-down{--ak-series:var(--ak-color-danger)}
.ak-chart .ak-chart-net{--ak-series:color-mix(in srgb,var(--ak-color-text) 72%,var(--ak-color-surface))}
.ak-chart .ak-chart-connector{stroke:color-mix(in srgb,var(--ak-color-text) 40%,var(--ak-color-border));stroke-width:1;stroke-dasharray:3 3}
.ak-chart .ak-chart-h0{--ak-heat:.16}
.ak-chart .ak-chart-h1{--ak-heat:.34}
.ak-chart .ak-chart-h2{--ak-heat:.52}
.ak-chart .ak-chart-h3{--ak-heat:.74}
.ak-chart .ak-chart-h4{--ak-heat:1}
.ak-chart .ak-chart-heat{fill:var(--ak-c0);fill-opacity:var(--ak-heat,1);${TRANSITION}}
.ak-chart .ak-chart-heat:is(:hover,:focus-visible){stroke:var(--ak-color-text);stroke-width:1.5}
.ak-chart .ak-chart-heat-swatch{--ak-series:var(--ak-c0);opacity:var(--ak-heat,1)}
.ak-chart .ak-chart-cell{fill:color-mix(in srgb,var(--ak-series,var(--ak-c0)) 22%,var(--ak-color-surface));stroke:var(--ak-series,var(--ak-c0));stroke-width:1.5;${TRANSITION}}
.ak-chart .ak-chart-cell:is(:hover,:focus-visible){fill:color-mix(in srgb,var(--ak-series,var(--ak-c0)) 38%,var(--ak-color-surface))}
.ak-chart .ak-chart-cell-label{fill:var(--ak-color-text);font-family:var(--ak-font-body);font-size:13px;font-weight:600;pointer-events:none}
.ak-chart .ak-chart-cell-value{fill:var(--ak-color-text-muted);font-family:var(--ak-font-mono);font-size:11px;font-variant-numeric:tabular-nums;pointer-events:none}
.ak-chart :is(.ak-chart-heat,.ak-chart-cell):is(:hover,:focus-visible) + .ak-chart-value{opacity:1}
.ak-chart .ak-chart-target{stroke:var(--ak-color-text);stroke-width:2.5;stroke-linecap:round}
.ak-chart .ak-chart-marker-rule{stroke:var(--ak-color-text-muted);stroke-width:1.25;stroke-dasharray:4 4}
.ak-chart .ak-chart-marker-label{fill:var(--ak-color-text);font-family:var(--ak-font-mono);font-size:10.5px;letter-spacing:.04em;text-transform:uppercase}
.ak-chart .ak-chart-note-dot{fill:var(--ak-color-accent);stroke:var(--ak-color-surface);stroke-width:2}
.ak-chart .ak-chart-note-number{fill:var(--ak-color-accent-contrast);font-family:var(--ak-font-mono);font-size:11px;font-weight:700;pointer-events:none}
.ak-chart-notes{margin:0;padding-left:1.6em;font-size:.86rem;color:var(--ak-color-text);display:grid;gap:.25em}
.ak-chart-notes li::marker{font-family:var(--ak-font-mono);font-weight:700;color:var(--ak-color-accent)}
.ak-chart-note-at{color:var(--ak-color-text-muted);font-family:var(--ak-font-mono);font-size:.8em;font-variant-numeric:tabular-nums}
.ak-chart .ak-chart-area--wash{opacity:.55}
.ak-chart[data-ak-labels] .ak-chart-canvas>svg:not(.ak-chart-compact) .ak-chart-value{opacity:1;paint-order:stroke;stroke:var(--ak-color-surface);stroke-width:3px;stroke-linejoin:round}
${SHEET_CSS}
@media (max-width:768px){.ak-chart-canvas{--ak-fill:transparent}
${scrollEdges('.ak-chart-canvas')}}
@media (max-width:560px){.ak-chart[data-ak-fit] .ak-chart-canvas{padding-top:18px;padding-bottom:14px;background:none;animation:none}
.ak-chart[data-ak-fit] .ak-chart-canvas svg{min-width:0}
html .ak-chart[data-ak-fit][data-ak-kind] .ak-chart-canvas>svg:not(.ak-chart-compact) :is(.ak-chart-label,.ak-chart-value,.ak-chart-axis-title){font-size:${PHONE_CHART_FONT}px}
.ak-chart[data-ak-fit] .ak-chart-canvas>svg:not(.ak-chart-compact) .ak-chart-label[text-anchor="middle"]{translate:0 10px}
.ak-chart[data-ak-fit] .ak-chart-canvas>svg:not(.ak-chart-compact) .ak-chart-label[text-anchor="end"]{translate:0 -${PHONE_TICK_LIFT}px}
.ak-chart[data-ak-fit] .ak-chart-canvas>svg:not(.ak-chart-compact) .ak-chart-axis-title[text-anchor="start"]{translate:0 -32px}
.ak-chart[data-ak-fit] .ak-chart-canvas>svg:not(.ak-chart-compact) .ak-chart-axis-title[text-anchor="middle"]{translate:0 22px}
.ak-chart[data-ak-fit="axis"] .ak-chart-canvas>svg:not(.ak-chart-compact) .ak-chart-value{opacity:0}
.ak-chart[data-ak-fit] :is(.ak-chart-bar,.ak-chart-point):is(:hover,:focus-visible) + .ak-chart-value{opacity:1}
.ak-chart[data-ak-fit]:is([data-ak-room-start],[data-ak-room-end]) .ak-chart-canvas>svg:not(.ak-chart-compact){box-sizing:border-box;overflow:visible}
${PHONE_ROOM}}
@media print{html .ak-chart[data-ak-kind] .ak-chart-canvas svg{min-width:0}
.ak-chart{break-inside:avoid}
.ak-chart figcaption{break-after:avoid}
[class~="ak-accordion"]>details>summary{break-after:avoid}
.ak-shell>.ak-colophon{margin-top:var(--ak-gap);break-before:avoid}}
@media print and (max-width:1279px){.ak-shell>.ak-main,.ak-main>.ak-section:last-child:not([hidden],[data-surface]){display:contents}
.ak-main>.ak-section:last-child:not([data-surface])>:first-child{margin-top:inherit}}`;
