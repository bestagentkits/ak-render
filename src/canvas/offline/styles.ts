/** Fixed local shell. All authored colors remain inside the drawing. */
export const styles = `
:root{color-scheme:light;--paper:#f5f6f3;--ink:#1b312e;--muted:#556561;--line:#d5dfdb;--accent:#14644f;--soft:#e5eee9;--button:#fff;--surface:#fff;--focus:#155ac4}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--paper:#0d1719;--ink:#ebf7f4;--muted:#b6c7c5;--line:#344749;--accent:#93e3cd;--soft:#1b3835;--button:#122b29;--surface:#192328;--focus:#7fbaff}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.48 system-ui,sans-serif}
main{width:min(960px,100%);margin:auto;padding:clamp(16px,4vw,48px) clamp(14px,3vw,32px)}
header,.brand,.controls{display:flex;gap:10px;align-items:center}
header{justify-content:space-between}
.brand{font:650 23px/1 system-ui,sans-serif;letter-spacing:-1px}
.brand svg{color:var(--accent)}
header span{border-radius:99px;padding:5px 11px;background:var(--soft);color:var(--accent);font-size:13px;font-weight:600}
p{color:var(--muted);margin:12px 0 22px}
#preview{display:block;width:100%;height:auto;max-height:65vh;object-fit:contain}
section{margin-top:20px;display:flex;flex-wrap:wrap;gap:12px 20px;justify-content:space-between}
.controls{flex-wrap:wrap;gap:7px;min-width:0}
label{font-size:14px;color:var(--muted)}
button,select{background:var(--surface);color:inherit;font:550 14px/1.4 system-ui,sans-serif;border:1px solid var(--line);border-radius:9px;min-height:41px;padding:8px 12px;cursor:pointer}
button:hover,select:hover{border-color:var(--accent)}
button:disabled{opacity:.55;cursor:default}
#copy{color:var(--button);background:var(--accent);border-color:var(--accent)}
select{min-width:0;max-width:min(160px,100%);text-overflow:ellipsis}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
#print-note{display:none}
#status{font-size:14px;overflow-wrap:anywhere}
details{padding-top:14px;border-top:1px solid var(--line);font-size:14px;color:var(--muted)}
summary{cursor:pointer;color:var(--ink);font-weight:600}
details p{margin:8px 0}
li{overflow-wrap:anywhere}
@media(max-width:550px){section,.controls{width:100%}.controls>*{flex:auto}#copy{flex-basis:100%}select{max-width:40%}#notice{font-size:14px}}
@media print{main{padding:0}header,#notice,#editor,section,#status,details{display:none!important}#preview[src]{display:block!important;max-height:92vh}#print-note:not(:empty){display:block;margin:0 0 6px;color:#222;font-size:11px}}
`;
