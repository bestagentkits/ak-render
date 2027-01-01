import { localizeChromeRuntime } from '../../render/chrome-runtime.js';
import { chromeFor } from '../../render/chrome-strings.js';

/** The whole LAN page. It has no deck bytes, pairing key or external dependencies. */
export function controller(nonce: string, lang?: string): string {
  const chrome = chromeFor(lang);
  // The language of the words on the page: one without a table reads in English.
  const pageLang = chrome('Slide remote') === 'Slide remote' ? 'en' : lang;
  const page = `<!doctype html>
<html lang="${pageLang}"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>${chrome('Slide remote')}</title>
<style nonce="${nonce}">
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;min-height:100vh;min-height:100svh;color:#f0f4fe;background:radial-gradient(ellipse 90% 24em at 18% -8%,#1b3445,transparent) no-repeat,#0c1019;font:16px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:30rem;margin:auto;padding:max(20px,env(safe-area-inset-top)) 20px max(24px,env(safe-area-inset-bottom))}
header,.row,.bar{display:flex;justify-content:space-between;gap:12px;align-items:center}
h1,h2,p{margin:0}
h1{font-size:17px;letter-spacing:-.02em}
h2,label,.small{font-size:12px;font-weight:650;letter-spacing:.1em;text-transform:uppercase;color:#b4bbca}
#link{font-size:13px;font-weight:600;color:#ffd79a}
#link.on{color:#7ee9cf}
#link::before{content:"";display:inline-block;vertical-align:2px;width:7px;height:7px;background:currentColor;border-radius:50%;margin-right:6px}
#tip{margin-top:3rem;font-size:20px;line-height:1.45}
#code{display:block;margin-top:1.5rem;font:600 44px ui-monospace,monospace;letter-spacing:.12em;color:#89efdc}
#position{font-size:clamp(60px,11vh,96px);line-height:1;font-weight:650;letter-spacing:-.065em}
#count{font-size:23px;color:#bdc7dc;margin-left:10px}
.bar{margin:32px 0 14px;align-items:baseline}
#reveal{font-size:14px;color:#b9cae4}
progress{display:block;width:100%;height:5px;border:0;border-radius:6px;overflow:hidden;background:#2a3242;accent-color:#7ee9cf}
progress::-webkit-progress-bar{background:#2a3242}
progress::-webkit-progress-value{background:#7ee9cf}
fieldset{margin:0;padding:0;border:0;min-width:0}
button,input{font:inherit;color:inherit;background:#1a2231;border:1px solid #343f51;border-radius:14px;padding:12px;min-height:52px;touch-action:manipulation}
button{font-weight:650;cursor:pointer}
button:focus-visible,input:focus-visible{outline:3px solid #adc5ff;outline-offset:3px}
button:disabled{opacity:.5;cursor:default}
button:active{filter:brightness(.85)}
.nav{display:grid;grid-template-columns:1fr 1.65fr;gap:12px;margin:26px 0 14px}
.nav button{display:flex;flex-direction:column;justify-content:space-between;align-items:start;height:clamp(108px,19vh,174px);padding:18px;font-size:19px;border-radius:20px}
svg{width:34px;height:34px}
#next{background:linear-gradient(120deg,#a4f6d1,#70e5dc);border-color:#aeffe1;color:#0d2929}
#jump{flex:1;min-width:0;width:5em;text-align:center}
#go,#timer{min-width:92px}
.clock{border-block:1px solid #293344;margin:22px 0;padding:20px 0}
.clock strong{font-size:clamp(17px,5vw,22px);display:block}
#notes{white-space:pre-wrap;overflow-wrap:anywhere;font-size:18px;line-height:1.55;margin-top:8px}
#hint{color:#b4bbca;font-size:14px;margin-top:16px}
@media (max-width:359px){:lang(vi) .nav button{padding-inline:12px;font-size:17px;white-space:nowrap}:lang(vi) label{letter-spacing:.02em}:lang(vi) #jump{padding-inline:8px}:lang(vi) #timer{white-space:nowrap;padding-inline:10px}:lang(vi) #link{white-space:nowrap}:lang(vi) .clock{gap:8px}:lang(vi) .clock .small{white-space:nowrap;letter-spacing:.02em;font-size:12px}}
</style></head><body><main>
<header><h1>${chrome('Slide remote')}</h1><span role="status" id="link">${chrome('Connecting')}</span></header>
<p id="tip">${chrome('Connecting to the presenter…')}</p><strong id="code"></strong>
<section id="stage" hidden>
<div class="bar" aria-live="polite"><div><span id="position"></span><span id="count"></span></div><span id="reveal"></span></div>
<progress aria-label="${chrome('Slide progress')}" id="progress"></progress>
<fieldset disabled>
<div class="nav">
<button id="back"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M27 16H5L16 5M5 16l11 11" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>${chrome('Back')}</button>
<button id="next"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M5 16H27L16 5M27 16L16 27" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>${chrome('Next')}</button>
</div>
<div class="row">
<label for="jump">${chrome('Jump to')}</label><input id="jump" type="number" min="1" inputmode="numeric" required placeholder="${chrome('Slide')}"><button id="go">${chrome('Go')}</button>
</div>
<div class="row clock">
<div><span class="small">${chrome('Elapsed')}</span><strong id="elapsed"></strong></div>
<div><span class="small">${chrome('Left')}</span><strong id="left"></strong></div>
<button id="timer">${chrome('Start')}</button>
</div>
</fieldset>
<section id="shared" hidden><h2>${chrome('Speaker notes')}</h2><p id="notes" dir="auto"></p></section>
<p id="hint" role="status"></p>
</section></main>
<script nonce="${nonce}">
(function () {
  'use strict';
  const by = id => document.getElementById(id);
  function say(node, text) {
    if (node.textContent !== String(text)) node.textContent = text;
  }
  const stage = by('stage'), controls = document.querySelector('fieldset'), link = by('link'), tip = by('tip');
  let epoch = 0, invite = location.hash.slice(1), key, permit, retry, busy = false, ended = false, queued;
  history.replaceState(null, '', '/');
  function clearNotes() {
    by('notes').textContent = '';
    by('shared').hidden = true;
  }
  function pause(label, message) {
    epoch += 1;
    permit = queued = undefined;
    link.className = '';
    say(link, label);
    controls.disabled = true;
    stage.hidden = true;
    tip.textContent = message;
    tip.hidden = false;
    by('code').textContent = '';
    clearNotes();
  }
  function end() {
    ended = true;
    invite = key = undefined;
    pause('Disconnected', 'Scan a fresh code on the presenter to pair again.');
  }
  function draw(value) {
    if (value.phase === 'pending') {
      pause('Confirm', 'Match these digits on the presenter, then approve this phone there.');
      by('code').textContent = value.code;
      return;
    }
    if (value.phase === 'moving') return;
    const view = value.snapshot;
    tip.hidden = true;
    by('code').textContent = '';
    stage.hidden = false;
    say(link, 'Connected');
    link.className = 'on';
    say(by('position'), view.slide);
    say(by('count'), '/ ' + view.count);
    by('progress').max = view.count;
    by('progress').value = view.slide;
    say(by('reveal'), view.steps ? 'Reveal ' + view.step + ' / ' + view.steps : '');
    by('back').disabled = view.slide === 1 && !view.step;
    by('next').disabled = view.slide === view.count && view.step === view.steps;
    by('jump').max = view.count;
    by('elapsed').textContent = view.elapsed;
    by('left').textContent = view.remaining;
    by('timer').textContent = view.running ? 'Pause' : view.elapsed === '0:00' ? 'Start' : 'Resume';
    if (view.notes) {
      if (by('notes').textContent !== view.notes) by('notes').textContent = view.notes;
      by('shared').hidden = false;
    } else clearNotes();
    permit = value.permit;
    controls.disabled = false;
  }
  async function poll() {
    if (busy || ended || document.hidden) return;
    clearTimeout(retry);
    if (!invite && !key) return end();
    busy = true;
    let wait = 380;
    const abort = new AbortController(), stop = setTimeout(() => abort.abort(), 2000);
    const sent = epoch, action = queued || {op:'sync'};
    queued = undefined;
    try {
      const response = await fetch(invite ? '/pair' : '/phone', {
        method:'POST', credentials:'omit', redirect:'error', signal:abort.signal,
        headers:{'Content-Type':'application/json', Authorization:'Bearer ' + (invite || key)},
        body:JSON.stringify(action)
      });
      if (response.status === 403) return end();
      if (response.status === 409) {
        by('hint').textContent = 'Slide state changed. Check your place and tap again.';
        wait = 50;
        return;
      }
      if (!response.ok) throw new Error();
      const value = await response.json();
      if (invite) { key = value.key; invite = undefined; }
      // An offline event invalidates an old reply. A successful new LAN
      // request works even if the OS reports that the Internet is offline.
      if (document.hidden || ended || sent !== epoch) return;
      if (queued && value.permit) {
        // Never retarget a tap to a newer view. Resync if a poll crossed it.
        if (queued.revision !== value.snapshot.revision) {
          queued = undefined;
          by('hint').textContent = 'Slide state changed. Check your place and tap again.';
        } else queued.permit = value.permit;
      }
      draw(value);
      if (queued) controls.disabled = true;
      if (value.snapshot) stage.dataset.revision = String(value.snapshot.revision);
      if (value.phase === 'moving') wait = 100;
    } catch (_) {
      pause('Reconnecting', 'Check Wi-Fi and keep the presenter open. Local controls still work. No taps will be replayed.');
      wait = 750;
    } finally {
      clearTimeout(stop);
      busy = false;
      if (!ended && !document.hidden) retry = setTimeout(poll, queued ? 0 : wait);
    }
  }
  function send(op, to) {
    if (!permit || controls.disabled) return;
    controls.disabled = true;
    by('hint').textContent = '';
    queued = {op, to, permit, revision:Number(stage.dataset.revision)};
    permit = undefined;
    poll();
  }
  ['next','back','timer'].forEach(op => { by(op).onclick = () => send(op); });
  by('go').onclick = function () {
    const jump = by('jump');
    if (jump.reportValidity()) { send('jump', jump.valueAsNumber); jump.value = ''; jump.blur(); }
  };
  by('jump').onkeydown = ev => { if (ev.key === 'Enter') by('go').click(); };
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) pause('Paused', 'Return to reconnect.');
    else poll();
  });
  window.addEventListener('offline', () => pause('Reconnecting', 'Check Wi-Fi. Local controls still work.'));
  window.addEventListener('online', poll);
  window.addEventListener('pagehide', end);
  poll();
}());
</script></body></html>`;
  return localizeChromeRuntime(page, lang);
}
