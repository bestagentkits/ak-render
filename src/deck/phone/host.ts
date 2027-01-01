import { type Chrome, chromeFor } from '../../render/chrome-strings.js';
import { serializeJsonForScript } from '../../render/escape.js';

/** Wired into the console only on the speaker's loopback listener. */
export function hostControls(key: string, chrome: Chrome = chromeFor(undefined)) {
  const markup = `<button id="phone-open" type="button" aria-haspopup="dialog">${chrome('Pair phone')}</button>
<dialog id="phone" aria-labelledby="phone-title">
  <h2 id="phone-title">${chrome('Phone remote')}</h2>
  <p id="phone-tip" role="status"></p>
  <img id="phone-qr" alt="${chrome('One-time pairing invitation')}" width="246" height="246" hidden>
  <strong id="phone-code" hidden></strong>
  <p id="phone-time"></p>
  <label hidden><input id="phone-notes" type="checkbox" autocomplete="off"> ${chrome('Share current speaker notes')}</label>
  <p id="phone-error" role="alert"></p>
  <div>
    <button type="button" id="phone-start" class="apv-primary">${chrome('Show QR code')}</button>
    <button type="button" id="phone-approve" class="apv-primary" hidden>${chrome('Approve phone')}</button>
    <button type="button" id="phone-end" hidden>${chrome('Revoke')}</button>
    <button type="button" id="phone-close">${chrome('Close')}</button>
  </div>
</dialog>`;
  const css = `
#phone-open{border-color:var(--apv-line);align-self:center}
#phone-open[data-on]{color:#77e9cd;border-color:#388b7c}
#phone{padding:26px;border:1px solid #3d475b;border-radius:20px;background:var(--apv-panel);color:var(--apv-text);width:min(400px,94vw);box-shadow:0 30px 100px #000a}
#phone::backdrop{background:#050810c9}
#phone h2{color:var(--apv-text);font-size:20px;letter-spacing:-.02em;text-transform:none}
#phone p{margin:12px 0}
#phone-qr,#phone-code{display:block;margin:20px auto;text-align:center;border-radius:10px;max-width:100%;height:auto}
#phone-code{font:600 42px ui-monospace,monospace;letter-spacing:.12em;color:#89efdc}
#phone-time{font-size:13px;color:#b3becf}
#phone label{display:flex;align-items:center;gap:10px;padding:16px 0}
#phone-notes{width:20px;height:20px}
#phone-error{color:var(--apv-warn)}
#phone div{display:flex;gap:8px;flex-wrap:wrap;margin-top:20px}
#phone button{min-height:42px;border-color:#4b5568}
#phone-end{color:#ffbebc}
#phone-close{margin-left:auto}
.apv-solo #phone{display:none}
`;
  const runtime = `
  var revision = 0;
  (function () {
    var access = ${serializeJsonForScript(key)};
    var dialog = q('#phone'), open = q('#phone-open'), invite = q('#phone-start'), end = q('#phone-end');
    var qr = q('#phone-qr'), code = q('#phone-code'), approve = q('#phone-approve'), share = q('#phone-notes');
    var tip = q('#phone-tip'), error = q('#phone-error'), time = q('#phone-time');
    var state = {phase:'idle'}, pending = null, busy = false, timeout;
    // Only the speaker can opt in. A stale heartbeat cannot resume sharing.
    var wantsNotes = false, revoking = false;
    q('.apv-top h1').after(open);
    function render(value) {
      state = value;
      var active = value.phase === 'active', idle = value.phase === 'idle';
      invite.hidden = !idle;
      approve.hidden = code.hidden = value.phase !== 'pending';
      code.textContent = value.code || '';
      qr.hidden = value.phase !== 'invited';
      if (value.qr) qr.src = value.qr;
      if (qr.hidden) qr.removeAttribute('src');
      end.hidden = idle;
      share.parentNode.hidden = !active;
      if (idle) { wantsNotes = false; revoking = false; }
      share.checked = active && wantsNotes;
      share.disabled = revoking;
      open.textContent = active ? 'Phone paired' + (wantsNotes && value.share ? ' · Notes on' : '') : idle ? 'Pair phone' : 'Pairing…';
      open.toggleAttribute('data-on', active);
      var message = {
        idle: 'On trusted Wi-Fi, scan the private code with your phone. Keep it off the audience screen. Notes start off.',
        invited: 'Scan once with the phone camera. Use the same Wi-Fi and a trusted certificate. Never bypass a security warning.',
        pending: 'Do the six digits match your phone? Approve only if they match.',
        active: 'One phone can move the slides and control the timer. Revoke to disconnect it.'
      }[value.phase];
      if (tip.textContent !== message) tip.textContent = message;
      time.textContent = idle ? '' : (active ? 'Access' : 'Invitation') + ' expires in ' + clock(Math.ceil(Math.max(0, value.until - Date.now()) / 1000));
    }
    function request(action) {
      pending = action;
      if (!busy) poll();
    }
    async function poll() {
      clearTimeout(timeout);
      busy = true;
      var action = pending || {op:'sync'};
      pending = null;
      if (revoking) action = {op:'revoke'};
      else if (state.phase === 'active' && state.share !== wantsNotes) {
        action = {op:'share', share:wantsNotes};
      }
      var body = Object.assign({
        id: state.id, revision: revision, slide: at + 1, count: slides.length, step: step, steps: slides[at].steps,
        elapsed: q('[data-apv-elapsed]').textContent, remaining: q('[data-apv-remaining]').textContent, running: running
      }, action);
      if (state.share && wantsNotes && action.op === 'sync') body.notes = slides[at].notes || '';
      var abort = new AbortController(), stop = setTimeout(function () { abort.abort(); }, 2500);
      try {
        var response = await fetch('/host', {method:'POST', signal:abort.signal, credentials:'omit', redirect:'error',
          headers:{'Content-Type':'application/json', Authorization:'Bearer ' + access}, body:JSON.stringify(body)});
        if (!response.ok) throw new Error();
        var result = await response.json(), move = result.move;
        error.textContent = '';
        render(result);
        if (!revoking && !pending && move && move.revision === revision && move.until > Date.now()) {
          if (move.op === 'next') next();
          else if (move.op === 'back') back();
          else if (move.op === 'timer') timer();
          else if (move.op === 'jump') go(move.to - 1, 0);
        }
      } catch (_) {
        error.textContent = 'Phone link unavailable. Keep presenting here. Stop the command to end access.';
        qr.hidden = true;
        code.hidden = true;
        // A failed toggle must never leave the next poll sending notes.
        wantsNotes = false;
        share.checked = false;
        open.textContent = 'Phone unavailable';
      } finally {
        clearTimeout(stop);
        busy = false;
        if (pending) poll();
        else if (state.phase !== 'idle') timeout = setTimeout(poll, state.phase === 'active' ? 170 : 400);
      }
    }
    render(state);
    open.addEventListener('click', function (e) { e.stopPropagation(); if (ready) dialog.showModal(); });
    dialog.addEventListener('click', function (e) { e.stopPropagation(); });
    dialog.addEventListener('keydown', function (e) { e.stopPropagation(); });
    q('#phone-close').onclick = function () { dialog.close(); };
    invite.onclick = function () { request({op:'invite'}); };
    end.onclick = function () {
      revoking = true;
      wantsNotes = share.checked = false;
      share.disabled = true;
      request({op:'revoke'});
    };
    approve.onclick = function () { request({op:'approve', code:state.code}); };
    share.onchange = function () { wantsNotes = share.checked; request({op:'sync'}); };
    window.addEventListener('pagehide', function () {
      if (!state.id) return;
      fetch('/host', {method:'POST', keepalive:true, credentials:'omit', redirect:'error',
        headers:{'Content-Type':'application/json', Authorization:'Bearer ' + access},
        body:JSON.stringify({op:'revoke', id:state.id})}).catch(function () {});
    });
  }());
`;
  return { css, markup, runtime };
}
