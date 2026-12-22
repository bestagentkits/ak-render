/** The Studio stylesheet. Light and dark follow the system; no element carries a style attribute. */
import { TEXT_RENDERING_CSS } from '../text/font-face.js';

export const STUDIO_CSS = `
:root{color-scheme:light dark;--bg:#f4f4f6;--panel:#ffffff;--stage:#e9e9ee;--ink:#17171c;--muted:#5b5b68;--line:#dcdce3;--hover:#eeeef3;--accent:#4a45d6;--accent-ink:#ffffff;--soft:#eceafd;--bad:#a3201c;--bad-soft:#fdecea;--warn:#7a4b00;--warn-soft:#fff3d6;--guide:#d6336c;--snap:#e8590c}
@media (prefers-color-scheme:dark){:root{--bg:#141417;--panel:#1c1c21;--stage:#0f0f12;--ink:#ececf1;--muted:#a3a3b2;--line:#303038;--hover:#27272e;--accent:#8f8afc;--accent-ink:#101014;--soft:#2a2850;--bad:#ff9d97;--bad-soft:#3a1d1c;--warn:#ffd27a;--warn-soft:#382c12;--guide:#ff6b9d;--snap:#ff922b}}
*{box-sizing:border-box}
html,body,#app{height:100%;margin:0}
body{background:var(--bg);color:var(--ink);font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow:hidden}
button,input,select{font:inherit;color:inherit}
button,select,input[type=text],input[type=number]{background:var(--panel);border:1px solid var(--line);border-radius:7px;min-height:30px;padding:3px 9px}
button{cursor:pointer}
button:hover:not(:disabled){background:var(--hover)}
button:disabled,input:disabled{opacity:.45;cursor:default}
button[aria-pressed=true]{background:var(--soft);border-color:var(--accent)}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink);font-weight:600}
button.primary:hover:not(:disabled){background:var(--accent);filter:brightness(1.1)}
button.danger{color:var(--bad)}
button.icon{min-width:30px;padding:3px 6px}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
h2,h3{margin:0;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.shell{display:grid;height:100%;grid-template-columns:232px minmax(0,1fr) 264px;grid-template-rows:auto minmax(0,1fr) auto;grid-template-areas:"top top top" "left canvas right" "foot foot foot"}
.toolbar{grid-area:top;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;padding:7px 10px;background:var(--panel);border-bottom:1px solid var(--line);min-width:0}
.toolbar .group{display:flex;flex-wrap:wrap;gap:5px;align-items:center;min-width:0}
.toolbar .group:last-child{margin-left:auto}
.toolbar select{max-width:190px}
.brand{font-size:13px;margin:0 4px 0 0;white-space:nowrap}
.zoom{min-width:48px;text-align:center;font-variant-numeric:tabular-nums;color:var(--muted)}
.panel{background:var(--panel);overflow:auto;padding:10px;min-height:0}
.panel.left{grid-area:left;border-right:1px solid var(--line)}
.panel.right{grid-area:right;border-left:1px solid var(--line)}
.panel>h2{margin-bottom:8px}
.canvas{grid-area:canvas;position:relative;min-width:0;min-height:0;background:var(--stage)}
.status{grid-area:foot;display:flex;gap:12px;padding:4px 12px;background:var(--panel);border-top:1px solid var(--line);color:var(--muted);min-height:26px;white-space:nowrap;overflow:hidden}
.status .chosen{overflow:hidden;text-overflow:ellipsis}
.status .state.unsaved{color:var(--warn)}
.status .state.failed,.status .state.conflict{color:var(--bad);font-weight:600}
.tree{display:flex;flex-direction:column;gap:1px}
.row{display:flex;align-items:center;gap:5px;min-height:28px;padding:0 3px 0 calc(var(--depth,0)*14px + 2px);border-radius:6px;cursor:default;user-select:none}
.row:hover{background:var(--hover)}
.row[aria-selected=true]{background:var(--soft)}
.row.dim .label,.row.dim .kind{color:var(--muted);font-style:italic}
.row[data-drop=above]{box-shadow:inset 0 2px 0 var(--accent)}
.row[data-drop=below]{box-shadow:inset 0 -2px 0 var(--accent)}
.row[data-drop=into]{box-shadow:inset 0 0 0 2px var(--accent)}
.twist{width:12px;flex:none;text-align:center;color:var(--muted)}
.kind{width:14px;flex:none;text-align:center;color:var(--muted)}
.label{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.row .mini{border:0;background:none;min-height:24px;width:24px;padding:0;font-size:11px;opacity:0}
.row:hover .mini,.row:focus-within .mini,.row[aria-selected=true] .mini,.row .mini.on{opacity:1}
@media (hover:none){.row .mini{opacity:1}}
.inspector,.guides{display:flex;flex-direction:column}
.panel section,.panel details{border-top:1px solid var(--line);padding:10px 0;display:flex;flex-direction:column;gap:7px}
.inspector>section:first-child{border-top:0;padding-top:0}
.panel summary{cursor:pointer;color:var(--muted)}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:6px;align-items:end}
.field{display:flex;flex-direction:column;gap:2px;min-width:0}
.field>span{font-size:11px;color:var(--muted)}
.field input,.field select,section>input,section>select{width:100%;min-width:0}
input[type=color]{width:100%;height:30px;padding:2px;background:var(--panel);border:1px solid var(--line);border-radius:7px}
.buttons{display:flex;flex-wrap:wrap;gap:5px}
.note,.empty{margin:0;color:var(--muted);font-size:12px}
.notices{position:absolute;left:28px;right:8px;bottom:8px;display:flex;flex-direction:column;align-items:flex-start;gap:6px;pointer-events:none}
.notice{pointer-events:auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px;max-width:100%;padding:8px 12px;border-radius:10px;border:1px solid var(--line);background:var(--panel);box-shadow:0 4px 18px rgba(0,0,0,.18);overflow-wrap:anywhere}
.notice.bad{background:var(--bad-soft);color:var(--bad);border-color:currentColor}
.notice.warn{background:var(--warn-soft);color:var(--warn)}
.notice button{color:var(--ink)}
:is(dialog.ask,dialog.lose){border:1px solid var(--line);border-radius:12px;background:var(--panel);color:var(--ink);padding:16px;width:min(360px,calc(100vw - 32px))}
:is(dialog.ask,dialog.lose)::backdrop{background:rgba(0,0,0,.45)}
:is(dialog.ask,dialog.lose) form{display:flex;flex-direction:column;gap:12px}
:is(dialog.ask,dialog.lose) .buttons{justify-content:flex-end}
.stage{display:block;width:100%;height:100%;touch-action:none;user-select:none;cursor:default;outline-offset:-2px}
.stage.panning{cursor:grab}
.ak-text{${TEXT_RENDERING_CSS}}
.stage .selected{fill:none;stroke:var(--accent);stroke-width:1.5;pointer-events:none}
.stage .scope{fill:none;stroke:var(--accent);stroke-width:1;stroke-dasharray:5 4;pointer-events:none}
.stage .handle{fill:#fff;stroke:var(--accent);stroke-width:1.5}
.stage .handle.nw,.stage .handle.se{cursor:nwse-resize}
.stage .handle.ne,.stage .handle.sw{cursor:nesw-resize}
.stage .handle.n,.stage .handle.s{cursor:ns-resize}
.stage .handle.e,.stage .handle.w{cursor:ew-resize}
.stage .handle.rotate{cursor:alias}
.stage .stem{stroke:var(--accent);pointer-events:none}
.stage .guide{stroke:var(--guide);stroke-width:1}
.stage .guide.x{cursor:col-resize}
.stage .guide.y{cursor:row-resize}
.stage .snap{stroke:var(--snap);stroke-width:1;fill:var(--snap);pointer-events:none}
.stage .marquee{fill:var(--accent);fill-opacity:.1;stroke:var(--accent);pointer-events:none}
.stage .preview{fill:none;stroke:var(--accent);stroke-dasharray:4 3;pointer-events:none}
.stage .ruler{fill:var(--panel);stroke:var(--line)}
.stage .rulers line{stroke:var(--muted);pointer-events:none}
.stage .rulers text{fill:var(--muted);font:9px system-ui,sans-serif;pointer-events:none}
.stage .frame-name{fill:var(--muted);font:11px system-ui,sans-serif;pointer-events:none}
.stage .gap-handle,.stage .pad-handle{fill:var(--snap);fill-opacity:.25;stroke:var(--snap)}
.stage .gap-handle.x,.stage .pad-handle.left,.stage .pad-handle.right{cursor:ew-resize}
.stage .gap-handle.y,.stage .pad-handle.top,.stage .pad-handle.bottom{cursor:ns-resize}
dialog.report{max-width:min(560px,92vw)}
dialog.report ul{max-height:45vh;overflow:auto;padding-left:18px;margin:8px 0}
dialog.report code{overflow-wrap:anywhere}
.not-drawn{margin:0;padding-left:18px;overflow-wrap:anywhere}
textarea.text-edit{position:absolute;left:0;top:0;transform-origin:0 0;margin:0;padding:0;border:0;resize:none;overflow:hidden;opacity:0;pointer-events:none;white-space:pre}
.stage .text-selection{fill:var(--accent);fill-opacity:.28;pointer-events:none}
.stage .caret{fill:var(--accent);pointer-events:none;animation:ak-caret 1.1s steps(1) infinite}
@keyframes ak-caret{50%{opacity:0}}
.drawer-only{display:none}
@media (max-width:900px){
.shell{grid-template-columns:minmax(0,1fr);grid-template-areas:"top" "canvas" "foot"}
.drawer-only{display:inline-block}
.panel{display:none;z-index:2;width:min(300px,86vw);box-shadow:0 8px 28px rgba(0,0,0,.3)}
.panel.left,.panel.right{grid-area:canvas}
.panel.right{justify-self:end}
.shell[data-drawer=left] .panel.left,.shell[data-drawer=right] .panel.right{display:block}
.toolbar .group:last-child{margin-left:0}
}
@media (max-width:500px){
.brand{display:none}
.toolbar{gap:5px 8px;padding:6px}
.toolbar select{max-width:120px}
button,select{padding:3px 7px}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;
