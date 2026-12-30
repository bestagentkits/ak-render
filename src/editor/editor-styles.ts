/**
 * The editor's stylesheet, emitted only on a page compiled with
 * `editable: true`. Token-driven like every other sheet: it reads the theme
 * through `var(--ak-*)` and adds no colour of its own.
 *
 * The editor is invisible until its script runs (`.ak-ed-ready`), so no-JS
 * readers see the compiled page. Print shows it too, except after a save in
 * an open tab (`.ak-ed-stale`), where only the editor holds the saved content.
 */

export const EDITOR_CSS = [
  // The bar: one floating surface at the foot of the viewport. Opaque, so no
  // chart or heading under it competes with its labels.
  `.ak-ed-bar{position:fixed;z-index:40;left:0;right:0;margin-inline:auto;width:max-content;bottom:calc(var(--ak-space-unit) * 2 + env(safe-area-inset-bottom,0px));display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:calc(var(--ak-space-unit) * 1.25);max-width:calc(100vw - var(--ak-space-unit) * 3);padding:calc(var(--ak-space-unit) * .75);border:var(--ak-border-width) solid color-mix(in srgb,var(--ak-color-text) 18%,var(--ak-color-border));border-radius:var(--ak-radius-large);background:linear-gradient(var(--ak-color-surface-raised),var(--ak-color-surface-raised)),var(--ak-color-background);box-shadow:var(--ak-elevation-popover);font-family:var(--ak-font-body);font-size:.875rem}`,
  `.ak-ed-modes,.ak-ed-group{display:flex;align-items:center;gap:2px}`,
  `.ak-ed-modes{padding:2px;border-radius:calc(var(--ak-radius-large) - 4px);background:color-mix(in srgb,var(--ak-color-text) 6%,transparent)}`,
  `.ak-ed-format{display:flex;flex-wrap:wrap;align-items:center;gap:calc(var(--ak-space-unit) * 1)}`,
  `.ak-ed-format[hidden],.ak-ed-link[hidden]{display:none}`,
  `.ak-ed-group + .ak-ed-group{padding-left:calc(var(--ak-space-unit) * 1);border-left:var(--ak-border-width) solid var(--ak-color-border)}`,
  `.ak-ed-tool{position:relative;display:inline-flex}`,
  `.ak-ed-btn{display:inline-flex;align-items:center;justify-content:center;gap:.45em;min-width:36px;min-height:36px;padding:0 .55em;font:inherit;font-weight:500;color:var(--ak-color-text-muted);background:transparent;border:var(--ak-border-width) solid transparent;border-radius:calc(var(--ak-radius-large) - 6px);cursor:pointer;transition:var(--ak-transition)}`,
  `.ak-ed-btn--text{padding:0 .85em}`,
  `.ak-ed-btn:hover:not(:disabled,[aria-disabled="true"]){color:var(--ak-color-text);background:var(--ak-tint)}`,
  `.ak-ed-btn[aria-pressed="true"]{color:var(--ak-color-text);background:var(--ak-color-surface);border-color:var(--ak-color-border);box-shadow:var(--ak-elevation-card)}`,
  `.ak-ed-modes .ak-ed-btn[aria-pressed="true"]{color:var(--ak-color-accent)}`,
  `.ak-ed-btn:focus-visible{outline:2px solid var(--ak-color-accent);outline-offset:2px}`,
  `.ak-ed-btn:disabled,.ak-ed-btn[aria-disabled="true"]{opacity:.42;cursor:default}`,
  `.ak-ed-icon{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;flex:none}`,
  `.ak-ed-download:not(:disabled){color:var(--ak-color-accent-contrast);background:var(--ak-color-accent)}`,
  `.ak-ed-download:not(:disabled):hover{color:var(--ak-color-accent-contrast);background:color-mix(in srgb,var(--ak-color-accent) 86%,var(--ak-color-text))}`,
  `.ak-ed-status{margin:0;padding:0 .4em;max-width:30ch;color:var(--ak-color-text-muted);font-size:.8rem;line-height:1.35;display:flex;align-items:center;gap:.5em;height:2.7em;overflow:hidden;min-width:0;overflow-wrap:anywhere}`,
  `.ak-ed-status[data-full]{height:auto;min-height:2.7em;max-height:40dvh;overflow-y:auto}`,
  `.ak-ed-status::before{content:"";flex:none;width:.5rem;height:.5rem;border-radius:50%;background:var(--ak-color-border)}`,
  `.ak-ed-status[data-state="dirty"]::before{background:var(--ak-color-warning);box-shadow:0 0 0 3px color-mix(in srgb,var(--ak-color-warning) 22%,transparent)}`,
  `.ak-ed-status[data-state="invalid"]{color:color-mix(in srgb,var(--ak-color-danger) 78%,var(--ak-color-text))}`,
  `.ak-ed-status[data-state="invalid"]::before{background:var(--ak-color-danger)}`,
  // Tooltips: on hover and on keyboard focus; Escape hides them.
  `.ak-ed-tip{position:absolute;bottom:calc(100% + 10px);left:50%;translate:-50% 4px;z-index:2;width:max-content;max-width:240px;padding:.45em .7em;border-radius:var(--ak-radius-small);background:var(--ak-color-text);color:var(--ak-color-background);font-size:.75rem;line-height:1.35;text-align:center;pointer-events:none;opacity:0;visibility:hidden;transition:opacity var(--ak-motion-duration) var(--ak-motion-easing),translate var(--ak-motion-duration) var(--ak-motion-easing),visibility 0s linear var(--ak-motion-duration)}`,
  `.ak-ed-btn:hover + .ak-ed-tip,.ak-ed-btn:focus-visible + .ak-ed-tip{opacity:1;visibility:visible;translate:-50% 0;transition-delay:0s}`,
  `.ak-ed-bar[data-tips="off"] .ak-ed-tip,.ak-ed-btn[aria-expanded="true"] + .ak-ed-tip{visibility:hidden;opacity:0}`,
  `.ak-ed-link{display:flex;gap:4px;align-items:center}`,
  `.ak-ed-link-input,.ak-ed-code-lang{min-height:36px;padding:0 .7em;font:inherit;font-size:1rem;color:var(--ak-color-text);background:var(--ak-color-surface);border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-small)}`,
  `.ak-ed-link-input{width:min(260px,52vw)}`,
  `.ak-ed-link-input:focus-visible,.ak-ed-code-lang:focus-visible{outline:2px solid var(--ak-color-accent);outline-offset:1px}`,
  // The editor replaces the compiled page while it is open.
  `html.ak-ed-on #ak-main-content,html.ak-ed-on .ak-outline{display:none}`,
  `.ak-ed-host{display:none}`,
  `html.ak-ed-on .ak-ed-host{display:block;padding-bottom:max(var(--ak-space-unit) * 16,var(--ak-ed-bar-height,0px) + var(--ak-space-unit) * 4)}`,
  `.ak-ed-doc{outline:none;max-width:none;margin:0;color:var(--ak-color-text);font-family:var(--ak-font-body);font-size:var(--ak-font-size-base);line-height:var(--ak-line-height);white-space:pre-wrap;white-space:break-spaces;word-wrap:break-word;font-variant-ligatures:none}`,
  `.ak-ed-doc > :not(:first-child),.ak-ed-section > :not(:first-child){margin-top:var(--ak-gap)}`,
  `.ak-ed-doc[contenteditable="true"] > *,.ak-ed-section[data-block-id] > *{position:relative}`,
  `.ak-ed-doc p{margin:0;max-width:var(--ak-measure)}`,
  // Sizes and faces are the page's own: heading, hero, callout and section
  // blocks carry the compiled class names, so base, skin and recipes apply.
  `.ak-ed-doc :is(h1,h2,h3,h4,h5,h6){margin:0}`,
  `.ak-ed-doc a:not(.ak-btn){color:var(--ak-color-accent);text-decoration:underline;text-underline-offset:.18em}`,
  `.ak-ed-doc code{font-family:var(--ak-font-mono);font-size:.88em;padding:.08em .32em;border-radius:var(--ak-radius-small);background:color-mix(in srgb,var(--ak-color-text) 7%,transparent)}`,
  // Title words stay inline and still while they are edited: an inline block
  // or a rising word would move the caret.
  `.ak-ed-doc .ak-hero > *{animation:none}`,
  `.ak-ed-doc .ak-word,.ak-ed-doc .ak-word > span{display:inline;overflow:visible;margin:0;padding-block:0;animation:none}`,
  `.ak-ed-doc > .ak-section:not(:first-child),.ak-ed-section > .ak-section{margin-top:calc(var(--ak-gap) * 2.5)}`,
  `.ak-ed-quote{margin:0}`,
  `.ak-ed-quote cite{user-select:none}`,
  // A written title carries the published `strong`; this covers the empty one.
  `.ak-ed-doc .ak-ed-callout .ak-ed-callout-title:not(:has(strong)){font-weight:650;color:var(--ak-color-text)}`,
  `.ak-ed-doc .ak-ed-titled > .ak-section-head,.ak-ed-doc .ak-ed-callout > .ak-label{user-select:none;-webkit-user-select:none;cursor:default}`,
  `.ak-ed-doc .ak-code-head .ak-label{margin-right:1em;align-self:center}`,
  `.ak-ed-list,.ak-ed-checklist{margin:0;padding:0;list-style:none}`,
  `.ak-ed-list-item{position:relative;padding:.4em 0 .4em 1.4em;max-width:var(--ak-measure)}`,
  `.ak-ed-list-item::before{content:"";position:absolute;left:.2em;top:1.05em;width:.42em;height:.42em;border-radius:50%;background:var(--ak-color-accent)}`,
  `.ak-ed-check{display:flex;align-items:flex-start;gap:.7em;padding:.35em 0}`,
  `.ak-ed-check-box{flex:none;width:1.15em;height:1.15em;margin-top:.22em;accent-color:var(--ak-color-accent)}`,
  `.ak-ed-check[data-done="true"] .ak-ed-check-text{color:var(--ak-color-text-muted);text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--ak-color-text-muted) 60%,transparent)}`,
  `.ak-ed-code{margin:0;background:color-mix(in srgb,var(--ak-color-text) 4%,var(--ak-color-surface));border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);overflow:hidden}`,
  `.ak-ed-code-head{display:flex;justify-content:flex-start;padding:.45em calc(var(--ak-space-unit) * 2);border-bottom:var(--ak-border-width) solid var(--ak-color-border);background:var(--ak-color-surface)}`,
  `.ak-ed-code-lang{min-height:30px;width:12ch;font-family:var(--ak-font-mono);font-size:.78rem;text-transform:lowercase}`,
  `.ak-ed-code pre{margin:0;padding:calc(var(--ak-space-unit) * 2.5) calc(var(--ak-space-unit) * 3);overflow-x:auto;font-family:var(--ak-font-mono);font-size:.85rem;line-height:1.7;white-space:pre}`,
  `.ak-ed-code code{padding:0;background:none;font-size:inherit}`,
  `.ak-ed-table-wrap{overflow-x:auto;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);background:var(--ak-color-surface)}`,
  `.ak-ed-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}`,
  `.ak-ed-cell{min-width:6ch;padding:.7em 1em;border-bottom:var(--ak-border-width) solid var(--ak-color-border);vertical-align:top}`,
  `.ak-ed-cell + .ak-ed-cell{border-left:var(--ak-border-width) solid var(--ak-color-border)}`,
  `.ak-ed-row:first-child .ak-ed-cell{font-weight:600;font-family:var(--ak-font-heading);background:color-mix(in srgb,var(--ak-color-text) 4%,transparent)}`,
  `.ak-ed-row:last-child .ak-ed-cell{border-bottom:0}`,
  `.ak-ed-doc hr{border:0;border-top:var(--ak-border-width) solid var(--ak-color-border);margin-block:calc(var(--ak-space-unit) * 2)}`,
  `.ak-ed-locked{position:relative;padding:calc(var(--ak-space-unit) * 1.5);border:var(--ak-border-width) dashed color-mix(in srgb,var(--ak-color-text) 22%,transparent);border-radius:var(--ak-radius-medium);background:color-mix(in srgb,var(--ak-color-text) 2.5%,transparent);cursor:default;white-space:normal}`,
  `.ak-ed-locked-chip{display:inline-flex;margin:0 0 calc(var(--ak-space-unit) * 1);padding:.15em .65em;border-radius:999px;background:color-mix(in srgb,var(--ak-color-text) 7%,transparent);font-family:var(--ak-font-mono);font-size:.68rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ak-color-text-muted)}`,
  `.ak-ed-locked-preview{pointer-events:none;user-select:none}`,
  `.ak-ed-locked.ProseMirror-selectednode{border-color:var(--ak-color-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--ak-color-accent) 20%,transparent)}`,
  `.ak-ed-empty::before{content:attr(data-placeholder);float:left;height:0;pointer-events:none;color:color-mix(in srgb,var(--ak-color-text-muted) 70%,transparent)}`,
  // An outline, never a shadow or radius: those belong to the theme's blocks.
  `.ak-ed-doc[contenteditable="true"] [data-block-id]:not(.ak-ed-locked):not(.ak-ed-target):hover{outline:1px dashed color-mix(in srgb,var(--ak-color-accent) 55%,transparent);outline-offset:4px}`,
  // The block the toolbar's block commands act on.
  `.ak-ed-doc[contenteditable="true"] [data-block-id].ak-ed-target{outline:2px solid color-mix(in srgb,var(--ak-color-accent) 75%,transparent);outline-offset:4px}`,
  `:where(.ak-ed-target){border-radius:var(--ak-radius-small)}`,
  `@media print{.ak-ed-doc[contenteditable="true"] [data-block-id].ak-ed-target{outline:none}}`,
  // Drag to reorder: the handle, the block being dragged and where it would land.
  `.ak-ed-host{position:relative}`,
  `.ak-ed-drag{position:absolute;z-index:3;display:grid;place-items:center;width:28px;height:32px;padding:0;margin:0;border:0;background:none;color:var(--ak-color-text-muted);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}`,
  // Spans the gap to the block, so a pointer resting there is still on the handle.
  `.ak-ed-drag[data-side="gutter"]::after{content:"";position:absolute;left:100%;top:0;bottom:0;width:8px}`,
  `.ak-ed-drag-pill{display:grid;place-items:center;width:22px;height:28px;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-small);background:var(--ak-color-surface-raised);box-shadow:var(--ak-elevation-card);transition:var(--ak-transition)}`,
  `.ak-ed-drag svg{width:10px;height:15px;fill:currentColor}`,
  `.ak-ed-drag:hover .ak-ed-drag-pill,.ak-ed-drag:focus-visible .ak-ed-drag-pill,.ak-ed-drag[data-dragging] .ak-ed-drag-pill{color:var(--ak-color-accent);border-color:color-mix(in srgb,var(--ak-color-accent) 55%,var(--ak-color-border))}`,
  `.ak-ed-drag:focus-visible{outline:none}`,
  `.ak-ed-drag:focus-visible .ak-ed-drag-pill{outline:2px solid var(--ak-color-accent);outline-offset:2px}`,
  `.ak-ed-drag[data-side="edge"] .ak-ed-drag-pill{width:36px;height:22px;border-radius:999px}`,
  `.ak-ed-drag[data-side="edge"] svg{rotate:90deg;width:9px;height:14px}`,
  `.ak-ed-drag[data-dragging]{opacity:0;cursor:grabbing}`,
  `html.ak-ed-dragging,html.ak-ed-dragging *{cursor:grabbing !important;user-select:none !important;-webkit-user-select:none !important}`,
  `.ak-ed-drag-source{position:absolute;z-index:2;pointer-events:none;border:1.5px dashed color-mix(in srgb,var(--ak-color-accent) 70%,transparent);border-radius:var(--ak-radius-medium);background:color-mix(in srgb,var(--ak-color-background) 55%,transparent)}`,
  `.ak-ed-drop{position:absolute;z-index:4;height:4px;margin-top:-2px;pointer-events:none;border-radius:999px;background:var(--ak-color-accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--ak-color-accent) 16%,transparent),0 0 18px color-mix(in srgb,var(--ak-color-accent) 55%,transparent)}`,
  `.ak-ed-drop::before,.ak-ed-drop::after{content:"";position:absolute;top:50%;width:8px;height:8px;border:3px solid var(--ak-color-accent);border-radius:50%;background:var(--ak-color-background);translate:0 -50%}`,
  `.ak-ed-drop::before{left:-7px}`,
  `.ak-ed-drop::after{right:-7px}`,
  `.ak-ed-drag-chip{position:absolute;z-index:45;pointer-events:none;width:max-content;padding:.45em .85em;border-radius:999px;background:var(--ak-color-text);color:var(--ak-color-background);box-shadow:var(--ak-elevation-popover);font-family:var(--ak-font-body);font-size:.75rem;font-weight:600;line-height:1.3}`,
  `.ak-ed-drag[hidden],.ak-ed-drag-source[hidden],.ak-ed-drop[hidden],.ak-ed-drag-chip[hidden]{display:none}`,
  `@media (pointer:coarse){.ak-ed-drag{width:44px;height:44px}}`,
  `@media print{.ak-ed-drag,.ak-ed-drag-source,.ak-ed-drop,.ak-ed-drag-chip{display:none !important}}`,
  `@media (prefers-reduced-motion:reduce){.ak-ed-drag-pill{transition-duration:0ms}}`,
  // Review: changed and new blocks carry a tinted wash and a label.
  // Their own variable: a callout's tone must not change under review.
  `[data-review]{position:relative;background:color-mix(in srgb,var(--ak-review) 7%,transparent);box-shadow:0 0 0 6px color-mix(in srgb,var(--ak-review) 7%,transparent);border-radius:var(--ak-radius-small)}`,
  `.ak-ed-doc [data-review]:is(.ak-hero,.ak-callout){outline:2px solid color-mix(in srgb,var(--ak-review) 60%,transparent);outline-offset:4px}`,
  `[data-review="changed"]{--ak-review:var(--ak-color-warning)}`,
  `[data-review="new"]{--ak-review:var(--ak-color-success)}`,
  `[data-review]::after{content:attr(data-review-label);position:absolute;top:0;right:0;translate:0 -85%;z-index:1;pointer-events:none;padding:.1em .55em;border-radius:999px;background:var(--ak-review);color:var(--ak-color-surface);font-family:var(--ak-font-mono);font-size:.62rem;letter-spacing:.08em;text-transform:uppercase}`,
  `.ak-ed-menu{position:fixed;z-index:50;left:var(--ak-ed-x,0);top:var(--ak-ed-y,0);min-width:220px;max-height:min(340px,60vh);overflow-y:auto;padding:4px;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);background:var(--ak-color-surface-raised);box-shadow:var(--ak-elevation-popover);font-family:var(--ak-font-body);font-size:.9rem}`,
  `.ak-ed-menu[hidden]{display:none}`,
  `.ak-ed-menu-item{padding:.55em .8em;border-radius:var(--ak-radius-small);color:var(--ak-color-text);cursor:pointer}`,
  `.ak-ed-menu-item[aria-selected="true"],.ak-ed-menu-item:hover{background:var(--ak-tint);color:var(--ak-color-accent)}`,
  `@media (pointer:coarse){.ak-ed-btn{min-width:44px;min-height:44px}}`,
  // Save and its other ways to save are one split button, so the arrow is not
  // read as part of the bar's own More.
  `.ak-ed-bar .ak-ed-save-group{gap:0}`,
  `.ak-ed-bar .ak-ed-save-group .ak-ed-save{border-start-end-radius:0;border-end-end-radius:0}`,
  `.ak-ed-bar .ak-ed-save-group .ak-ed-more{min-width:36px;padding:0;font-size:0;border-color:color-mix(in srgb,var(--ak-color-accent) 55%,var(--ak-color-border));border-start-start-radius:0;border-end-start-radius:0}`,
  `.ak-ed-bar .ak-ed-save-group .ak-ed-more::after{content:"▾" / "";font-size:1rem}`,
  `@media (pointer:coarse){.ak-ed-bar .ak-ed-save-group .ak-ed-more{min-width:44px}}`,
  `.ak-ed-tools{display:none}`,
  `@media (max-width:640px){.ak-ed-tools{display:inline-flex}.ak-ed-bar:not([data-more]) :is(.ak-ed-format,.ak-ed-overflow,.ak-ed-link){display:none}.ak-ed-format,.ak-ed-overflow,.ak-ed-link{order:-1}.ak-ed-format{flex-basis:100%;justify-content:center}.ak-ed-group{flex-wrap:wrap}.ak-ed-modes .ak-ed-btn,.ak-ed-bar .ak-ed-btn--text{padding-inline:.5em}.ak-ed-modes svg{display:none}.ak-ed-bar[data-more]::after{content:"";order:-1;flex-basis:100%}.ak-ed-group{border:0;margin:0;padding:0}.ak-ed-bar .ak-ed-save-group .ak-ed-more{min-width:44px}.ak-ed-download .ak-ed-btn-label{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}.ak-ed-bar{left:var(--ak-space-unit);right:var(--ak-space-unit);width:auto;max-width:none;gap:calc(var(--ak-space-unit) * .5) var(--ak-space-unit);bottom:calc(var(--ak-space-unit) + env(safe-area-inset-bottom,0px))}.ak-ed-status{order:5;flex-basis:100%;justify-content:center;max-width:none;line-height:1.2;height:2.4em}.ak-ed-status[data-full]{height:auto;min-height:2.4em}.ak-ed-tip{display:none}}`,
  // Between phone and desktop the bar is two rows: modes and tools, then the
  // status with the file actions.
  `@media (min-width:641px) and (max-width:1100px){.ak-ed-bar .ak-ed-modes svg{display:none}.ak-ed-bar .ak-ed-modes .ak-ed-btn{padding-inline:.5em}.ak-ed-bar .ak-ed-format{gap:var(--ak-space-unit);flex-wrap:nowrap}.ak-ed-bar .ak-ed-group{gap:0}.ak-ed-bar .ak-ed-group + .ak-ed-group{padding-left:calc(var(--ak-space-unit) * .5)}}`,
  // One row does not hold the longest status below 1440px: the status and
  // actions take a second row at once, so the bar does not grow while typing.
  `@media (min-width:641px) and (max-width:1439px){.ak-ed-bar:not([data-hosted]):has(.ak-ed-format:not([hidden]))::after{content:"";order:1;flex-basis:100%}.ak-ed-bar:not([data-hosted]):has(.ak-ed-format:not([hidden])) > :is(.ak-ed-status,.ak-ed-history-btn,.ak-ed-save-group,.ak-ed-tool){order:2}.ak-ed-bar:not([data-hosted]):has(.ak-ed-format:not([hidden])) > .ak-ed-status{flex:1 1 0;max-width:none}}`,
  `@media (min-width:641px) and (max-width:1139px){.ak-ed-bar[data-hosted]:has(.ak-ed-format:not([hidden]))::after{content:"";order:1;flex-basis:100%}.ak-ed-bar[data-hosted]:has(.ak-ed-format:not([hidden])) > :is(.ak-ed-status,.ak-ed-history-btn,.ak-ed-save-group,.ak-ed-tool){order:2}.ak-ed-bar[data-hosted]:has(.ak-ed-format:not([hidden])) > .ak-ed-status{flex:1 1 0;max-width:none}}`,
  // A hosted bar has no History button, so it keeps one row from 1140px, the
  // width of a Studio frame on a 1440px screen. Download shows its icon only.
  `@media (min-width:1140px) and (max-width:1439px){.ak-ed-bar[data-hosted]:has(.ak-ed-link[hidden]){flex-wrap:nowrap}.ak-ed-bar[data-hosted] .ak-ed-status{width:34ch;max-width:34ch;flex:0 1 auto}.ak-ed-bar[data-hosted] .ak-ed-modes svg{display:none}.ak-ed-bar[data-hosted] [data-action="download"] .ak-ed-btn-label{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}}`,
  `@media (prefers-reduced-motion:reduce){.ak-ed-tip,.ak-ed-btn{transition-duration:0ms}}`,
  `@media print{.ak-ed-bar,.ak-ed-host,.ak-ed-menu{display:none !important}html.ak-ed-on #ak-main-content{display:block !important}}`,
  `@media print{html.ak-ed-stale #ak-main-content{display:none !important}html.ak-ed-stale .ak-ed-host{display:block !important;padding-bottom:0}.ak-ed-widget-head,.ak-ed-widget-note{display:none !important}}`,
].join('\n');
