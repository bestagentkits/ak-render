/**
 * The trusted preview shell a `previewUrl` opens.
 *
 * The shell is a fixed page this module owns, never compiler output and never
 * agent content. It reads its viewer capability from the URL fragment (never
 * sent in a request), removes it from the address bar, and exchanges it once
 * (`POST <base>/access`, token in a header) for an `HttpOnly; SameSite=Strict`
 * cookie scoped to the session path. Every later request (event stream,
 * snapshot, frames) carries only that cookie, so no request URL holds the
 * token and neither this script after the exchange nor the sandboxed page can
 * read it. It then subscribes to the session's event stream and shows each
 * committed revision in a sandboxed frame: the first one, and any that needs
 * new assets or a widget without an in-place lifecycle, loads from the frame
 * route; every other one is fetched as reconcilable parts (`/patch`) and posted
 * into the open frame, which applies it in place (`live-reconcile.ts`).
 * The page itself is the canonical compiled HTML, unchanged: the shell never
 * injects into it, and the final offline artifact never learns about live.
 *
 * Viewer controls, per viewer and never sent to the writer:
 * - Pause / Resume updates: pausing keeps the stream and the agent running and
 *   only stops applying revisions; resuming loads the latest revision.
 * - Animations: off loads the motion-off variant. The reader's reduced-motion
 *   setting turns it off by default, as does a session started with
 *   `motion: false`.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import { LIVE_SKELETON_KINDS } from '../motion/live-motion.js';
import { LIVE_HAVE_LIMIT } from './live-reconcile.js';

/** A fresh random nonce, base64. */
export function shellNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * The shell's CSP: its own nonce-bound script and style, same-origin event
 * stream and frames, nothing else. The bearer never reaches this page.
 */
export function shellCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "frame-src 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * Response CSP for one frame: the compiled page runs in an opaque origin, so
 * it can read neither the shell nor the viewer capability's other routes, and
 * only the shell (same origin) may frame it.
 */
export const LIVE_FRAME_CSP =
  "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads; frame-ancestors 'self'";

/** Security headers every shell and frame response carries. */
export const LIVE_HTML_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
};

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--panel:#ffffffd9;--ink:#14171c;--muted:#5b6472;--line:#dfe3ea;--accent:#2f6fec;--ok:#1d8a5b;--warn:#b26a00;--bad:#c2372f;--sk:#e7eaf0;--sk2:#f1f3f7}
@media (prefers-color-scheme:dark){:root{--bg:#0e1116;--panel:#161b22d9;--ink:#e8ecf2;--muted:#9aa4b2;--line:#262d38;--accent:#6c9dff;--ok:#43c08a;--warn:#e3a23b;--bad:#ff6b61;--sk:#1b212b;--sk2:#222a36}}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
body{display:grid;grid-template-rows:auto 1fr}
header{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem;padding:.6rem 1rem;background:var(--panel);backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
.brand{font-weight:600;letter-spacing:.01em;margin-right:auto;display:flex;align-items:center;gap:.6rem;min-width:0}
.brand small{color:var(--muted);font-weight:400}
.pill{display:inline-flex;align-items:center;gap:.4rem;padding:.15rem .6rem;border:1px solid var(--line);border-radius:999px;font-size:12px;color:var(--muted);white-space:nowrap}
.dot{width:.5rem;height:.5rem;border-radius:50%;background:var(--muted)}
[data-state=live] .dot{background:var(--ok)}[data-state=paused] .dot,[data-state=connecting] .dot{background:var(--warn)}[data-state=ended] .dot,[data-state=error] .dot{background:var(--bad)}[data-state=completed] .dot{background:var(--accent)}
button{font:inherit;color:var(--ink);background:transparent;border:1px solid var(--line);border-radius:.5rem;padding:.3rem .75rem;cursor:pointer}
button:hover:not(:disabled){border-color:var(--accent)}button:disabled{opacity:.55;cursor:default}button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:#fff}
main{position:relative;min-height:0}
iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:var(--bg);opacity:1}
iframe.incoming{opacity:0}
.empty{max-width:46rem;margin:3rem auto;padding:0 1.25rem;display:grid;gap:1rem}
.empty p{margin:0;color:var(--muted)}
.sk{border-radius:.75rem;background:linear-gradient(90deg,var(--sk),var(--sk2),var(--sk));background-size:200% 100%}
@media (prefers-reduced-motion:no-preference){body:not(.still) .sk{animation:sh 1.6s linear 3}}
@keyframes sh{to{background-position:-200% 0}}
.sk.h{height:3.2rem;width:70%}.sk.l{height:1rem}.sk.s{width:55%}.sk.b{height:9rem}
.plan{display:grid;gap:1rem}.plan .sk{min-height:1rem}
.sk.k-header{height:4.6rem;width:72%}.sk.k-text{height:4.2rem}.sk.k-card{height:7.5rem}.sk.k-list{height:8rem}
.sk.k-chart{height:13rem}.sk.k-table{height:11rem}.sk.k-media,.sk.k-video{aspect-ratio:16/9}.sk.k-block{height:5rem}
#replay[hidden]{display:none}
.notice{margin:3rem auto;max-width:36rem;padding:1.25rem 1.5rem;border:1px solid var(--line);border-radius:.75rem;background:var(--panel)}
.notice h2{margin:0 0 .4rem;font-size:1.05rem}.notice p{margin:0;color:var(--muted)}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media print{header{display:none}}
`;

const SCRIPT = (kinds: string) => `
(() => {
  const base = location.pathname.replace(/\\/+$/, '');
  // The token lives in the fragment only until it becomes an HttpOnly cookie.
  let token = new URLSearchParams(location.hash.slice(1)).get('t');
  if (location.hash) history.replaceState(null, '', base);
  const $ = (id) => document.getElementById(id);
  const main = $('stage'), status = $('status'), label = $('label'), rev = $('rev'), say = $('say');
  const pauseBtn = $('pause'), motionBtn = $('motion'), replayBtn = $('replay');
  const kinds = ${kinds};
  // Blocks changed since this viewer's frame, from the events: key -> { mode, revision }.
  const marks = new Map();
  let replaying = false, completed = false, settleTimer = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  // The writer's last media report per block key (states only) and, on a surface
  // that serves the page's local files, the frame base they resolve under.
  let mediaStates = {}, frameBase = base;
  let retryDelay = 0, streamTimer = 0, lastId = '', streamOpened = false, waitingSaid = '';
  let latest = 0, applied = 0, paused = false, still = reduced.matches, loading = false, ended = false, revoked = false, finalizing = false, current = null, source = null;
  // Only a real change touches the polite pill, so a screen reader hears each state once.
  const setState = (state, text) => {
    if (status.dataset.state === state && label.textContent === text) return;
    status.dataset.state = state; label.textContent = text;
  };
  // The badge while updates flow: Live, or Finalizing once the author called finish.
  const flowing = () => (finalizing ? setState('live', 'Finalizing') : setState('live', 'Live'));
  const announce = (text) => { say.textContent = text; };
  const notice = (title, text) => {
    main.replaceChildren();
    const box = document.createElement('div'); box.className = 'notice'; box.setAttribute('role', 'status');
    const h = document.createElement('h2'); h.textContent = title; const p = document.createElement('p'); p.textContent = text;
    box.append(h, p); main.append(box);
  };
  const setPaused = (value) => {
    paused = value; pauseBtn.setAttribute('aria-pressed', String(paused));
    pauseBtn.textContent = paused ? 'Resume updates' : 'Pause updates';
  };
  // A finished or ended session has nothing left to pause.
  const stopControl = () => { setPaused(false); pauseBtn.disabled = true; };
  const noAccess = () => {
    ended = true; revoked = true; stopControl(); if (source) source.close(); clearTimeout(streamTimer);
    setState('error', 'No access');
    notice('Preview unavailable', 'This link expired, was revoked, or the session no longer exists. Open the full preview link again; this browser must allow cookies for this site.');
  };
  const setStill = (value) => {
    still = value; document.body.classList.toggle('still', still);
    motionBtn.setAttribute('aria-pressed', String(still)); motionBtn.textContent = still ? 'Animations off' : 'Disable animations';
    replayBtn.disabled = still;
  };
  // Before the first frame: the planned outline as semantic skeletons, no fake content.
  const plan = (outline) => {
    const empty = main.querySelector('.empty');
    if (!empty || current || !Array.isArray(outline) || outline.length === 0) return;
    let list = empty.querySelector('.plan');
    if (!list) { list = document.createElement('div'); list.className = 'plan'; empty.querySelectorAll('.sk').forEach((n) => n.remove()); empty.append(list); }
    list.replaceChildren(...outline.slice(0, 12).map((entry) => {
      const node = document.createElement('div');
      node.className = 'sk k-' + (kinds[entry && entry.type] || 'block');
      return node;
    }));
  };
  const keysOf = (mode) => [...marks].filter(([, m]) => m.mode === mode && m.revision > applied).map(([key]) => encodeURIComponent(key)).slice(0, 32).join(',');
  // The open frame: its asset manifest and the blocks it holds, as it reported them.
  let info = null, incoming = null, waiting = null, forceFrame = false, retryTimer = 0;
  const marksQuery = () => (still ? '&still=1' : '&enter=' + keysOf('enter') + '&change=' + keysOf('change'));
  const post = (frame, message) => { message.ak = 'live-shell'; frame.contentWindow.postMessage(message, '*'); };
  const sendMedia = (frame) => { if (frame && !paused) post(frame, { type: 'media', states: mediaStates }); };
  const MEDIA_WORDS = { pending: 'is on the way', processing: 'is processing', ready: 'is ready', failed: 'is not available', blocked: 'was blocked' };
  const readInfo = (data) => ({
    manifest: data.manifest,
    blocks: new Map((Array.isArray(data.blocks) ? data.blocks : []).map((b) => [b.key, b])),
    labels: data.labels && typeof data.labels === 'object' ? data.labels : {},
  });
  // A media block is announced by its alt text or description; its key means nothing to a listener.
  const mediaName = (key) => {
    const label = info && Object.prototype.hasOwnProperty.call(info.labels, key) ? info.labels[key] : '';
    return typeof label === 'string' && label.trim() !== '' ? label.trim().slice(0, 160) : 'A media file';
  };
  // One answer from the current frame, or null after a short wait.
  const ask = (type, message, ms) => new Promise((resolve) => {
    if (!current) { resolve(null); return; }
    const timer = setTimeout(() => { waiting = null; resolve(null); }, ms);
    waiting = { type, done: (data) => { clearTimeout(timer); waiting = null; resolve(data); } };
    post(current, message);
  });
  const settled = (target, replay, how) => {
    applied = target; loading = false;
    main.querySelectorAll('.empty').forEach((node) => node.remove());
    rev.textContent = 'Revision ' + applied;
    main.dataset.update = how;
    const added = [...marks.values()].filter((m) => m.mode === 'enter' && m.revision <= target).length;
    const changed = [...marks.values()].filter((m) => m.mode === 'change' && m.revision <= target).length;
    for (const [key, m] of [...marks]) if (m.revision <= target) marks.delete(key);
    if (replay) { setState('completed', 'Replay'); announce('Replaying the reveal of the finished page. Nothing new is being built.'); setTimeout(() => { if (completed) setState('completed', 'Completed'); }, 2400); }
    else announce('Preview updated to revision ' + applied + (added ? ', ' + added + ' added' : '') + (changed ? ', ' + changed + ' updated' : ''));
    load();
  };
  // A whole frame: first load, new assets, a widget without an in-place
  // lifecycle, or a refused patch. The reader's view carries over to it.
  const loadFrame = (target, replay) => {
    forceFrame = false;
    const keep = replay ? Promise.resolve(null) : ask('view', { type: 'view' }, 200);
    keep.then((reply) => {
      const view = reply && reply.view;
      const frame = document.createElement('iframe');
      frame.title = 'Live page preview, revision ' + target;
      frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads');
      frame.className = current ? 'incoming' : '';
      frame.src = frameBase + '/frame?r=' + target + '&live=1' + (replay ? '&replay=1' + (still ? '&still=1' : '') : marksQuery());
      let swapped = false;
      const swap = () => {
        if (swapped) return; swapped = true;
        // The next revision patches against this frame, even when its restore
        // answer is still on the way: its own holdings, or none until it says so.
        info = incoming && incoming.frame === frame ? incoming.info : null;
        incoming = null;
        const old = current; current = frame;
        // Swap at once: the held blocks are identical, and the new frame's own
        // choreography presents what changed, so a crossfade would only ghost.
        frame.classList.remove('incoming');
        if (old) old.remove();
        settled(target, replay, 'frame');
      };
      incoming = { frame, view, swap, info: null };
      // A frame without the reconcile runtime (no script) still shows once loaded.
      frame.addEventListener('load', () => setTimeout(swap, view ? 400 : 0), { once: true });
      main.append(frame);
    });
  };
  const load = () => {
    if (revoked || paused || loading || latest === 0 || latest === applied) return;
    loading = true;
    const target = latest;
    const replay = replaying; replaying = false;
    if (!current || !info || forceFrame || replay) { loadFrame(target, replay); return; }
    const have = info.blocks.size <= ${LIVE_HAVE_LIMIT} ? [...info.blocks.values()].map((b) => b.hash).join(',') : '';
    fetch(base + '/patch?r=' + target + marksQuery() + '&have=' + have, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('patch ' + r.status))))
      .then((patch) => {
        if (!patch || typeof patch.revision !== 'number' || patch.revision <= applied) { loading = false; return; }
        // Anything the open frame cannot take in place loads a whole frame.
        const touched = patch.order.filter((key) => !info.blocks.has(key) || info.blocks.get(key).hash !== patch.blocks[key].hash);
        const gone = [...info.blocks.keys()].filter((key) => !patch.blocks[key]);
        const remount = touched.some((key) => patch.blocks[key].life === 'remount' || (info.blocks.has(key) && info.blocks.get(key).life === 'remount'))
          || gone.some((key) => info.blocks.get(key).life === 'remount');
        if (patch.manifest !== info.manifest || remount) { loadFrame(patch.revision, false); return; }
        return ask('applied', { type: 'patch', patch }, 4000).then((answer) => {
          if (!answer || !answer.ok) { loadFrame(patch.revision, false); return; }
          settled(patch.revision, false, 'patch');
        });
      })
      .catch(() => {
        // The stream is still the source of truth; try again shortly.
        loading = false; clearTimeout(retryTimer); retryTimer = setTimeout(load, 2000);
      });
  };
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.ak !== 'live-frame' || typeof data.type !== 'string') return;
    if (incoming && event.source === incoming.frame.contentWindow) {
      if (data.type === 'ready') {
        incoming.info = readInfo(data);
        sendMedia(incoming.frame);
        if (incoming.view) {
          // A frame may only focus its own field while it holds the focus: when
          // the reader is in the old frame, the new one takes it before its
          // restore puts back the field and caret.
          if (incoming.view.focus && current && document.activeElement === current) incoming.frame.focus({ preventScroll: true });
          post(incoming.frame, { type: 'restore', view: incoming.view });
        }
      }
      if (data.type === 'ready' && !incoming.view) { info = incoming.info; return; }
      if (data.type === 'restored') { info = incoming.info; incoming.swap(); }
      return;
    }
    if (!current || event.source !== current.contentWindow) return;
    if (data.type === 'ready') { info = readInfo(data); sendMedia(current); }
    if (waiting && waiting.type === data.type) waiting.done(data);
  });
  const reloadCurrent = () => { applied = 0; forceFrame = true; load(); };
  replayBtn.addEventListener('click', () => { if (still || loading) return; replaying = true; reloadCurrent(); });
  pauseBtn.addEventListener('click', () => {
    if (ended) return;
    setPaused(!paused);
    if (paused) setState('paused', 'Paused'); else { flowing(); sendMedia(current); load(); }
  });
  motionBtn.addEventListener('click', () => { setStill(!still); reloadCurrent(); });
  setStill(still);
  const onEvent = (message) => {
    // The last event seen: a stream opened after a refusal resumes after it.
    if (message.lastEventId) lastId = message.lastEventId;
    let data; try { data = JSON.parse(message.data); } catch { return; }
    if (typeof data.revision === 'number' && data.revision > latest) latest = data.revision;
    if (typeof data.motion === 'boolean' && !data.motion && !still) setStill(true);
    if (typeof data.key === 'string') {
      const held = marks.get(data.key);
      if (message.type === 'block.committed') marks.set(data.key, { mode: 'enter', revision: data.revision });
      else if (message.type === 'block.replaced') marks.set(data.key, { mode: held && held.mode === 'enter' && held.revision > applied ? 'enter' : 'change', revision: data.revision });
      else if (message.type === 'block.removed') marks.delete(data.key);
    }
    switch (message.type) {
      case 'layout.planned': plan(data.outline); break;
      case 'snapshot': marks.clear(); if (data.media && typeof data.media === 'object') { mediaStates = data.media; sendMedia(current); } break;
      case 'media.status': {
        const entry = { state: data.media };
        for (const field of ['stage', 'reason', 'width', 'height']) if (data[field] !== undefined) entry[field] = data[field];
        mediaStates = Object.assign({}, mediaStates, { [data.key]: entry });
        sendMedia(current);
        if (!paused && MEDIA_WORDS[data.media]) announce(mediaName(data.key) + ' ' + MEDIA_WORDS[data.media] + (data.stage ? ' (' + data.stage + ')' : ''));
        return;
      }
      case 'session.finalizing': finalizing = true; if (!paused) flowing(); break;
      case 'session.completed':
        // Final: stop listening, show the last revision, nothing left to pause.
        ended = true; finalizing = false; completed = true; source.close(); stopControl();
        setState('completed', 'Completed'); announce('The page is complete.');
        replayBtn.hidden = false;
        load(); return;
      case 'session.failed': finalizing = false; if (!paused) setState('error', 'Finishing failed'); break;
      case 'session.cancelled':
        ended = true; revoked = true; source.close(); stopControl();
        setState('ended', 'Ended');
        notice('Live preview ended', data.reason === 'expired' ? 'This live session expired.' : data.reason === 'disabled' ? 'The author turned live preview off for this page.' : 'The author cancelled this live session.');
        return;
      default:
        if (data.status === 'finalizing') finalizing = true;
        if (!paused) flowing();
    }
    // One commit arrives as several events; load once they are all in, so the
    // frame knows every block the commit added or changed.
    clearTimeout(settleTimer); settleTimer = setTimeout(load, 40);
  };
const types = ${JSON.stringify([
  'session.started',
  'layout.planned',
  'block.committed',
  'block.replaced',
  'block.removed',
  'media.status',
  'session.finalizing',
  'session.completed',
  'session.failed',
  'session.cancelled',
  'snapshot',
])};
  const begin = () => {
    // The snapshot first: the motion opt-out, the media states and the asset base.
    fetch(base + '/snapshot', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((snap) => {
      if (snap && snap.motion === false && !still) setStill(true);
      if (snap && snap.media && typeof snap.media === 'object') mediaStates = snap.media;
      if (snap && typeof snap.assets === 'string' && /^[A-Za-z0-9_-]{24}$/.test(snap.assets)) frameBase = base + '/m/' + snap.assets;
    }).catch(() => {}).then(listen);
  };
  // A refused stream says nothing to EventSource, which just closes. Only a
  // 404 means access ended; a viewer cap, a rate limit, a server error, a
  // proxy answering something other than a stream or a dropped network is
  // temporary, so the shell says so and tries again, backing off.
  const retryAfter = (response) => Math.min(60, Number(response && response.headers.get('retry-after')) || 0) * 1000;
  // The next wait: exponential up to 30 s, jittered so viewers of one session
  // spread out, and never shorter than the server's retry-after.
  const nextDelay = (hint) => {
    retryDelay = Math.min(30000, retryDelay ? retryDelay * 2 : 1000);
    const spread = Math.random() * 0.5;
    return hint > 0 ? Math.max(retryDelay, hint) * (1 + spread) : retryDelay * (0.5 + spread);
  };
  const later = (fn, hint) => {
    clearTimeout(streamTimer);
    streamTimer = setTimeout(() => { if (!ended) fn(); }, nextDelay(hint || 0));
  };
  // Waiting is said once per reason, not once per try.
  const waitingFor = (reason) => {
    if (reason === 'limit') {
      setState('error', 'Too many viewers');
      if (waitingSaid !== 'limit') announce('This preview already has as many viewers as it allows. Trying again shortly.');
    } else setState('connecting', 'Reconnecting');
    waitingSaid = reason;
  };
  const refused = (response, fn) => {
    if (response && response.status === 404) { noAccess(); return; }
    (response && response.status === 429 ? response.json().catch(() => null) : Promise.resolve(null)).then((body) => {
      if (ended) return;
      waitingFor(body && body.code === 'LIVE_LIMIT' ? 'limit' : 'retry');
      later(fn, retryAfter(response));
    });
  };
  const isStream = (response) => (response.headers.get('content-type') || '').includes('text/event-stream');
  // Ask why the stream was refused with one HEAD, which never opens a stream
  // or holds a viewer slot. A stream that never opened goes on backing off
  // even when the probe passes, so a proxy that breaks only the stream cannot
  // turn the retry into a storm.
  const passed = () => { if (streamOpened) listen(); else later(listen, 0); };
  const probe = () => {
    fetch(base + '/events', { method: 'HEAD', cache: 'no-store' })
      .then((r) => {
        if (r.ok && isStream(r)) { passed(); return; }
        if (r.status !== 429) { refused(r.ok ? null : r, probe); return; }
        // A HEAD has no body to say which limit it hit. At a limit a GET is
        // refused without opening a stream, and its body says which one.
        const abort = new AbortController();
        return fetch(base + '/events', { cache: 'no-store', signal: abort.signal }).then((g) => {
          if (g.ok) { abort.abort(); if (isStream(g)) passed(); else refused(null, probe); return; }
          refused(g, probe);
        });
      })
      .catch(() => { if (!ended) refused(null, probe); });
  };
  const listen = () => {
    streamOpened = false;
    source = new EventSource(base + '/events' + (lastId ? '?cursor=' + encodeURIComponent(lastId) : ''));
    for (const type of types) source.addEventListener(type, onEvent);
    source.addEventListener('open', () => {
      streamOpened = true; retryDelay = 0; waitingSaid = '';
      if (!ended) (paused ? setState('paused', 'Paused') : flowing());
    });
    source.addEventListener('error', () => {
      if (ended) return;
      if (waitingSaid === '') setState('connecting', 'Reconnecting');
      if (source.readyState === EventSource.CLOSED) probe();
    });
  };
  setState('connecting', 'Connecting');
  if (!token) { begin(); return; }
  // Exchange the fragment's token once; a reload then rides the cookie alone.
  // Only a 404 is final; anything else is retried with the same token.
  const exchange = () => {
    fetch(base + '/access', { method: 'POST', headers: { 'x-live-viewer': token }, cache: 'no-store' })
      .then((r) => {
        if (r.ok) { token = null; retryDelay = 0; begin(); return; }
        if (r.status === 404) token = null;
        refused(r, exchange);
      })
      .catch(() => { if (!ended) refused(null, exchange); });
  };
  exchange();
})();
`;

/** The shell document. Static apart from the nonce: it holds no session data. */
export function previewShellHtml(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Live preview · AK Render</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<header>
  <div class="brand">Live preview <small id="rev">Waiting for the first block</small></div>
  <span class="pill" id="status" data-state="connecting" aria-live="polite"><span class="dot" aria-hidden="true"></span><span id="label">Connecting</span></span>
  <button type="button" id="pause" aria-pressed="false">Pause updates</button>
  <button type="button" id="motion" aria-pressed="false">Disable animations</button>
  <button type="button" id="replay" hidden title="Replays the reveal of the finished page; nothing new is being built">Replay reveal</button>
</header>
<main id="stage">
  <div class="empty" aria-busy="true">
    <p>The agent is building this page. Blocks appear here as each one is validated and committed.</p>
    <div class="sk h"></div><div class="sk l"></div><div class="sk l s"></div><div class="sk b"></div><div class="sk l"></div><div class="sk l s"></div>
  </div>
</main>
<div class="vh" id="say" aria-live="polite"></div>
<noscript><p class="notice">The live preview needs JavaScript. The finished page works without it.</p></noscript>
<script nonce="${nonce}">${SCRIPT(JSON.stringify(LIVE_SKELETON_KINDS))}</script>
</body>
</html>
`;
}
