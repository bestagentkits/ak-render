/**
 * Per-feature stylesheets.
 *
 * The compiler emits a sheet here only when the page uses that feature, and
 * `verify.ts` checks the marker selector in both directions, so selectors for a
 * feature must stay in its own entry and never move into `BASE_CSS`.
 *
 * Shared vocabulary from the base sheet: `--ak-transition` for every state
 * change, `--ak-fill` for surface backgrounds (a top-lit sheen in dark mode),
 * `--ak-tint` for hover washes and `--ak-ring` for focus halos on inputs.
 */

import { CHART_CSS } from '../blocks/chart/chart-styles.js';
import { ACCORDION_CSS, CAROUSEL_CSS, TABS_CSS } from '../blocks/composition/composition-styles.js';
import type { RuntimeFeature } from '../registry/roster.js';
import { ANNOTATION_CSS } from './annotations.js';
import { CHART_HIGHLIGHT_CSS } from './chart-highlight.js';
import { CITE_CSS, SOURCE_KIND_CSS } from './citations.js';
import { scrollEdges } from './derived-variables.js';
import { DIAGRAM_VIEWER_CSS } from './diagram-viewer.js';
import { CODE_WRAP_CSS, HERO_TEXT_CSS, QUOTE_BREAK_CSS, STAT_FIT_CSS } from './long-text.js';
import { SHOWCASE_CSS } from './showcase-styles.js';
import { SIGNAL_CSS } from './signals.js';
import { STAT_HOLD_CSS } from './stat-hold.js';
import { STAT_LINK_CSS } from './stat-link.js';
import { STORY_CHART_CSS, STORY_EXHIBIT_CSS, STORY_KPI_CSS } from './story-exhibit-styles.js';
import { disclosureSummary, STILL_MARK, TRANSITION } from './style-units.js';
import { TABLE_FIT_CSS } from './table-fit.js';

/**
 * Selectors for a block that follows a visible block across `visibleWhen`
 * wrappers: a block inside a wrapper with a visible block or wrapper before it,
 * and a block after a visible wrapper (or after a hidden one that itself
 * follows a block). `scope` prefixes the parent, as in `.ak-section > `.
 */
function whenGapTargets(target: string, scope = ''): string {
  const before = ':where(.ak-block,.ak-when:not([hidden]))';
  const wrapperBefore = ':where(.ak-when:not([hidden]),.ak-block ~ .ak-when)';
  return [`${scope}${before} ~ .ak-when > ${target}`, `${scope}${wrapperBefore} ~ ${target}`].join(
    ',',
  );
}

/** A chain read top to bottom: the connectors turn downwards and their words wrap. */
function verticalFlow(flow: string): string {
  return [
    `${flow}{flex-direction:column;align-items:stretch;overflow:visible}`,
    `${flow} > li{flex-direction:column;align-items:stretch;flex:none}`,
    `${flow} .ak-flow-node{align-items:center;text-align:center}`,
    `${flow} .ak-flow-edge{flex:none;min-width:0;height:auto;min-height:3.25rem;margin:.25rem 0;display:flex;align-items:center;justify-content:center;padding:.5rem 0 .75rem}`,
    `${flow} .ak-flow-edge::before{left:50%;right:auto;top:0;bottom:6px;width:1.5px;height:auto;background:linear-gradient(180deg,color-mix(in srgb,var(--ak-color-text) 22%,var(--ak-color-border)),var(--ak-color-accent))}`,
    `${flow} .ak-flow-edge::after{right:auto;left:50%;top:auto;bottom:0;transform:translateX(-50%);border-left:4.5px solid transparent;border-right:4.5px solid transparent;border-top:7px solid var(--ak-color-accent);border-bottom:0}`,
    `${flow} .ak-flow-edge-label{position:relative;left:auto;top:auto;transform:none;max-width:calc(100% - 1rem);white-space:normal;text-align:center}`,
  ].join('');
}

export const FEATURE_CSS: Readonly<Partial<Record<RuntimeFeature, string>>> = {
  ...SHOWCASE_CSS,
  tabs: TABS_CSS,

  accordion: ACCORDION_CSS,

  carousel: CAROUSEL_CSS,

  slider: `.ak-slider{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:.6em var(--ak-space-unit);max-width:440px}
.ak-slider label{font-weight:550}
.ak-slider input[type="range"]{grid-column:1 / -1;width:100%;margin:0;accent-color:var(--ak-color-accent);min-height:28px;cursor:pointer}
.ak-slider output{grid-row:1;grid-column:2;min-width:2.5em;padding:.15em .6em;text-align:center;border-radius:999px;background:var(--ak-tint);border:var(--ak-border-width) solid color-mix(in srgb,var(--ak-color-accent) 25%,var(--ak-color-border));font-family:var(--ak-font-mono);font-size:.8rem;color:var(--ak-color-accent);font-variant-numeric:tabular-nums}
@media (max-width:768px){.ak-slider input[type="range"]{min-height:44px}}`,

  dialog: `dialog.ak-dialog{width:min(560px,calc(100vw - 32px));max-width:none;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-large);background:var(--ak-fill);color:var(--ak-color-text);padding:calc(var(--ak-space-unit) * 3.5);box-shadow:var(--ak-elevation-popover)}
dialog.ak-dialog::backdrop{background:color-mix(in srgb,var(--ak-color-background) 62%,transparent);backdrop-filter:blur(8px) saturate(.9)}
@keyframes ak-dialog-in{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:no-preference){dialog.ak-dialog[open]{animation:ak-dialog-in calc(var(--ak-motion-duration) * 1.5) var(--ak-motion-easing)}}
.ak-dialog-title{margin-bottom:var(--ak-space-unit)}
.ak-dialog-title h2{font-size:calc(var(--ak-font-size-base) * 1.4);font-size:calc(var(--ak-font-size-base) * pow(var(--ak-font-scale),1.5))}
dialog.ak-dialog > p{color:var(--ak-color-text-muted)}
.ak-dialog-actions{display:flex;flex-wrap:wrap;gap:var(--ak-space-unit);justify-content:flex-end;margin:calc(var(--ak-space-unit) * 3) calc(var(--ak-space-unit) * -3.5) calc(var(--ak-space-unit) * -3.5);padding:calc(var(--ak-space-unit) * 2) calc(var(--ak-space-unit) * 3.5);border-top:var(--ak-border-width) solid var(--ak-color-border);background:color-mix(in srgb,var(--ak-color-text) 3%,transparent);border-radius:0 0 var(--ak-radius-large) var(--ak-radius-large)}`,

  chart: CHART_CSS,

  cite: CITE_CSS,

  annotation: ANNOTATION_CSS,

  'source-kind': SOURCE_KIND_CSS,

  'story-exhibit': STORY_EXHIBIT_CSS,

  'story-chart': STORY_CHART_CSS,

  'story-kpi': STORY_KPI_CSS,

  signal: SIGNAL_CSS,

  'chart-highlight': CHART_HIGHLIGHT_CSS,
  'stat-link': STAT_LINK_CSS,
  'stat-fit': STAT_FIT_CSS,
  'stat-hold': STAT_HOLD_CSS,
  'quote-break': QUOTE_BREAK_CSS,
  'code-wrap': CODE_WRAP_CSS,
  'table-fit': TABLE_FIT_CSS,
  'hero-text': HERO_TEXT_CSS,

  filter: `.ak-search{display:flex;flex-direction:column;gap:.5em;max-width:420px}
.ak-search label{font-weight:550}
.ak-search input{font:inherit;min-height:44px;padding:.55em .95em;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);background:var(--ak-color-surface);color:var(--ak-color-text);box-shadow:inset 0 1px 2px color-mix(in srgb,var(--ak-color-text) 6%,transparent);${TRANSITION}}
.ak-search input::placeholder{color:var(--ak-color-text-muted);opacity:.85}
.ak-search input:hover{border-color:color-mix(in srgb,var(--ak-color-text) 30%,var(--ak-color-border))}
.ak-search input:focus-visible{outline:0;border-color:var(--ak-color-accent);box-shadow:var(--ak-ring)}`,

  syntax: `.ak-tk-k{color:var(--ak-color-accent);font-weight:600}
.ak-tk-s,.ak-tk-ins{color:var(--ak-color-success)}
.ak-tk-n,.ak-tk-a{color:var(--ak-color-warning)}
.ak-tk-t,.ak-tk-hunk{color:var(--ak-color-info)}
.ak-tk-f{color:color-mix(in srgb,var(--ak-color-accent) 55%,var(--ak-color-text))}
.ak-tk-v,.ak-tk-del{color:var(--ak-color-danger)}
.ak-tk-c{color:var(--ak-color-text-muted);font-style:italic}
.ak-tk-meta{color:var(--ak-color-text-muted);font-weight:600}`,

  theme: `.ak-theme-toggle{min-height:34px;padding:.35em .9em;font-family:var(--ak-font-mono);font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ak-color-text-muted);border-radius:999px;background:var(--ak-color-surface)}
.ak-theme-toggle::before{content:"";width:.75em;height:.75em;border-radius:50%;background:linear-gradient(90deg,currentColor 50%,transparent 50%);box-shadow:inset 0 0 0 1.5px currentColor;${TRANSITION}}
.ak-theme-toggle:hover{color:var(--ak-color-text)}
.ak-theme-toggle[aria-pressed="true"]::before{transform:rotate(180deg)}
@keyframes ak-reveal{from{clip-path:circle(0 at var(--ak-vt-x,100%) var(--ak-vt-y,0))}to{clip-path:circle(150vmax at var(--ak-vt-x,100%) var(--ak-vt-y,0))}}
@media (prefers-reduced-motion:no-preference){::view-transition-old(root),::view-transition-new(root){animation:none;mix-blend-mode:normal}::view-transition-new(root){animation:ak-reveal .75s cubic-bezier(.16,1,.3,1)}}
@media (max-width:768px){.ak-theme-toggle{min-height:44px}}`,

  // Declared width and height attributes map to the element's aspect ratio, so
  // the box is reserved before the file loads; height follows the width the
  // column allows instead of the attribute.
  'media-size': `.ak-media :is(img,video)[width][height]{max-width:100%;height:auto}`,

  media: `.ak-media-fallback{display:flex;flex-direction:column;align-items:flex-start;gap:.5em;background:var(--ak-fill);border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);padding:calc(var(--ak-space-unit) * 2.5)}
.ak-media-fallback p{margin:0}
.ak-media-fallback img{width:100%;max-width:100%;border-radius:var(--ak-radius-small);margin-bottom:calc(var(--ak-space-unit) * 1)}
.ak-media-fallback > p:first-of-type:has(strong){font-family:var(--ak-font-heading);font-size:calc(var(--ak-font-size-base) * 1.1)}
.ak-media-fallback .ak-caption{display:inline-flex;align-items:center;gap:.5em;font-family:var(--ak-font-mono);font-size:.72rem;letter-spacing:.04em}
.ak-media-fallback .ak-caption::before{content:"";width:.5em;height:.5em;border-radius:50%;background:var(--ak-color-warning)}
.ak-media-fallback > a{display:inline-flex;align-items:center;gap:.35em;margin-top:.35em;font-weight:550}
.ak-media-fallback > a::after{content:"\\2197";text-decoration:none}`,

  outline: `.ak-toc{display:none;font-size:.84rem}
.ak-toc-title{margin:0 0 .9em;font-family:var(--ak-font-mono);font-size:.68rem;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--ak-color-text-muted)}
.ak-toc ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;border-left:var(--ak-border-width) solid var(--ak-color-border)}
.ak-toc a{display:block;margin-left:calc(var(--ak-border-width) * -1);padding:.42em 0 .42em 1.1em;border-left:2px solid transparent;color:var(--ak-color-text-muted);text-decoration:none;line-height:1.4;${TRANSITION}}
.ak-toc a:hover{color:var(--ak-color-text);border-left-color:color-mix(in srgb,var(--ak-color-text) 30%,transparent)}
.ak-toc a[aria-current]{color:var(--ak-color-accent);border-left-color:var(--ak-color-accent);font-weight:600}
@media (min-width:1280px){.ak-shell--outline{max-width:1400px;display:grid;grid-template-columns:minmax(0,1fr) 216px;column-gap:calc(var(--ak-space-unit) * 8);align-items:start}.ak-shell--outline > *{grid-column:1}.ak-shell--outline > .ak-toc{display:block;grid-column:2;grid-row:1 / span 2;position:sticky;top:calc(var(--ak-space-unit) * 4);max-height:calc(100vh - var(--ak-space-unit) * 8);overflow-y:auto;padding-top:calc(var(--ak-space-unit) * 1)}html[${STILL_MARK}] .ak-shell--outline > .ak-toc{max-height:none;overflow:visible}}
@media print{.ak-toc{display:none!important}}`,
  // A `visibleWhen` wrapper adds no box of its own; `hidden` must win over any
  // display a block sets, and the compiler already emitted the initial view.
  // Because the wrapper is not a block, the base `.ak-block + .ak-block` gap
  // skips it: these rules restore the gap (and the section-break gaps) for a
  // block inside a wrapper and for a block after one, whenever a visible block
  // comes earlier. They stay at low specificity, so the base resets of flex and
  // grid containers keep winning.
  state: `.ak-when{display:contents}
.ak-when[hidden]{display:none!important}
${whenGapTargets('.ak-block')}{margin-top:var(--ak-gap)}
${whenGapTargets('.ak-block:has(> .ak-section-head)', '.ak-section > ')}{margin-top:calc(var(--ak-gap) * 1.75)}
${whenGapTargets('.ak-block:is(.ak-section,:has(> .ak-section-head))', '.ak-main > ')}{margin-top:calc(var(--ak-gap) * 2.5)}
:where(.ak-stack,.ak-grid,.ak-split) > .ak-when > .ak-block{margin-top:0}`,
  'diagram-viewer': DIAGRAM_VIEWER_CSS,
  diagram: `.ak-diagram{min-width:0}
.ak-diagram-rendered{overflow-x:auto;overscroll-behavior-x:contain;contain:paint;padding:calc(var(--ak-space-unit) * 2);background:var(--ak-fill);border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);box-shadow:var(--ak-elevation-card)}
${scrollEdges('.ak-diagram-rendered')}
.ak-diagram-rendered svg{display:block;max-width:none;height:auto}
.ak-diagram-details{margin-top:calc(var(--ak-space-unit) * 1.5)}
${disclosureSummary('.ak-diagram-details')}
@media (max-width:768px){.ak-diagram-details summary{min-height:44px}}
@media print{.ak-diagram-rendered{overflow:visible;box-shadow:none}.ak-diagram-rendered svg{max-width:100%}.ak-diagram-details::details-content{content-visibility:visible;display:block}.ak-diagram-details summary::before{display:none}}
@media (prefers-reduced-motion:reduce),print{.ak-diagram-canvas,.ak-diagram-canvas *{animation:none!important;transition:none!important}}
:root[data-motion] .ak-diagram-canvas,:root[data-motion] .ak-diagram-canvas *{animation:none!important;transition:none!important}
.ak-diagram-fallback{display:flex;flex-direction:column;gap:calc(var(--ak-space-unit) * 2);container:ak-flow / inline-size;background:radial-gradient(color-mix(in srgb,var(--ak-color-text) 11%,transparent) 1px,transparent 1.5px) 0 0/18px 18px,var(--ak-fill);border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);padding:calc(var(--ak-space-unit) * 3);box-shadow:var(--ak-elevation-card)}
.ak-widget .ak-diagram-fallback{container-type:normal}
.ak-diagram-fallback > .ak-caption{font-size:.74rem;color:var(--ak-color-text-muted)}
.ak-diagram-title{margin:0;font-family:var(--ak-font-mono);font-size:.7rem;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:var(--ak-color-text-muted)}
.ak-flow{list-style:none;margin:0;padding:calc(var(--ak-space-unit) * 1) 0;display:flex;align-items:center;overflow-x:auto}
.ak-flow > li{display:flex;align-items:center;flex:1 1 auto;min-width:0}
.ak-flow > li:last-child{flex:0 0 auto}
.ak-flow-node{flex:none;display:flex;flex-direction:column;justify-content:center;gap:.3em;min-width:9rem;padding:calc(var(--ak-space-unit) * 1.75) calc(var(--ak-space-unit) * 2.25);background:var(--ak-color-surface);border:var(--ak-border-width) solid color-mix(in srgb,var(--ak-color-text) 14%,var(--ak-color-border));border-radius:var(--ak-radius-medium);box-shadow:var(--ak-elevation-card);${TRANSITION}}
.ak-flow-name{font-family:var(--ak-font-heading);font-weight:600;line-height:1.25;color:var(--ak-color-text)}
.ak-diagram-fallback code{align-self:flex-start;padding:0;background:none;border:0;font-size:.72rem;color:var(--ak-color-text-muted)}
.ak-flow > li:first-child .ak-flow-node{border-color:color-mix(in srgb,var(--ak-color-accent) 45%,var(--ak-color-border))}
.ak-flow > li:last-child .ak-flow-node{background:color-mix(in srgb,var(--ak-color-accent) 9%,var(--ak-color-surface));border-color:var(--ak-color-accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--ak-color-accent) 12%,transparent),var(--ak-elevation-card)}
.ak-flow-node:hover{border-color:var(--ak-color-accent)}
.ak-flow-edge{position:relative;flex:1;min-width:7rem;height:2.75rem;margin:0 .4rem}
.ak-flow-edge::before{content:"";position:absolute;left:0;right:6px;top:50%;height:1.5px;background:linear-gradient(90deg,color-mix(in srgb,var(--ak-color-text) 22%,var(--ak-color-border)),var(--ak-color-accent))}
.ak-flow-edge::after{content:"";position:absolute;right:0;top:50%;transform:translateY(-50%);border-left:7px solid var(--ak-color-accent);border-top:4.5px solid transparent;border-bottom:4.5px solid transparent}
.ak-flow-edge-label{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);max-width:calc(100% - 1.5rem);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:.2em .7em;background:var(--ak-color-surface);border:var(--ak-border-width) solid var(--ak-color-border);border-radius:999px;font-family:var(--ak-font-mono);font-size:.66rem;letter-spacing:.03em;color:var(--ak-color-text-muted)}
.ak-flow:where(:not(.ak-widget *)) > li{min-width:auto}
.ak-flow:where(:not(.ak-widget *)) > li:last-child{flex:0 1 auto}
:where(.ak-flow:not(.ak-widget *)) .ak-flow-node{flex:0 1 auto;min-width:min-content;overflow-wrap:normal}
:where(.ak-flow:not(.ak-widget *)) .ak-flow-edge{display:flex;align-items:center;justify-content:center;min-width:4rem;padding:0 .9rem}
:where(.ak-flow:not(.ak-widget *)) .ak-flow-edge-label{position:relative;left:auto;top:auto;transform:none;max-width:none;overflow:visible}
.ak-flow-nodes{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:calc(var(--ak-space-unit) * 1.5)}
.ak-flow-nodes > li{display:flex}
.ak-flow-nodes:not(.ak-widget *) .ak-flow-node{min-width:0;padding:calc(var(--ak-space-unit) * 1.25) calc(var(--ak-space-unit) * 2)}
.ak-flow-groups{display:flex;flex-direction:column;gap:calc(var(--ak-space-unit) * 1.5)}
.ak-flow-groups + .ak-flow-map:where(:not(.ak-widget *)){padding-top:calc(var(--ak-space-unit) * 1.5);border-top:var(--ak-border-width) solid var(--ak-color-border)}
.ak-flow-group{display:flex;flex-direction:column;gap:var(--ak-space-unit);padding:calc(var(--ak-space-unit) * 1.5);background:color-mix(in srgb,var(--ak-color-accent) 5%,transparent);border:var(--ak-border-width) dashed color-mix(in srgb,var(--ak-color-accent) 35%,var(--ak-color-border));border-radius:var(--ak-radius-medium)}
.ak-flow-group-label{margin:0;font-family:var(--ak-font-mono);font-size:.68rem;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--ak-color-text-muted)}
.ak-flow-links{--ak-wire:color-mix(in srgb,var(--ak-color-text) 34%,var(--ak-color-border));list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.ak-flow-links li{position:relative;margin:0}
.ak-flow-link-label:where(:not(.ak-widget *)){font-family:var(--ak-font-mono);font-size:.7rem;line-height:1.35;color:var(--ak-color-text-muted);overflow-wrap:anywhere}
.ak-flow-map:where(:not(.ak-widget *)) li{display:grid;grid-template-columns:minmax(0,1fr) minmax(6.5rem,.8fr) minmax(0,1fr);align-items:center;padding:.3rem 0;overflow:hidden}
.ak-flow-map:where(:not(.ak-widget *)) li + li:not([data-ak-cont]){margin-top:.7rem}
.ak-flow-map:where(:not(.ak-widget *)) :is(.ak-flow-from,.ak-flow-to){grid-row:1;align-self:stretch;display:flex;flex-wrap:wrap;align-items:center;column-gap:.5em;min-width:0;min-height:2.6rem;padding:.55em .9em;background:var(--ak-color-surface);border:var(--ak-border-width) solid color-mix(in srgb,var(--ak-color-text) 14%,var(--ak-color-border));border-radius:var(--ak-radius-medium);overflow-wrap:anywhere}
.ak-flow-map:where(:not(.ak-widget *)) .ak-flow-from{grid-column:1;position:relative;z-index:1;border-color:color-mix(in srgb,var(--ak-color-accent) 55%,var(--ak-color-border))}
.ak-flow-map:where(:not(.ak-widget *)) .ak-flow-to{grid-column:3}
.ak-flow-map:where(:not(.ak-widget *)) [data-ak-cont] .ak-flow-from{position:absolute;width:1px;height:1px;min-height:0;padding:0;overflow:hidden;clip-path:inset(50%)}
.ak-flow-map:where(:not(.ak-widget *)) .ak-flow-arrow{grid-column:2;grid-row:1;position:relative;height:0;font-size:0;border-top:1.5px solid var(--ak-wire)}
.ak-flow-map:where(:not(.ak-widget *)) .ak-flow-arrow::after,.ak-flow-map:where(:not(.ak-widget *)) .ak-flow-arrow::before{position:absolute;height:12rem;border-left:1.5px solid var(--ak-wire)}
.ak-flow-map:where(:not(.ak-widget *)) .ak-flow-to::before{content:"";flex:none;width:0;height:0;margin-left:calc(-.9em - 1px);border-left:6px solid var(--ak-color-accent);border-top:4.5px solid transparent;border-bottom:4.5px solid transparent}
.ak-flow-map:where(:not(.ak-widget *)) [data-ak-cont] .ak-flow-arrow{margin-left:1rem}
.ak-flow-map:where(:not(.ak-widget *)) [data-ak-cont] .ak-flow-arrow::before{content:"";left:0;bottom:0}
.ak-flow-map:where(:not(.ak-widget *)) [data-ak-more] .ak-flow-arrow::after{content:"";left:1rem;top:0}
.ak-flow-map:where(:not(.ak-widget *)) [data-ak-cont][data-ak-more] .ak-flow-arrow::after{left:0}
.ak-flow-map:where(:not(.ak-widget *)) .ak-flow-link-label{grid-column:2;grid-row:1;position:relative;justify-self:center;max-width:calc(100% - 2.25rem);padding:.15em .65em;text-align:center;background:var(--ak-color-surface);border:var(--ak-border-width) solid var(--ak-color-border);border-radius:999px}
.ak-flow-map:where(:not(.ak-widget *)) [data-ak-cont] .ak-flow-link-label{left:.5rem}
.ak-flow-steps{counter-reset:ak-flow-step}
.ak-flow-steps:where(:not(.ak-widget *)) li{counter-increment:ak-flow-step;display:flex;flex-wrap:wrap;align-items:center;column-gap:.55em;row-gap:.2em;padding:.6rem 0}
.ak-flow-steps:where(:not(.ak-widget *)) li:not(:last-child){background:linear-gradient(var(--ak-color-border),var(--ak-color-border)) right bottom / calc(100% - 2.6rem) 1px no-repeat}
.ak-flow-steps:where(:not(.ak-widget *)) li::before{content:counter(ak-flow-step);display:flex;align-items:center;justify-content:center;width:1.7rem;height:1.7rem;margin-right:.35em;border-radius:50%;background:var(--ak-color-surface);border:1.5px solid var(--ak-color-accent);font-family:var(--ak-font-mono);font-size:.72rem;font-weight:600;color:var(--ak-color-text)}
.ak-flow-steps:where(:not(.ak-widget *)) li:not(:last-child)::after{content:"";position:absolute;left:calc(.85rem - 1px);top:2.3rem;bottom:-.6rem;border-left:1.5px solid var(--ak-wire)}
.ak-flow-steps:where(:not(.ak-widget *)) .ak-flow-name{font-family:var(--ak-font-body);font-size:.88rem;font-weight:500;color:var(--ak-color-text-muted)}
.ak-flow-steps:where(:not(.ak-widget *)) .ak-flow-arrow{color:var(--ak-color-accent);font-weight:600}
.ak-flow-steps:where(:not(.ak-widget *)) .ak-flow-link-label{margin-left:auto;padding-left:.6em;font-size:.82rem;font-weight:600;color:var(--ak-color-text)}
.ak-widget .ak-flow-links li{display:flex;flex-wrap:wrap;align-items:center;gap:.6em;padding:.65em 0;border-top:var(--ak-border-width) solid var(--ak-color-border)}
.ak-widget .ak-flow-arrow{color:var(--ak-color-accent);font-weight:600}
.ak-widget .ak-flow-steps li{counter-increment:ak-flow-step}
.ak-widget .ak-flow-steps li::before{content:counter(ak-flow-step);min-width:1.6em;font-family:var(--ak-font-mono);font-size:.72rem;font-weight:600;color:var(--ak-color-text-muted)}
.ak-widget .ak-flow-link-label{margin-left:auto;font-size:.88rem;color:var(--ak-color-text-muted)}
${verticalFlow('.ak-flow-tall:not(.ak-widget *)')}
.ak-flow-tall:not(.ak-widget *){width:min(100%,26rem);margin-inline:auto}
@container ak-flow (max-width:45rem){${verticalFlow('.ak-flow')}}
@container ak-flow (max-width:32rem){.ak-flow-map li{grid-template-columns:2rem minmax(0,1fr)}.ak-flow-map li:not([data-ak-cont]){padding-top:0}.ak-flow-map .ak-flow-from{grid-column:1 / -1;margin-bottom:.3rem}.ak-flow-map .ak-flow-link-label{grid-column:2;grid-row:2;justify-self:start;max-width:100%;margin-bottom:.25rem;left:0}.ak-flow-map .ak-flow-arrow{grid-column:1;grid-row:3;margin-left:.75rem}.ak-flow-map .ak-flow-to{grid-column:2;grid-row:3}.ak-flow-map [data-ak-cont] .ak-flow-arrow{margin-left:.75rem}.ak-flow-map .ak-flow-arrow::before{content:"";left:0;bottom:0}.ak-flow-map [data-ak-more] .ak-flow-arrow::after{content:"";left:0;top:0}.ak-flow-map [data-ak-cont] .ak-flow-link-label{left:0}.ak-flow-steps .ak-flow-link-label{flex-basis:100%;margin-left:2.6rem;padding-left:0}}
@media (max-width:640px){${verticalFlow('.ak-widget .ak-flow')}}
@media print{.ak-diagram-fallback{box-shadow:none}.ak-flow > li,.ak-flow-links li{break-inside:avoid}.ak-diagram-fallback .ak-flow > li:first-child{break-before:avoid}}`,
};
