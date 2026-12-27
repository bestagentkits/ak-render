/** Fixed controls only. All palette tokens live inside the shadow boundary. */
const turn =
  '<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 4-4 4 4 4M3 8h9a5 5 0 0 1 5 5v2"/></svg>';
export const shell = `
<style>
:host{all:initial!important;display:block!important;box-sizing:border-box!important;min-width:0!important;isolation:isolate!important}
.canvas{all:initial;--bg:#fff;--ink:#1f2d37;--muted:#566573;--line:#dbe1e5;--desk:#f2f5f6;--dot:#cdd5da;--accent:#176250;--focus:#1265c7;--bad:#a02a22;--cta:#fff;color-scheme:light;container-type:inline-size;display:block;direction:ltr;text-align:left;font:14px/1.4 system-ui,sans-serif;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:15px;box-shadow:0 2px 4px #182b3610,0 10px 26px -18px #182b3640;overflow:hidden}
@media(prefers-color-scheme:dark){.canvas{color-scheme:dark;--bg:#192328;--ink:#f1f6f8;--muted:#b3c3ca;--line:#38454d;--desk:#10191f;--dot:#354147;--accent:#91e1c6;--focus:#85bdff;--bad:#ffafa9;--cta:#102921}}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
header,footer,.edit,.history{display:flex;align-items:center;gap:10px}
header,footer,.edit{padding:9px 14px;min-height:53px}
strong{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font:650 15px/1.4 system-ui,sans-serif;letter-spacing:-.25px}
.mode{font-size:12px;white-space:nowrap;color:var(--accent);font-weight:600}
.mode::before{content:"";display:inline-block;width:6px;height:6px;background:currentColor;border-radius:50%;vertical-align:2px;margin-right:6px}
.history{gap:2px}
button,select,iframe{color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;font:inherit;min-height:36px;padding:5px 9px}
button{cursor:pointer;font-weight:600}
.history button{display:grid;place-items:center;width:36px;border-color:transparent;padding:0}
#redo svg{transform:scaleX(-1)}
button:hover:not(:disabled),select:hover:not(:disabled){background:var(--desk);border-color:var(--muted)}
:disabled{cursor:default;opacity:.5}
:focus-visible{outline:2px solid var(--focus);outline-offset:1px}
.work{position:relative;height:clamp(220px,59cqi,500px);background:radial-gradient(circle at center,var(--dot) .9px, transparent 1px) 0 0/16px 16px,var(--desk);border-block:1px solid var(--line)}
.picture,.stage{position:absolute;inset:20px;width:calc(100% - 40px);height:calc(100% - 40px)}
.picture img{display:block;width:100%;height:100%;object-fit:contain}
.stage{overflow:visible;touch-action:none;user-select:none;cursor:crosshair;fill:none;stroke:var(--focus);stroke-width:2}
.stage:focus-visible{outline-offset:5px}
.stage rect{fill:color-mix(in srgb,var(--focus) 6%,transparent)}
select{width:min(56%,250px);min-width:0;text-overflow:ellipsis}
footer{justify-content:space-between;flex-wrap:wrap}
[role=status]{color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
[role=status][data-error=true]{color:var(--bad)}
.edit{padding-top:1px;gap:6px;flex-wrap:wrap}
iframe{resize:vertical;min-width:0;min-height:52px;height:52px;flex:1;padding:0}
iframe:focus{outline:2px solid var(--focus);outline-offset:1px}
#apply{background:var(--accent);color:var(--cta);border-color:var(--accent)}
@container(max-width:360px){header,footer,.edit{padding-inline:10px}iframe{flex-basis:100%}.edit{justify-content:flex-end}select{width:100%}}
</style>
<section class="canvas" role="region">
<header><strong>Canvas</strong><span class="mode"></span>
<div class="history"><button type="button" id="undo" aria-label="Undo" title="Undo" disabled>${turn}</button><button type="button" id="redo" aria-label="Redo" title="Redo" disabled>${turn}</button></div></header>
<div class="work"><div class="picture"></div><svg class="stage" xmlns="http://www.w3.org/2000/svg" tabindex="0" role="group" aria-label="Design surface" aria-description="Choose a layer below or click a shape. Use arrow keys to move free selections."><g></g></svg></div>
<footer><select aria-label="Layer" disabled><option>Choose a layer</option></select><span role="status">No design loaded</span></footer>
<div class="edit" hidden><button type="button" id="cancel">Cancel</button><button type="button" id="apply">Apply</button></div>
</section>`;
