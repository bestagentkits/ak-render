/** The presenter console: dark, so it does not light the speaker's face. */

export const presenterCss = (
  accent: string,
): string => `:root{color-scheme:dark;--apv-accent:${accent};--apv-bg:#0b0d12;--apv-panel:#141821;--apv-line:#262c39;--apv-text:#eef1f7;--apv-muted:#98a1b3;--apv-warn:#ffc766}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;height:100%}
body{display:flex;flex-direction:column;gap:10px;padding:14px;background:radial-gradient(1100px 600px at 20% -10%,color-mix(in srgb,var(--apv-accent) 14%,transparent),transparent 70%),var(--apv-bg);color:var(--apv-text);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
h1,h2,p,dl,dd,ol,ul{margin:0;padding:0}
[hidden]{display:none!important}
.apv-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.apv-top{display:flex;flex-wrap:wrap;align-items:end;justify-content:space-between;gap:8px 24px}
.apv-top h1{font-size:17px;font-weight:600;align-self:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:36ch}
.apv-top dl{display:flex;flex-wrap:wrap;gap:8px 28px;align-items:end}
dt,h2{font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--apv-muted)}
dd{font-size:22px;font-weight:600;line-height:1.2}
.apv-big dd{font-size:34px;letter-spacing:-.02em}
dd.is-over{color:var(--apv-warn)}
input{width:5.5em;font:inherit;font-size:17px;color:inherit;background:var(--apv-panel);border:1px solid var(--apv-line);border-radius:8px;padding:2px 8px}
.apv-warnings{display:flex;flex-wrap:wrap;gap:8px;list-style:none;min-height:30px}
.apv-warnings li{padding:3px 12px;border-radius:999px;border:1px solid color-mix(in srgb,var(--apv-warn) 55%,transparent);background:color-mix(in srgb,var(--apv-warn) 14%,transparent);color:var(--apv-warn);font-weight:600}
.apv-main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,2.1fr) minmax(280px,1fr);gap:16px}
.apv-stage{display:flex;flex-direction:column;gap:10px;min-height:0;container-type:size}
.apv-screen{position:relative;overflow:hidden;aspect-ratio:16/9;background:#000;border-radius:12px;box-shadow:0 24px 60px -28px #000,0 0 0 1px var(--apv-line)}
.apv-stage .apv-screen{width:min(100cqw,(100cqh - 130px) * 16 / 9);min-width:280px;align-self:center;flex:none}
.apv-screen iframe{position:absolute;left:0;top:0;width:1280px;height:720px;border:0;transform-origin:0 0;pointer-events:none}
.apv-ink{position:absolute;inset:0;width:100%;height:100%;touch-action:none}
.apv-ink.is-laser{cursor:none}
.apv-ink.is-draw{cursor:crosshair}
.apv-black{position:absolute;inset:0;display:grid;place-items:center;background:#000d;font-weight:700;letter-spacing:.06em;pointer-events:none}
.apv-tools{display:flex;flex-wrap:wrap;justify-content:center;gap:10px}
.apv-tools span{display:flex;flex-wrap:wrap;gap:4px;padding:4px;border-radius:12px;background:var(--apv-panel);border:1px solid var(--apv-line)}
button{font:inherit;font-size:13px;font-weight:600;color:inherit;background:transparent;border:1px solid transparent;border-radius:9px;padding:6px 10px;cursor:pointer}
button:hover{background:#ffffff12}
button:focus-visible,input:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--apv-accent);outline-offset:2px}
button[aria-pressed="true"],button.apv-primary{background:color-mix(in srgb,var(--apv-accent) 28%,transparent);border-color:color-mix(in srgb,var(--apv-accent) 70%,transparent)}
kbd{margin-left:6px;font:500 10px ui-monospace,monospace;color:var(--apv-muted)}
.apv-status{min-height:22px;text-align:center;color:var(--apv-muted);font-size:13px}
.apv-side{display:flex;flex-direction:column;gap:12px;min-height:0}
.apv-side>*{background:var(--apv-panel);border:1px solid var(--apv-line);border-radius:14px;padding:12px}
.apv-next{margin:8px auto;border-radius:8px;max-width:min(100%,42vh)}
.apv-next.is-end{opacity:.25}
[data-apv-cue]{font-size:14px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.apv-notes{flex:2 1 120px;display:flex;flex-direction:column;gap:6px;min-height:90px}
.apv-notes h2 span{float:right;letter-spacing:0;text-transform:none;font-size:13px}
[data-apv-notes]{flex:1;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-size:18px;line-height:1.55}
[data-apv-notes].is-empty{color:var(--apv-muted);font-size:14px}
.apv-picker{flex:1 1 90px;display:flex;flex-direction:column;gap:6px;min-height:90px}
.apv-picker ol{overflow:auto;list-style:none}
.apv-picker button{display:flex;gap:10px;width:100%;text-align:left;font-weight:500}
.apv-picker button span:first-child{min-width:2ch;color:var(--apv-muted)}
.apv-picker button[aria-current="true"]{background:color-mix(in srgb,var(--apv-accent) 26%,transparent)}
@media (max-width:860px){html,body{height:auto}.apv-main{grid-template-columns:minmax(0,1fr)}.apv-stage{container-type:normal}.apv-stage .apv-screen{width:100%;min-width:0}.apv-notes{flex:none}[data-apv-notes]{flex:none;min-height:14em;max-height:60vh}.apv-picker{flex:none}.apv-picker ol{max-height:40vh}}
/* One screen: only the slide, filling the window, with the keys still working. */
.apv-solo body{padding:0;background:#000;overflow:hidden}
.apv-solo :is(.apv-top,.apv-warnings,.apv-side,.apv-tools,.apv-status){display:none}
.apv-solo .apv-main{display:block}
.apv-solo .apv-stage{container-type:normal}
.apv-solo .apv-stage .apv-screen{position:fixed;left:50%;top:50%;translate:-50% -50%;width:min(100vw,177.7778vh);min-width:0;border-radius:0;box-shadow:none;z-index:10}
.apv-solo .apv-black{background:#000;color:#555}`;
