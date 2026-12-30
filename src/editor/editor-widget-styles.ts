/**
 * Styles for the registry-driven parts of the editor: the grouped insert
 * menu, inspector blocks (widgets) and their previews, and the inspector
 * panel. Emitted with `EDITOR_CSS`, only on a page compiled with
 * `editable: true`; token-driven, no colour of its own.
 */

const U = (n: number): string => `calc(var(--ak-space-unit) * ${n})`;
const MONO_LABEL =
  'font-family:var(--ak-font-mono);font-size:.68rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ak-color-text-muted)';

export const EDITOR_WIDGET_CSS = [
  // Insert menu: grouped, with a glyph tile per choice.
  `.ak-ed-menu{min-width:260px;max-height:min(420px,62vh);padding:6px}`,
  `.ak-ed-menu-group + .ak-ed-menu-group{margin-top:4px;padding-top:4px;border-top:var(--ak-border-width) solid var(--ak-color-border)}`,
  `.ak-ed-menu-heading{padding:.55em .8em .3em;${MONO_LABEL}}`,
  `.ak-ed-menu-item{display:flex;align-items:center;gap:.75em;min-height:40px;padding:.35em .6em}`,
  `.ak-ed-menu-glyph{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:var(--ak-radius-small);border:var(--ak-border-width) solid var(--ak-color-border);background:var(--ak-color-surface);color:var(--ak-color-text-muted);font-family:var(--ak-font-mono);font-size:.72rem;font-weight:600}`,
  `.ak-ed-menu-item[aria-selected="true"] .ak-ed-menu-glyph,.ak-ed-menu-item:hover .ak-ed-menu-glyph{border-color:color-mix(in srgb,var(--ak-color-accent) 40%,var(--ak-color-border));color:var(--ak-color-accent)}`,
  `.ak-ed-menu-label{flex:1}`,
  `.ak-ed-menu-hint{${MONO_LABEL};font-size:.62rem}`,
  // Inspector blocks in the document.
  `.ak-ed-widget{position:relative;padding:${U(1.5)};border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);background:var(--ak-color-surface);box-shadow:var(--ak-elevation-card);white-space:normal;cursor:default}`,
  `.ak-ed-widget.ProseMirror-selectednode,.ak-ed-widget:focus-within{border-color:var(--ak-color-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--ak-color-accent) 20%,transparent),var(--ak-elevation-card)}`,
  `.ak-ed-widget-head{display:flex;align-items:center;justify-content:space-between;gap:${U(1)};margin-bottom:${U(1)}}`,
  `.ak-ed-widget-chip{margin:0;display:inline-flex;padding:.15em .65em;border-radius:999px;background:var(--ak-tint);${MONO_LABEL};color:var(--ak-color-accent)}`,
  `.ak-ed-widget-edit{min-height:32px;padding:0 .9em;font:inherit;font-size:.8rem;font-weight:600;color:var(--ak-color-accent);background:transparent;border:var(--ak-border-width) solid color-mix(in srgb,var(--ak-color-accent) 35%,var(--ak-color-border));border-radius:999px;cursor:pointer;transition:var(--ak-transition)}`,
  `.ak-ed-widget-edit:hover{background:var(--ak-tint)}`,
  `.ak-ed-widget-edit:focus-visible{outline:2px solid var(--ak-color-accent);outline-offset:2px}`,
  `.ak-ed-doc[contenteditable="false"] .ak-ed-widget-edit{display:none}`,
  `.ak-ed-widget-preview{pointer-events:none;user-select:none}`,
  `.ak-ed-widget-media{margin:0;display:flex;flex-direction:column;gap:${U(1)}}`,
  `.ak-ed-widget-media img,.ak-ed-widget-media video{display:block;max-width:100%;height:auto;border-radius:var(--ak-radius-small)}`,
  `.ak-ed-widget-media audio{width:100%}`,
  `.ak-ed-widget-media figcaption{color:var(--ak-color-text-muted);font-size:.875rem}`,
  `.ak-ed-widget-missing{margin:0;padding:${U(2)};border:var(--ak-border-width) dashed var(--ak-color-danger);border-radius:var(--ak-radius-small);color:var(--ak-color-text-muted)}`,
  `.ak-ed-widget-file{display:flex;align-items:center;gap:${U(1.5)}}`,
  `.ak-ed-widget-file-badge{flex:none;display:grid;place-items:center;width:2.75rem;height:3.1rem;border-radius:var(--ak-radius-small);background:var(--ak-tint);color:var(--ak-color-accent);font-family:var(--ak-font-mono);font-size:.66rem;font-weight:600}`,
  `.ak-ed-widget-file-name{flex:1;min-width:0;font-weight:600;overflow-wrap:anywhere}`,
  `.ak-ed-widget-file-meta{${MONO_LABEL}}`,
  `.ak-ed-widget-summary{display:flex;flex-direction:column;gap:${U(1)}}`,
  `.ak-ed-widget-title{margin:0;font-family:var(--ak-font-heading);font-weight:600;font-size:1.05rem}`,
  `.ak-ed-widget-items{margin:0;padding:0;list-style:none;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:${U(1)}}`,
  `.ak-ed-widget-items li{padding:${U(1)} ${U(1.25)};border-radius:var(--ak-radius-small);background:color-mix(in srgb,var(--ak-color-text) 4%,transparent);font-variant-numeric:tabular-nums}`,
  `.ak-ed-widget-table{width:100%;border-collapse:collapse;font-size:.85rem;font-variant-numeric:tabular-nums}`,
  `.ak-ed-widget-table :is(th,td){padding:.4em .6em;border-bottom:var(--ak-border-width) solid var(--ak-color-border);text-align:right}`,
  `.ak-ed-widget-table th:first-child{text-align:left}`,
  `.ak-ed-widget-bar{height:10px;border-radius:999px;background:color-mix(in srgb,var(--ak-color-text) 8%,transparent);overflow:hidden}`,
  `.ak-ed-widget-bar span{display:block;height:100%;width:var(--ak-ed-fill,0%);background:var(--ak-color-accent);border-radius:inherit}`,
  `.ak-ed-widget-meta{margin:0;color:var(--ak-color-text-muted)}`,
  `.ak-ed-widget-note{margin:0;${MONO_LABEL};font-size:.62rem}`,
  // The inspector: a side panel on wide screens, a sheet above the bar on narrow ones.
  `.ak-ed-inspector{position:fixed;z-index:45;top:${U(2)};right:${U(2)};bottom:calc(var(--ak-ed-bar-height,64px) + var(--ak-space-unit) * 4);width:min(360px,calc(100vw - var(--ak-space-unit) * 4));display:flex;flex-direction:column;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-large);background:var(--ak-color-surface-raised);box-shadow:var(--ak-elevation-popover);font-family:var(--ak-font-body);font-size:.9rem;color:var(--ak-color-text);overflow:hidden}`,
  `.ak-ed-inspector[hidden]{display:none}`,
  `.ak-ed-inspector-replace[hidden]{display:none}`,
  // On a wide screen the panel sits beside the page: the page makes room for it.
  // A class, not `body:has()`: that restyled the whole document on every keystroke.
  `@media (min-width:901px){html.ak-ed-inspecting .ak-ed-doc{padding-inline-end:max(0px,calc(min(360px,100vw - var(--ak-space-unit) * 4) + var(--ak-space-unit) * 3 - (100vw - 100%) / 2))}}`,
  `.ak-ed-inspector-head{display:flex;align-items:center;gap:${U(1)};padding:${U(1.5)} ${U(1.5)} ${U(1.25)} ${U(2)};border-bottom:var(--ak-border-width) solid var(--ak-color-border);background:linear-gradient(180deg,color-mix(in srgb,var(--ak-color-accent) 6%,transparent),transparent)}`,
  `.ak-ed-inspector-titles{flex:1;min-width:0}`,
  `.ak-ed-inspector-kicker{margin:0;${MONO_LABEL};font-size:.62rem}`,
  `.ak-ed-inspector-title{margin:.1em 0 0;font-family:var(--ak-font-heading);font-size:1.15rem;line-height:1.2;letter-spacing:-.01em}`,
  `.ak-ed-inspector-close{font-size:1.4rem;line-height:1}`,
  `.ak-ed-inspector-form{flex:1;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:${U(2)};padding:${U(2)}}`,
  `.ak-ed-field{display:flex;flex-direction:column;gap:.4em}`,
  `.ak-ed-field--inline{flex-direction:row;align-items:center;gap:.6em}`,
  `.ak-ed-field-label{font-weight:600;font-size:.82rem;color:var(--ak-color-text)}`,
  `.ak-ed-field-required{color:var(--ak-color-danger)}`,
  `.ak-ed-field-help,.ak-ed-field-kept{margin:0;font-size:.78rem;color:var(--ak-color-text-muted)}`,
  `.ak-ed-field-hint{margin:0;font-size:.78rem;color:color-mix(in srgb,var(--ak-color-danger) 80%,var(--ak-color-text))}`,
  `.ak-ed-field-hint[hidden]{display:none}`,
  `.ak-ed-input{width:100%;min-height:40px;padding:.5em .7em;font:inherit;font-size:1rem;color:var(--ak-color-text);background:var(--ak-color-surface);border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-small);transition:var(--ak-transition)}`,
  `textarea.ak-ed-input{resize:vertical;line-height:1.45}`,
  `.ak-ed-input:hover{border-color:color-mix(in srgb,var(--ak-color-text) 30%,var(--ak-color-border))}`,
  `.ak-ed-input:focus-visible{outline:2px solid var(--ak-color-accent);outline-offset:1px;border-color:var(--ak-color-accent)}`,
  `.ak-ed-input[aria-invalid="true"]{border-color:var(--ak-color-danger)}`,
  `.ak-ed-check-input{width:1.15em;height:1.15em;accent-color:var(--ak-color-accent)}`,
  `.ak-ed-group-fields,.ak-ed-rows{margin:0;padding:0;border:0;display:flex;flex-direction:column;gap:${U(1.25)}}`,
  `.ak-ed-group-fields{padding:${U(1.5)};border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium)}`,
  `.ak-ed-group-fields > legend,.ak-ed-rows > legend{padding:0 .3em;margin-bottom:.4em}`,
  `.ak-ed-row-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:${U(1)}}`,
  // Scoped to the settings panel: a table row in the document is `ak-ed-row` too.
  `.ak-ed-row-list > .ak-ed-row{display:flex;flex-direction:column;gap:${U(1)};padding:${U(1.25)} ${U(1.5)} ${U(1.5)};border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);background:var(--ak-color-surface)}`,
  `.ak-ed-row-head{display:flex;align-items:center;justify-content:space-between}`,
  `.ak-ed-row-index{${MONO_LABEL}}`,
  `.ak-ed-row-remove{min-width:32px;min-height:32px;font-size:1.1rem}`,
  `.ak-ed-row-add{align-self:flex-start;color:var(--ak-color-accent);border:var(--ak-border-width) dashed color-mix(in srgb,var(--ak-color-accent) 40%,var(--ak-color-border))}`,
  `.ak-ed-inspector-note{margin:0;color:var(--ak-color-text-muted)}`,
  `@media (pointer:coarse){.ak-ed-widget-edit,.ak-ed-row-remove{min-width:44px;min-height:44px}.ak-ed-menu-item{min-height:44px}}`,
  `@media (max-width:900px){.ak-ed-inspector{top:auto;left:var(--ak-space-unit);right:var(--ak-space-unit);bottom:calc(var(--ak-ed-bar-height,64px) + var(--ak-space-unit) * 4 + env(safe-area-inset-bottom,0px));width:auto;max-height:min(62dvh,560px)}}`,
  `@media (max-width:640px){.ak-ed-inspector{bottom:calc(var(--ak-ed-bar-height,96px) + var(--ak-space-unit) * 2 + env(safe-area-inset-bottom,0px));max-height:min(58dvh,100dvh - var(--ak-ed-bar-height,96px) - var(--ak-space-unit) * 6)}}`,
  `@media (prefers-reduced-motion:reduce){.ak-ed-widget-edit,.ak-ed-input{transition-duration:0ms}}`,
  `@media print{.ak-ed-inspector{display:none !important}}`,
].join('\n');
