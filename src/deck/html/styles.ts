/**
 * The deck stylesheet. A slide is a 1280 x 720 stage scaled to its frame, so
 * every rule below is in stage units and reads the same at 720p and 4K. Colour
 * and type come only from theme tokens.
 *
 * Three views share the markup: the document view (no script, one slide after
 * another, every step shown), the player (`.ak-play`, one slide, steps) and,
 * below 600px, a reflowed column in reading order.
 */

import { TEXT_INSET } from '../geometry.js';
import { CAPTION } from '../layouts.js';
import { AFTER_FIGURES } from '../numeric-columns.js';
import { SERIES_CSS } from '../series-colors.js';
import {
  AGENDA,
  ATTRIBUTION,
  CARD,
  CARD_REACH,
  CELL,
  COMPARISON,
  KICKER_SPACING_EM,
  PROCESS_TOP,
  ROADMAP,
} from './box-metrics.js';
import { DECK_FRAME_CSS } from './frames.js';
import { deckSkin } from './skins.js';
import { TYPE_FLOOR_CSS } from './type-floor.js';

const MOTION = '@media screen and (prefers-reduced-motion:no-preference)';
const tint = (amount: number, token = 'accent', over = 'transparent'): string =>
  `color-mix(in srgb,var(--ak-color-${token}) ${amount}%,${over})`;

/** List rules belong to the words of a slide: a widget styles its own lists. */
const TEXT_LIST = ':is(.ak-obj-text,.ak-shape-text)';

/** Stage, slide surfaces and objects: shared by every view. */
/** The page's own colours, for what must not take a slide's inverted ones. */
const PAGE_PALETTE =
  '--ak-color-text:var(--ak-page-text);--ak-color-text-muted:var(--ak-page-muted);--ak-color-accent:var(--ak-page-accent);--ak-color-accent-contrast:var(--ak-page-contrast);--ak-color-border:var(--ak-page-border);--ak-deck-accent-text:var(--ak-page-accent-text)';

const STAGE_CSS = `:root{color-scheme:light dark}
.ak-frame{--ak-deck-muted:color-mix(in srgb,var(--ak-color-text-muted) 65%,var(--ak-color-text));--ak-deck-accent-text:color-mix(in srgb,var(--ak-color-accent) 72%,var(--ak-color-text));--ak-page-text:var(--ak-color-text);--ak-page-muted:var(--ak-deck-muted);--ak-page-accent:var(--ak-color-accent);--ak-page-contrast:var(--ak-color-accent-contrast);--ak-page-border:var(--ak-color-border);--ak-page-accent-text:var(--ak-deck-accent-text)}
.ak-stage{--ak-color-text-muted:var(--ak-deck-muted)}
:root[data-theme="light"]{color-scheme:light}
:root[data-theme="dark"]{color-scheme:dark}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:${tint(7, 'text', 'var(--ak-color-background)')};color:var(--ak-color-text);font-family:var(--ak-font-body);font-size:16px;line-height:1.5;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.ak-sr{position:absolute!important;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.ak-slide{position:relative;outline:none}
.ak-pick{display:none}
.ak-frame{position:relative;container-type:inline-size;aspect-ratio:16/9;width:100%;overflow:hidden;background:var(--ak-color-background)}
.ak-stage{position:absolute;left:0;top:0;width:1280px;height:720px;overflow:hidden;transform-origin:0 0;transform:scale(var(--k,tan(atan2(100cqw,1280px))));isolation:isolate;color:var(--ak-color-text)}
.ak-bg-surface{background:var(--ak-color-surface)}
.ak-bg-muted{background:var(--ak-color-text-muted);--ak-slide:var(--ak-color-text-muted)}
.ak-bg-text{background:var(--ak-color-text)}
.ak-bg-accent{background:var(--ak-color-accent);--ak-slide:var(--ak-color-accent)}
.ak-bg-info{background:${tint(14, 'info', 'var(--ak-color-background)')}}
.ak-bg-success{background:${tint(14, 'success', 'var(--ak-color-background)')}}
.ak-bg-warning{background:${tint(14, 'warning', 'var(--ak-color-background)')}}
.ak-bg-danger{background:${tint(14, 'danger', 'var(--ak-color-background)')}}
.ak-bg-border{background:var(--ak-color-border)}
.ak-bg-accent-contrast{background:var(--ak-color-accent-contrast)}
.ak-frame:not(.ak-bg-background) :is(.ak-obj-block,.ak-obj-table){${PAGE_PALETTE};color:var(--ak-color-text);background:var(--ak-color-background);border-radius:var(--ak-radius-medium);box-shadow:0 0 0 10px var(--ak-color-background)}
/* A block's panel ends where its content does, and a block that draws its own frame gets no second one. */
@media screen and (min-width:600.02px),print{
.ak-frame:not(.ak-bg-background) .ak-obj-block{height:auto!important;max-height:var(--ak-h)}
.ak-frame:not(.ak-bg-background) .ak-obj-block :is(.ak-widget,.ak-widget>:only-child){height:auto}
.ak-frame:not(.ak-bg-background) .ak-obj-block:has(>.ak-widget>:is(.ak-card,.ak-code,.ak-callout,.ak-alert):only-child){box-shadow:none}
}
.ak-l-comparison .ak-frame:not(.ak-bg-background) :is(.ak-slot-left,.ak-slot-right).ak-obj-text{--ak-color-text:var(--ak-page-text);--ak-color-text-muted:var(--ak-page-muted);--ak-color-accent:var(--ak-page-accent);--ak-color-accent-contrast:var(--ak-page-contrast);--ak-color-border:var(--ak-page-border);--ak-deck-accent-text:var(--ak-page-accent-text);color:var(--ak-color-text)}
.ak-bg-border .ak-stage{--ak-color-text-muted:var(--ak-color-text);--ak-deck-accent-text:var(--ak-color-text)}
.ak-stage .ak-widget td.ak-del{color:color-mix(in srgb,var(--ak-color-danger) 75%,var(--ak-color-text))}
.ak-stage .ak-code.ak-block pre code .ak-line::before{opacity:1;color:var(--ak-color-text-muted)}
.ak-widget :is(.ak-3d-mark,.ak-net-labels,.ak-tl-tag,.ak-product-pin) text{fill:var(--ak-color-text);paint-order:stroke;stroke:var(--ak-color-background);stroke-width:4px;stroke-linejoin:round}
:is(.ak-bg-accent,.ak-bg-muted) .ak-stage{--ak-color-text:var(--ak-color-accent-contrast);--ak-color-text-muted:var(--ak-color-accent-contrast);--ak-deck-accent-text:var(--ak-color-accent-contrast);--ak-color-accent:var(--ak-color-accent-contrast);--ak-color-border:${tint(30, 'accent-contrast')};color:var(--ak-color-text)}
.ak-bg-text .ak-stage{--ak-color-text:var(--ak-color-background);--ak-color-text-muted:var(--ak-color-background);--ak-color-border:${tint(24, 'background')};color:var(--ak-color-text)}
.ak-decor{position:absolute;inset:0;z-index:0;pointer-events:none}
.ak-decor>*{position:absolute}
.ak-rule{left:80px;top:40px;width:40px;height:4px;border-radius:4px;background:var(--ak-color-accent)}
.ak-page-no{right:80px;bottom:18px;font-size:14px;font-variant-numeric:tabular-nums;letter-spacing:.08em;color:var(--ak-color-text-muted)}
.ak-foot{left:80px;bottom:18px;max-width:720px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:14px;color:var(--ak-color-text-muted)}
.ak-obj{position:absolute;margin:0}
.ak-shape-alt{display:none}
.ak-obj-text,.ak-shape-text{display:flex;flex-direction:column;justify-content:flex-start;padding:4px 8px;font-size:var(--fs);line-height:var(--lh);color:var(--ink);overflow-wrap:anywhere}
.ak-obj-text:where(.ak-at-edge){padding-inline:0 ${2 * TEXT_INSET.x}px}
.ak-valign-middle{justify-content:center}
.ak-valign-bottom{justify-content:flex-end}
.ak-f-head{font-family:var(--ak-font-heading);letter-spacing:-.018em}
/* Body text keeps to a readable line in a wide place, as it was measured. */
.ak-f-body.ak-measure :is(p,li){max-width:36em}
/* A capped right-to-left line starts at the right edge of its place. */
.ak-f-body.ak-measure :is(p,li)[dir=rtl]{margin-left:auto}
.ak-obj-block p.ak-block{max-width:var(--ak-measure)}
/* A widget keeps the spacing and markers it has on a page; the slide's own
   text takes none of the page's, and every word takes the slide's size. */
${TEXT_LIST} :is(p,h2,ul){margin:0}
${TEXT_LIST} ul{list-style:none;padding:0}
:where(.ak-obj) :where(p,h2,ul){margin:0}
:where(.ak-obj) :where(ul){list-style:none;padding:0}
.ak-obj p,.ak-obj h2,.ak-obj ul{font:inherit;text-wrap:pretty}
.ak-obj h2{text-wrap:balance}
/* A key figure stays a figure. */
.ak-obj-block .ak-kpi-card>.ak-kpi-value{font:700 calc(var(--ak-font-size-base) * pow(var(--ak-font-scale),4))/1 var(--ak-font-heading)}
/* An author's line breaks inside a list item or a cell are kept. */
.ak-obj-text :is(li,p),.ak-obj-table :is(th,td){white-space:pre-line}
${TEXT_LIST} li{position:relative;padding-inline-start:1.2em}
${TEXT_LIST} li+li{margin-top:.4em}
${TEXT_LIST} li::before{content:"";position:absolute;inset-inline-start:.18em;top:calc(var(--lh) * .5em - .2em);width:.4em;height:.4em;border-radius:.12em;background:var(--ak-color-accent)}
.ak-level-1{margin-inline-start:1.2em}.ak-level-2{margin-inline-start:2.4em}.ak-level-3{margin-inline-start:3.6em}.ak-level-4{margin-inline-start:4.8em}
${TEXT_LIST} li:not(.ak-level-0){color:var(--ak-color-text-muted)}
.ak-obj :not(pre)>code{font-family:var(--ak-font-mono);font-size:.86em;padding:.05em .3em;border-radius:.25em;background:${tint(8, 'text')}}
.ak-obj a{color:var(--ak-color-accent)}
.ak-obj-image img{display:block;width:100%;height:100%;border-radius:var(--ak-radius-medium)}
.ak-fit-cover{object-fit:cover}
.ak-fit-contain{object-fit:contain}
.ak-placeholder{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;width:100%;height:100%;margin:0;padding:24px;text-align:center;border-radius:var(--ak-radius-medium);background:linear-gradient(150deg,${tint(14, 'accent', 'var(--ak-color-surface)')},${tint(5, 'info', 'var(--ak-color-surface)')});color:var(--ak-color-text-muted);font-size:18px}
.ak-placeholder svg{width:56px;height:56px;fill:none;stroke:var(--ak-color-accent);stroke-width:1.2}
.ak-obj-shape>.ak-shape{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.ak-shape-text{position:absolute;inset:0;justify-content:center;text-align:center}
.ak-obj-shape.ak-linear>.ak-shape-text{top:auto;bottom:calc(50% + 12px);justify-content:flex-end}
.ak-table-scroll{height:100%}
.ak-obj-table table{width:100%;border-collapse:collapse;table-layout:fixed;line-height:1.3}
.ak-obj-table :is(th,td){padding:${CELL.y}px ${CELL.x}px;text-align:start;vertical-align:middle;border-bottom:${CELL.rule}px solid var(--ak-color-border);overflow-wrap:break-word}
.ak-obj-table th{font-weight:700;font-size:max(${CELL.headScale}em,${CELL.headMin}px);letter-spacing:${CELL.headSpacingEm}em;text-transform:uppercase;color:var(--ak-color-text-muted);border-bottom:${CELL.headRule}px solid var(--ak-color-text)}
.ak-obj-table td:first-child{font-weight:600}
.ak-obj-table table{height:min(100%,380px,var(--ak-rows,380px))}
.ak-obj-table .ak-num{text-align:right;font-variant-numeric:tabular-nums}
.ak-obj-table .ak-after-num{padding-left:${CELL.x + AFTER_FIGURES}px}
.ak-obj-block{overflow:auto}
/* The first step's number and its ring stand above and beside the list: room for them. */
.ak-obj-block .ak-steps{padding:6px 0 0 4px}
/* Stats, people and disclosures at fixed sizes, so that the fit can add them up. */
.ak-obj-block :is(.ak-accordion,.ak-block:has(>.ak-stats),.ak-block:has(>.ak-people))>.ak-section-head{margin:0 0 10px}
.ak-obj-block :is(.ak-accordion,.ak-block:has(>.ak-stats),.ak-block:has(>.ak-people))>.ak-section-head h2{margin:0;font-size:22px;line-height:28px}
.ak-obj-block .ak-kanban-cols{grid-auto-flow:row;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
.ak-obj-block :is(.ak-grid,.ak-split,.ak-stack){gap:16px}
/* A label that wraps does not push its value below the values beside it. */
.ak-obj-block .ak-stat{display:grid;grid-row:span 2;grid-template-rows:subgrid;row-gap:0;align-content:start;padding:12px 16px}
.ak-obj-block .ak-stat dt{font-size:14px;line-height:18px;letter-spacing:.08em}
.ak-obj-block .ak-stat dd{margin:6px 0 0;line-height:1.1}
.ak-obj-block .ak-people{gap:12px}
.ak-obj-block .ak-person{display:grid;grid-template-columns:40px minmax(0,1fr);grid-auto-rows:max-content;align-content:start;gap:0 10px;padding:12px 14px}
.ak-obj-block .ak-person>*{grid-column:1/-1;margin:0}
.ak-obj-block .ak-person>.ak-avatar{grid-column:1;grid-row:span 2;width:40px;height:40px}
.ak-obj-block .ak-person>:is(h3,.ak-person-role){grid-column:2}
.ak-obj-block .ak-person>h3{font-size:16px;line-height:22px}
.ak-obj-block .ak-person>.ak-person-role{font:400 16px/22px var(--ak-font-body);letter-spacing:0;text-transform:none;color:var(--ak-color-text-muted);padding-top:2px}
.ak-obj-block .ak-person>.ak-person-bio{font-size:16px;line-height:22px;padding-top:6px}
.ak-obj-block .ak-person>.ak-person-links{font-size:16px;line-height:24px;padding:6px 0 0}
.ak-obj-block .ak-person-links a{min-height:24px}
.ak-obj-block .ak-accordion{gap:8px}
.ak-obj-block .ak-accordion>.ak-section-head{grid-column:1/-1;margin:0}
.ak-obj-block .ak-accordion>details>summary{min-height:36px;padding:6px 14px;font-size:15px;line-height:22px}
.ak-obj-block .ak-accordion>details>summary::after{width:18px;height:18px}
.ak-obj-block .ak-accordion>details>:not(summary){padding:0 14px 10px;max-width:none;font-size:16px;line-height:23px}
.ak-widget{height:100%;overflow-wrap:break-word}
.ak-widget>*{margin:0}
.ak-widget :is(div,p,span,li,dt,dd,h2,h3,h4,cite,code,pre,ul,ol,dl,figure,figcaption,section,article){min-width:0}
.ak-widget :is(p,li,cite,dt,dd,h2,h3,h4,figcaption,code,.ak-label){overflow-wrap:anywhere}
.ak-widget :is(p,li,cite,dt,dd,h2,h3,h4,figcaption,.ak-label){white-space:normal}
.ak-widget th{white-space:normal}
.ak-widget :is(.ak-badge,.ak-kbd,kbd){max-width:100%;flex-wrap:wrap;white-space:normal;overflow-wrap:anywhere}
/* A status word beside longer text keeps its width; the text wraps instead. */
.ak-widget .ak-badge{flex-shrink:0}
/* A long title wraps; the language beside it keeps its own width. */
.ak-widget .ak-code-lang{flex:none;max-width:50%;overflow-wrap:anywhere}
/* A right-to-left tree indents from the right. Left as written for the other
   direction, each row is pulled past the edge it starts from. */
.ak-widget[dir="rtl"] .ak-tree ul{margin-left:0;margin-right:.5em;padding-left:0;padding-right:1.15em;border-left:0;border-right:var(--ak-border-width) solid var(--ak-color-border)}
.ak-widget[dir="rtl"] .ak-tree :is(li[data-status],summary){margin-left:0;margin-right:-.45em}
.ak-widget[dir="rtl"] .ak-tree-note{margin-left:0;margin-right:auto}
/* A path reads left to right, so a folder's slash follows its name. The row is
   reversed with it, which keeps the icon on the side the tree starts from. */
.ak-widget[dir="rtl"] .ak-tree-name{direction:ltr;flex-direction:row-reverse}
/* A table column is sized by its longest word, so a status is not one that breaks. */
.ak-widget td .ak-badge{white-space:nowrap;overflow-wrap:normal}
.ak-obj-block.ak-centred{display:flex;flex-direction:column;justify-content:safe center}
.ak-centred>.ak-widget,.ak-centred>.ak-widget>:only-child{height:auto}
.ak-widget .ak-tabs :is(h2,h3,h4){font-weight:700}
.ak-widget .ak-kv{grid-template-columns:minmax(0,35%) minmax(0,1fr)}
.ak-widget pre,.ak-widget pre code{white-space:pre-wrap;overflow-wrap:anywhere}
/* A wrapped line of code or command goes on under its own text, clear of the
   line number or prompt before it. */
.ak-widget .ak-code pre:has(.ak-line~.ak-line) .ak-line{display:inline-block;width:100%;padding-inline-start:3.6em;text-indent:-3.6em;vertical-align:top}
.ak-widget .ak-code pre .ak-line::before{text-indent:0}
.ak-widget :is(.ak-sc-min,.ak-sc-max){white-space:nowrap}
.ak-widget .ak-sc-ramp{flex-wrap:wrap}
/* The rules beside a divider's label give way before its words are broken. */
.ak-widget .ak-block:has(>.ak-divider+.ak-label)>.ak-label{flex:0 1 auto}
.ak-widget .ak-block>.ak-divider{min-width:12px}
.ak-widget .ak-term-line:is([data-kind=command],[data-kind=success]){padding-inline-start:3ch;text-indent:-3ch}
.ak-widget .ak-3d-stage svg text{paint-order:stroke;stroke:var(--ak-color-background);stroke-width:6px;stroke-linejoin:round;font-size:16px}
.ak-widget .ak-flow{flex-wrap:wrap}
.ak-widget>:only-child{height:100%}
.ak-widget details>summary{list-style:none;pointer-events:none}
.ak-widget details>summary::-webkit-details-marker{display:none}
.ak-widget :is([role=tabpanel],.ak-tabs section){padding-left:14px;border-left:4px solid var(--ak-color-accent)}
.ak-widget .ak-3d{display:flex;flex-direction:column;min-height:0}
.ak-widget .ak-3d .ak-tl-view{display:contents}
.ak-widget .ak-3d-stage{position:relative;flex:1 0 200px;height:auto;min-height:200px;max-height:none;aspect-ratio:auto}
.ak-widget .ak-3d-stage>svg,.ak-widget .ak-3d-poster{position:absolute;inset:0;width:100%;height:100%}
.ak-widget .ak-3d :is(.ak-3d-controls,.ak-tl-nav,.ak-sh-controls,.ak-product-finishes){display:none}
.ak-widget .ak-3d :is(.ak-net-table,.ak-bars-data,.ak-tl-list,.ak-tl-card,.ak-tr-legend,.ak-bars-legend,.ak-3d-note,.ak-fold-disclosure,.ak-sc-status,.ak-pc-status,.ak-pc-pick,[class*="-table"],[class$="-data"]),.ak-widget .ak-3d>details{position:absolute!important;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.ak-widget .ak-3d :is(.ak-3d-objects,.ak-net-legend,.ak-sc-groups){display:flex;flex-wrap:wrap;gap:6px 18px;margin:8px 0 0;padding:0;list-style:none}
.ak-widget .ak-3d :is(.ak-3d-objects,.ak-net-legend,.ak-sc-groups) li{margin:0;padding:0;border:0}
.ak-widget .ak-3d :is(.ak-3d-objects,.ak-net-legend,.ak-sc-groups) li::before{content:none}
.ak-widget .ak-3d button{min-height:0;padding:0;border:0;background:none;box-shadow:none;color:var(--ak-color-text);opacity:1;font:600 14px var(--ak-font-body)}`;

/** Slide charts; colour follows the series class onto theme tokens. */
const CHART_CSS = `.ak-deck-chart{display:flex;flex-direction:column;height:100%}
.ak-obj .ak-plot-title{margin:0 0 8px;font:700 20px/28px var(--ak-font-heading)}
.ak-plot-title span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ak-plot-legend{display:flex;flex-wrap:wrap;align-content:flex-start;gap:0 24px;min-height:30px;margin:0;padding:0;list-style:none;font-size:18px;color:var(--ak-color-text-muted)}
.ak-plot-legend li{display:flex;align-items:center;gap:8px}
.ak-plot-legend--1,.ak-plot-legend--2,.ak-plot-legend--3{display:grid;line-height:24px;white-space:nowrap}
.ak-plot-legend--1{grid-template-columns:minmax(0,1fr)}
.ak-plot-legend--2{grid-template-columns:repeat(2,minmax(0,1fr))}
.ak-plot-legend--3{grid-template-columns:repeat(3,minmax(0,1fr))}
.ak-plot-legend li::before{content:"";width:14px;height:14px;border-radius:4px;background:var(--s);forced-color-adjust:none}
.ak-plot{display:block;width:100%;flex:1;min-height:0;overflow:visible;font-family:var(--ak-font-body);font-variant-numeric:tabular-nums}
.ak-plot--compact,.ak-plot-values{display:none}
${SERIES_CSS}
.ak-chart-grid{stroke:var(--ak-color-border);stroke-width:1;opacity:.7}
.ak-chart-tie{stroke:var(--s,var(--ak-color-text-muted));stroke-width:1.5}
.ak-chart-axis{stroke:var(--ak-color-text-muted);stroke-width:1.5}
.ak-chart-label{fill:var(--ak-color-text-muted);font-size:18px}
.ak-chart-value{fill:var(--ak-color-text);font-size:18px;font-weight:700}
.ak-chart-bar--flat{fill:var(--s)}
.ak-chart-stop{stop-color:var(--s);stop-opacity:.34}
.ak-chart-stop--end{stop-opacity:.02}
.ak-chart-stop--bar{stop-opacity:1}
.ak-chart-stop--bar.ak-chart-stop--end{stop-opacity:.72}
.ak-chart-line{fill:none;stroke:var(--s);stroke-width:4;stroke-linejoin:round;stroke-linecap:round}
.ak-chart-point{fill:var(--ak-color-background);stroke:var(--s);stroke-width:3}
.ak-chart-slice{fill:var(--s);stroke:var(--ak-color-background);stroke-width:3}
.ak-chart-swatch{fill:var(--s)}
.ak-chart-key{fill:var(--ak-color-text);font-size:20px}
.ak-chart-share{fill:var(--ak-color-text-muted);font-size:20px;font-weight:700}
.ak-chart-total{fill:var(--ak-color-text);font:700 40px var(--ak-font-heading)}`;

/** What makes each layout look like itself. */
const LAYOUT_CSS = `.ak-l-cover .ak-stage{background:radial-gradient(900px 620px at 92% -10%,${tint(30)},transparent 68%),radial-gradient(700px 520px at 75% 115%,${tint(18, 'info')},transparent 70%)}
.ak-l-cover .ak-rule{top:110px;width:72px;height:6px}
.ak-orb{border-radius:50%;border:1px solid ${tint(28)}}
.ak-l-cover .ak-orb{right:-190px;top:-210px;width:620px;height:620px;box-shadow:0 0 0 72px ${tint(5)},0 0 0 160px ${tint(3)}}
.ak-l-cover .ak-slot-kicker,.ak-l-section .ak-slot-kicker{text-transform:uppercase;letter-spacing:${KICKER_SPACING_EM}em;font-weight:700}
.ak-l-cover .ak-slot-title{letter-spacing:-.032em}
.ak-l-section .ak-stage{background:linear-gradient(112deg,${tint(16)},${tint(3)} 46%,transparent 70%)}
.ak-section-no{right:56px;top:40px;font:700 300px/1 var(--ak-font-heading);letter-spacing:-.06em;padding-right:.06em;color:transparent;background:linear-gradient(170deg,${tint(34)},transparent 82%);-webkit-background-clip:text;background-clip:text}
.ak-l-section .ak-rule{top:152px;width:72px;height:6px}
.ak-l-agenda .ak-slot-body ul{counter-reset:ak-agenda;display:flex;flex:1;min-height:0;flex-direction:column}
.ak-l-agenda .ak-slot-body li{counter-increment:ak-agenda;flex:0 1 ${AGENDA.basis}px;align-content:center;margin-block:0;padding:${AGENDA.padEm}em 0 ${AGENDA.padEm}em ${AGENDA.indentEm}em;border-bottom:${AGENDA.rule}px solid var(--ak-color-border)}
.ak-l-agenda .ak-slot-body li:last-child{border-bottom:0}
.ak-l-agenda .ak-slot-body li::before{content:counter(ak-agenda,decimal-leading-zero);left:0;top:50%;translate:0 -50%;width:auto;height:auto;background:none;color:var(--ak-deck-accent-text);font-family:var(--ak-font-heading);font-weight:700;font-variant-numeric:tabular-nums}
.ak-l-quote .ak-stage{background:radial-gradient(820px 520px at 50% 34%,${tint(14)},transparent 72%)}
.ak-mark{left:0;right:0;top:40px;text-align:center;font:700 200px/1 var(--ak-font-heading);color:${tint(42)}}
.ak-l-quote .ak-slot-attribution::before{content:"";width:40px;height:${ATTRIBUTION.bar}px;margin:0 auto ${ATTRIBUTION.gap}px;border-radius:3px;background:var(--ak-color-accent)}
.ak-l-image-story .ak-slot-media img,.ak-l-image-story .ak-slot-media .ak-placeholder{border-radius:0}
.ak-l-image-story .ak-rule{top:64px}
.ak-l-comparison .ak-divider{display:none}
.ak-l-comparison :is(.ak-slot-left,.ak-slot-right).ak-obj-text{padding:${COMPARISON.padY}px ${COMPARISON.side}px}
.ak-l-comparison :is(.ak-slot-left,.ak-slot-right).ak-obj-text::before{content:"";position:absolute;inset:-6px -${CARD_REACH}px;z-index:-1;border-radius:var(--ak-radius-medium);background:var(--ak-color-surface);box-shadow:0 0 0 1px var(--ak-color-border)}
.ak-l-comparison .ak-slot-right.ak-obj-text::before{background:${tint(9, 'accent', 'var(--ak-color-surface)')};box-shadow:0 0 0 2px ${tint(55)}}
.ak-l-comparison :is(.ak-slot-left,.ak-slot-right)>p+p{flex:1 1 auto;align-content:center;padding-block:${COMPARISON.rowPad}px;border-top:${COMPARISON.rowRule}px solid var(--ak-color-border)}
.ak-l-comparison :is(.ak-slot-left,.ak-slot-right)>p+p:last-child{padding-bottom:0}
.ak-l-comparison :is(.ak-slot-left,.ak-slot-right)>ul{display:flex;flex:1;flex-direction:column;justify-content:center}
.ak-l-comparison :is(.ak-slot-left,.ak-slot-right).ak-obj-text>p:first-child:not(:only-child){margin-bottom:${COMPARISON.headGapEm}em;padding-bottom:${COMPARISON.headPadEm}em;border-bottom:${COMPARISON.headRule}px solid var(--ak-color-border);font-family:var(--ak-font-heading);font-weight:700}
.ak-l-comparison .ak-slot-right.ak-obj-text>p:first-child:not(:only-child){border-color:var(--ak-color-accent);color:var(--ak-color-accent)}
.ak-l-comparison :is(.ak-slot-left,.ak-slot-right)>p+p{margin:0}
.ak-l-comparison :is(.ak-slot-left,.ak-slot-right)>p:first-child+p{border-top:0}
.ak-l-kpi .ak-stage{background:radial-gradient(900px 420px at 50% 48%,${tint(10)},transparent 74%)}
.ak-l-kpi .ak-slot-metrics::after{content:"";position:absolute;right:-9px;top:20px;bottom:20px;width:1px;background:var(--ak-color-border)}
.ak-l-kpi .ak-slot-metrics:not(:has(~.ak-slot-metrics))::after{display:none}
.ak-l-kpi .ak-slot-metrics p:first-child{color:var(--ak-color-accent);letter-spacing:-.04em;line-height:1.05;font-variant-numeric:tabular-nums}
.ak-l-kpi .ak-slot-metrics p+p{margin-top:.25em;font:400 max(${CAPTION.min}px,${CAPTION.scale}em)/${CAPTION.lineHeight} var(--ak-font-body);letter-spacing:0;color:var(--ak-color-text-muted)}
.ak-l-architecture .ak-slot-diagram.ak-obj-shape.ak-bare .ak-shape{opacity:.9}
.ak-l-process .ak-slot-steps.ak-obj-text,.ak-l-roadmap .ak-slot-phases.ak-obj-text{justify-content:flex-start}
.ak-l-process .ak-slot-steps p:first-child,.ak-l-roadmap .ak-slot-phases p:first-child{font-family:var(--ak-font-heading);font-weight:700}
.ak-l-process .ak-slot-steps p+p,.ak-l-roadmap .ak-slot-phases p+p{margin-top:${CARD.gapEm}em;font-size:max(${CARD.min}px,${CARD.scale}em);color:var(--ak-color-text-muted)}
.ak-l-process .ak-stage{counter-reset:ak-step}
.ak-l-process .ak-slot-steps.ak-obj-text{counter-increment:ak-step;padding-top:${PROCESS_TOP}px;border-radius:var(--ak-radius-medium);background:linear-gradient(${tint(11)},${tint(4)} 200px,transparent)}
.ak-l-process .ak-slot-steps.ak-obj-text::before{content:counter(ak-step);position:absolute;left:calc(50% - 26px);top:-30px;width:52px;height:52px;border-radius:50%;display:grid;place-items:center;font:700 22px var(--ak-font-heading);background:var(--ak-color-accent);color:var(--ak-color-accent-contrast);box-shadow:0 0 0 8px ${tint(16)}}
.ak-l-process .ak-frame:is(.ak-bg-accent,.ak-bg-muted) .ak-slot-steps.ak-obj-text::before{color:var(--ak-slide)}
.ak-l-process .ak-slot-steps.ak-obj-text:has(~.ak-slot-steps)::after{content:"";position:absolute;left:calc(50% + 40px);width:calc(100% - 64px);top:-5px;height:2px;border-radius:2px;background:${tint(38)}}
.ak-l-roadmap .ak-stage{counter-reset:ak-phase}
.ak-l-roadmap .ak-slot-phases.ak-obj-text{counter-increment:ak-phase;padding-top:${ROADMAP.top}px;border-top:${ROADMAP.rule}px solid var(--ak-color-accent);padding-inline:${ROADMAP.side}px;padding-bottom:${ROADMAP.bottom}px;background:linear-gradient(${tint(11)},${tint(4)});border-radius:var(--ak-radius-small)}
.ak-l-roadmap .ak-slot-phases.ak-obj-text::before{content:counter(ak-phase,decimal-leading-zero);position:absolute;left:${ROADMAP.side}px;top:16px;font:700 18px var(--ak-font-heading);letter-spacing:.1em;color:var(--ak-deck-accent-text)}
.ak-l-roadmap .ak-frame:is(.ak-bg-accent,.ak-bg-muted,.ak-bg-text) .ak-slot-phases.ak-obj-text{background:none}
.ak-l-closing .ak-stage{background:radial-gradient(880px 560px at 50% 108%,${tint(30)},transparent 70%),radial-gradient(600px 360px at 50% -8%,${tint(12, 'info')},transparent 72%)}
.ak-l-closing .ak-orb{left:280px;top:662px;width:720px;height:720px}
.ak-l-closing .ak-rule{left:604px;top:148px;width:72px;height:6px}
.ak-frame:is(.ak-bg-accent,.ak-bg-muted,.ak-bg-text) .ak-stage{background:none}
/* Forced colours repaint backgrounds and text but not drawings: shapes take a system colour. */
@media (forced-colors:active){.ak-stage .ak-shape-body{fill:Canvas;stroke:CanvasText!important}.ak-stage .ak-shape[stroke-width="0"] .ak-shape-body{stroke-width:2px}.ak-stage .ak-linear .ak-shape-body{fill:none}}
/* The browser forces every slide's background to one colour, so an inverted
   slide takes the page's own palette back and its drawings stay visible. */
@media (forced-colors:active){.ak-frame:not(.ak-bg-background) .ak-stage{${PAGE_PALETTE}}
.ak-stage svg text{fill:CanvasText}.ak-stage .ak-chart-axis{stroke:CanvasText}}
/* A bullet is a filled box and a card's edge a shadow, both of which forced
   colours take away. */
@media (forced-colors:active){${TEXT_LIST} li::before{forced-color-adjust:none;background:CanvasText}
.ak-l-agenda .ak-slot-body li::before{forced-color-adjust:auto}
.ak-l-comparison :is(.ak-slot-left,.ak-slot-right).ak-obj-text::before{border:1px solid CanvasText}}`;

/** The player: one slide filling the window, its toolbar and overlays. */
const PLAYER_CSS = `@media screen{
.ak-doc{display:flex;flex-direction:column;gap:24px;padding:24px 16px}
.ak-doc .ak-slide{width:min(100%,1280px);margin:0 auto}
.ak-doc .ak-frame{border-radius:10px;box-shadow:0 18px 50px -24px #0006,0 0 0 1px ${tint(14, 'text')}}
.ak-play,.ak-play body{height:100%}
.ak-play body{overflow:hidden;background:${tint(12, 'text', '#000')}}
.ak-play .ak-doc{display:block;padding:0;height:100%}
/* Keep SVG glyphs in the chart's own coordinates. Chromium can otherwise
   paint them at the previous stage scale after a resize. */
.ak-play:not(.ak-frozen) .ak-plot text{text-rendering:geometricPrecision}
.ak-play .ak-slide{display:none;width:100%;height:100%;margin:0;place-content:center;justify-items:center}
.ak-play .ak-slide.is-current{display:grid;grid-template-columns:100%}
.ak-play .ak-slide .ak-frame{width:min(100vw,177.7778vh);width:min(100vw,177.7778dvh);justify-self:center;border-radius:0;box-shadow:none}
.ak-play [data-step].is-pending{visibility:hidden;opacity:0;translate:0 14px}
.ak-overview body{overflow:auto;background:var(--ak-color-background)}
.ak-overview .ak-doc{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:20px;height:auto;padding:24px 24px 104px}
.ak-overview .ak-slide,.ak-overview .ak-slide.is-current{display:block;height:auto;cursor:pointer;border-radius:10px}
.ak-overview .ak-slide .ak-frame{width:100%;border-radius:10px;box-shadow:0 0 0 1px var(--ak-color-border)}
.ak-overview .ak-slide>.ak-frame>.ak-stage{pointer-events:none}
.ak-overview .ak-slide.is-current .ak-frame{box-shadow:0 0 0 3px var(--ak-color-accent)}
.ak-overview .ak-pick{display:block;position:absolute;inset:0;border:0;border-radius:10px;background:none;cursor:pointer}
.ak-overview .ak-pick:focus-visible{outline:3px solid var(--ak-color-accent);outline-offset:4px}
.ak-play .ak-slide[tabindex="-1"]:focus-visible{outline:none}
.ak-overview [data-step].is-pending{visibility:visible;opacity:1;translate:none}
body>.ak-bar{position:fixed;left:50%;bottom:6px;translate:-50% 0;z-index:20;display:flex;align-items:center;gap:2px;max-width:calc(100vw - 16px);overflow-x:auto;padding:6px;border-radius:999px;background:${tint(92, 'surface')};border:1px solid var(--ak-color-border);box-shadow:0 16px 40px -18px #0008;color:var(--ak-color-text)}
body>.ak-bar[hidden],.ak-veil[hidden],.ak-panel[hidden],.ak-toast[hidden],body>.ak-progress[hidden]{display:none}
body>.ak-bar button{display:grid;place-items:center;flex:none;min-width:44px;height:44px;padding:0 8px;border:0;border-radius:999px;background:none;color:inherit;font:600 14px var(--ak-font-body);font-variant-numeric:tabular-nums;cursor:pointer}
body>.ak-bar button:hover{background:${tint(10, 'text')}}
body>.ak-bar button[aria-pressed="true"]{background:var(--ak-color-accent);color:var(--ak-color-accent-contrast)}
body>.ak-bar svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
body>.ak-bar i{width:1px;height:22px;margin:0 4px;background:var(--ak-color-border);flex:none}
body>.ak-bar .ak-extra{display:contents}
body>.ak-bar [data-ak-do="more"]{display:none}
.ak-idle body>.ak-bar{opacity:0;pointer-events:none}
.ak-idle body>.ak-bar:focus-within{opacity:1;pointer-events:auto}
.ak-idle body{cursor:none}
.ak-play :is(button,a,input,summary,.ak-slide):focus-visible{outline:3px solid var(--ak-color-accent);outline-offset:2px}
body>.ak-progress{position:fixed;left:0;top:0;width:100%;height:3px;z-index:15;border:0;background:none;appearance:none}
body>.ak-progress::-webkit-progress-bar{background:transparent}
body>.ak-progress::-webkit-progress-value{background:var(--ak-color-accent)}
body>.ak-progress::-moz-progress-bar{background:var(--ak-color-accent)}
.ak-overview body>.ak-progress{display:none}
@media (forced-colors:active){body>.ak-bar button[aria-pressed="true"]{forced-color-adjust:none;background:Highlight;color:HighlightText}body>.ak-progress{forced-color-adjust:none}body>.ak-progress::-webkit-progress-value{background:Highlight}body>.ak-progress::-moz-progress-bar{background:Highlight}}
.ak-veil{position:fixed;inset:0;z-index:30;background:#000;cursor:pointer;border:0;width:100%;forced-color-adjust:none}
.ak-panel{position:fixed;inset:0;z-index:25;display:grid;place-items:center;background:#0008}
.ak-panel .ak-card{min-width:min(360px,92vw);max-height:90vh;overflow:auto;padding:24px;border-radius:16px;background:var(--ak-color-surface);color:var(--ak-color-text);border:1px solid var(--ak-color-border);box-shadow:0 30px 80px -30px #000a}
.ak-panel .ak-card h2{margin:0 0 12px;font:700 20px var(--ak-font-heading)}
.ak-panel .ak-card dl{display:grid;grid-template-columns:auto 1fr;gap:8px 20px;margin:0 0 16px;font-size:14px}
.ak-panel .ak-card dt{font-weight:700}
.ak-panel .ak-card dd{margin:0;color:var(--ak-color-text-muted)}
.ak-panel .ak-card input{width:100%;height:44px;margin:0 0 12px;padding:0 12px;border-radius:10px;border:1px solid var(--ak-color-border);background:var(--ak-color-background);color:inherit;font:600 18px var(--ak-font-body)}
.ak-panel .ak-card button{height:44px;padding:0 20px;border:0;border-radius:999px;background:var(--ak-color-accent);color:var(--ak-color-accent-contrast);font:700 14px var(--ak-font-body);cursor:pointer}
.ak-toast{position:fixed;left:50%;top:16px;translate:-50% 0;z-index:26;display:flex;align-items:center;gap:12px;width:max-content;max-width:calc(100vw - 24px);padding:6px 8px 6px 18px;border-radius:999px;background:var(--ak-color-text);color:var(--ak-color-background);font-size:14px;box-shadow:0 12px 30px -14px #000a}
.ak-toast button{min-height:32px;padding:0 14px;border:0;border-radius:999px;background:var(--ak-color-background);color:var(--ak-color-text);font:700 13px var(--ak-font-body);cursor:pointer}
.ak-frozen body>.ak-bar,.ak-frozen body>.ak-progress,.ak-frozen .ak-toast{display:none!important}
.ak-frozen *{animation:none!important;transition:none!important;cursor:none}
/* The bottom 56 stage units clear captions. Keep the 44px controls
   compact at 720p, and reserve a strip for them on shorter screens.
   The stage stays put when the controls fade. */
@media (min-width:601px) and (max-height:839px){
body>.ak-bar{padding-block:2px;bottom:4px}
.ak-play body>.ak-bar button:focus-visible{outline-offset:-3px}
}
@media (min-width:601px) and (height < 720px){
.ak-play:not(.ak-overview,.ak-frozen) .ak-slide{padding-bottom:60px}
.ak-play:not(.ak-overview,.ak-frozen) .ak-slide .ak-frame{width:min(100vw,calc((100dvh - 60px) * 16 / 9))}
}
@media (min-width:2400px){.ak-toast,.ak-panel .ak-card{zoom:2}}
@media (min-width:2400px) and (min-height:1680px){body>.ak-bar{zoom:2}}
}
${MOTION}{
.ak-play:not(.ak-overview) .ak-slide.is-current .ak-frame{animation:ak-deck-in calc(var(--ak-motion-duration) * 2) var(--ak-motion-easing) both}
.ak-play [data-step]{transition:opacity calc(var(--ak-motion-duration) * 2) var(--ak-motion-easing),translate calc(var(--ak-motion-duration) * 2) var(--ak-motion-easing),visibility calc(var(--ak-motion-duration) * 2)}
body>.ak-bar{transition:opacity var(--ak-motion-duration) var(--ak-motion-easing)}
}
@keyframes ak-deck-in{from{opacity:0}to{opacity:1}}`;

/** Phones: every slide becomes a column in reading order at a readable size. */
const REFLOW_CSS = `@media screen and (max-width:600px){
.ak-frame .ak-stage{background:none}
.ak-doc{gap:16px;padding:12px 10px}
.ak-frame{container-type:normal;aspect-ratio:auto;overflow:visible;border-radius:12px}
.ak-stage{position:relative;transform:none;width:auto;height:auto;min-height:56.25vw;display:flex;flex-direction:column;justify-content:center;gap:16px;padding:28px 18px;border-radius:12px}
.ak-play .ak-slide.is-current{display:block;height:100%;overflow:auto;padding:12px 10px var(--ak-bar-room,88px)}
.ak-play .ak-slide .ak-frame{width:100%}
.ak-overview .ak-doc{grid-template-columns:1fr}
.ak-overview .ak-stage{max-height:260px;overflow:hidden;justify-content:flex-start}
.ak-obj{position:relative;rotate:none}
.ak-decor{display:none}
.ak-obj-text,.ak-shape-text{padding:0;justify-content:flex-start;font-size:clamp(15px,calc(var(--fs) * .42 + 6px),34px)}
.ak-l-kpi .ak-slot-metrics::after,.ak-obj-text::before,.ak-obj-text::after,.ak-l-process .ak-slot-steps.ak-obj-text::before,.ak-l-process .ak-slot-steps.ak-obj-text::after{display:none!important}
.ak-l-kpi .ak-slot-metrics p+p{font-size:15px}
.ak-l-agenda .ak-slot-body li::before{display:block}
.ak-l-process .ak-slot-steps.ak-obj-text,.ak-l-roadmap .ak-slot-phases.ak-obj-text{padding:12px 0 0 14px;border:0;border-left:3px solid var(--ak-color-accent);background:none;border-radius:0;text-align:start!important}
.ak-l-kpi .ak-slot-body,.ak-l-quote .ak-obj,.ak-l-closing .ak-obj{text-align:center}
.ak-l-process .ak-slot-steps.ak-obj-text :is(p,ul),.ak-l-roadmap .ak-slot-phases.ak-obj-text :is(p,ul){margin-inline:0!important}
.ak-obj-image{aspect-ratio:4/3}
.ak-obj-shape{min-height:64px}
.ak-obj-shape.ak-bare:not(.ak-described){display:none}
:is(.ak-obj-shape:not(.ak-bare),.ak-obj-shape.ak-described:not(.ak-linear))+.ak-obj-shape.ak-bare.ak-linear:has(+:is(.ak-obj-shape:not(.ak-bare),.ak-obj-shape.ak-described:not(.ak-linear))){display:block}
.ak-obj-shape.ak-linear{min-height:0;text-align:center}
.ak-obj-shape.ak-described.ak-linear.ak-bare{display:block}
.ak-obj-shape.ak-linear>.ak-shape{display:block;position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.ak-obj-shape.ak-linear::before{content:"\\2193";display:block;font:700 22px/1.2 var(--ak-font-body);color:var(--ak-color-accent)}
.ak-obj-shape.ak-line::before{content:"";width:2px;height:24px;margin:0 auto;background:var(--ak-color-accent)}
.ak-obj-shape.ak-described.ak-bare:not(.ak-linear)>.ak-shape{position:static;display:block;height:96px}
.ak-obj-shape.ak-described.ak-bare.ak-ellipse>.ak-shape{width:min(100%,calc(96px * var(--ar,1)));height:auto;aspect-ratio:var(--ar,1);margin:0 auto}
.ak-shape-alt{display:block;font-size:14px;text-align:center;color:var(--ak-color-text-muted)}
rect.ak-shape-body{rx:8px;ry:8px;vector-effect:non-scaling-stroke}
rect.ak-shape-body.ak-round{rx:16px;ry:16px}
/* One row: the less used controls open above "More". */
body>.ak-bar{width:max-content;overflow:visible}
body>.ak-bar i{display:none}
body>.ak-bar [data-ak-do="more"]{display:grid}
body>.ak-bar [data-ak-do="more"] svg{stroke-width:3}
body>.ak-bar [data-ak-do="more"][aria-expanded="true"]{background:${tint(12, 'text')}}
body>.ak-bar .ak-extra{display:none;position:absolute;right:0;bottom:calc(100% + 8px);flex-direction:column;gap:2px;width:max-content;min-width:224px;max-height:calc(100dvh - var(--ak-bar-room,88px) - 16px);overflow:auto;padding:6px;border-radius:18px;background:var(--ak-color-surface);border:1px solid var(--ak-color-border);box-shadow:0 16px 40px -18px #0008}
body>.ak-bar.ak-more .ak-extra{display:flex}
body>.ak-bar .ak-extra button{display:flex;align-items:center;gap:12px;width:100%;padding:0 14px;border-radius:12px;text-align:start}
body>.ak-bar .ak-extra button span{width:20px;text-align:center}
body>.ak-bar .ak-extra button::after{content:attr(data-ak-name)}
/* The presented slide is one card as tall as the screen, whatever it holds, on a
   backdrop of the theme's own colours. */
.ak-play:not(.ak-overview) body{background:linear-gradient(180deg,${tint(16, 'accent', 'var(--ak-color-background)')},var(--ak-color-background) 45%,${tint(10, 'info', 'var(--ak-color-background)')})}
.ak-play:not(.ak-overview) .ak-slide.is-current{display:flex;flex-direction:column}
.ak-play:not(.ak-overview) .ak-slide.is-current .ak-frame{display:flex;flex-direction:column;flex:1 0 auto;border-radius:14px;box-shadow:0 14px 34px -22px #0008,0 0 0 1px ${tint(16, 'text')}}
.ak-play:not(.ak-overview) .ak-slide.is-current .ak-stage{flex:1 0 auto;border-radius:14px}
.ak-shape-text{position:relative;min-height:64px;justify-content:center;padding:12px}
.ak-obj-shape.ak-linear>.ak-shape-text{bottom:auto}
.ak-l-comparison .ak-frame:not(.ak-bg-background) :is(.ak-slot-left,.ak-slot-right).ak-obj-text{background:var(--ak-color-surface);border-radius:var(--ak-radius-medium);padding:8px}
.ak-table-scroll{overflow-x:auto}
.ak-obj-table table{table-layout:auto;height:auto;font-size:13px!important}
.ak-obj-table tr{height:auto!important}
.ak-obj-table :is(th,td){padding:8px 4px;overflow-wrap:break-word}
.ak-obj-table .ak-after-num{padding-left:12px}
.ak-widget :is(th,td),.ak-widget.ak-widget :is(th,td) :is(code,span,p,strong),.ak-widget.ak-widget :is(.ak-schema-row,.ak-schema-row *){overflow-wrap:break-word;word-break:normal}
.ak-table-scroll,.ak-widget .ak-table-wrap{background-image:linear-gradient(to left,var(--ak-color-background),transparent),radial-gradient(farthest-side at 100% 50%,${tint(28, 'text')},transparent);background-position:right,right;background-repeat:no-repeat;background-size:32px 100%,12px 100%;background-attachment:local,scroll}
.ak-obj-table th{font-size:11px;letter-spacing:0}
.ak-plot--wide{display:none}
.ak-plot--compact{display:block;height:auto;flex:none}
.ak-plot-values{display:block;margin:8px 0 0;padding:0;list-style:none;font-size:14px;color:var(--ak-color-text-muted)}
.ak-plot-title span{display:inline;white-space:normal}
.ak-plot-legend{height:auto;margin-bottom:8px}
.ak-plot-legend{white-space:normal}
.ak-plot-legend--1,.ak-plot-legend--2,.ak-plot-legend--3{display:flex}
.ak-plot-legend{flex-wrap:wrap;gap:6px 14px}
.ak-plot--compact .ak-chart-label,.ak-plot--compact .ak-chart-value{font-size:14px}
.ak-plot--compact .ak-chart-key,.ak-plot--compact .ak-chart-share{font-size:14px}
.ak-obj-block{overflow:visible}
.ak-widget{height:auto}
/* A page keeps a table 560 px wide; a phone gives a short one its own width. */
.ak-doc .ak-widget .ak-table-wrap table:not(:has(tr>:nth-child(5))):not(:has(td+td>.ak-badge)){min-width:0}
.ak-doc .ak-widget .ak-table-wrap table:not(:has(tr>:nth-child(5))):not(:has(td+td>.ak-badge)) :is(th,td){padding-inline:6px}
/* The resume notice sits over the controls' own room, clear of the title. */
.ak-toast{top:auto;bottom:var(--ak-bar-room,88px)}
}`;

/** Paper: one slide per page, every step shown, no controls. */
const PRINT_CSS = `@page{size:13.3333in 7.5in;margin:0}
@media print{
body{background:none}
.ak-doc{display:block;padding:0}
.ak-slide{width:13.3333in;height:7.5in;margin:0;break-after:page;break-inside:avoid;overflow:hidden}
.ak-slide:last-of-type{break-after:auto}
.ak-frame{width:13.3333in;height:7.5in}
.ak-stage{transform:none!important}
.ak-section-no{background:none;color:${tint(24)}}
body>.ak-bar,.ak-veil,.ak-panel,.ak-toast,body>.ak-progress,[data-ak-status]{display:none!important}
}`;

/** `geometry` holds the per-object rules, which only the fixed stage may apply. */
export function deckCss(
  geometry: string,
  ink: string,
  series: string,
  frames = false,
  skin?: string,
): string {
  const own = deckSkin(skin);
  return [
    STAGE_CSS,
    TYPE_FLOOR_CSS,
    CHART_CSS,
    ink,
    // Series colours hold at every width; only the positions are for the stage.
    series,
    `@media screen and (min-width:600.02px),print{${geometry}}`,
    // A design frame keeps its own colours where the slide's drawings take the system's.
    frames
      ? LAYOUT_CSS.replace('.ak-stage svg text{', '.ak-stage svg:not(.ak-canvas-art) text{')
      : LAYOUT_CSS,
    ...(own ? [`@media screen and (min-width:600.02px),print{${own.stage}}`] : []),
    PLAYER_CSS,
    REFLOW_CSS,
    ...(own ? [`@media screen and (max-width:600px){${own.phone}}`] : []),
    PRINT_CSS,
    ...(frames ? [DECK_FRAME_CSS] : []),
  ].join('\n');
}
