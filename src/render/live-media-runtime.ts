/**
 * The media half of a live preview frame (#105, epic #101), emitted only into
 * frames compiled with `RenderOptions.livePreview`. A final page, CLI render or
 * `finish` never contains any of it.
 *
 * Two inputs decide what a reader sees for each image, video or audio element:
 *
 * - the writer's report for the block that holds it (`media.status`, relayed
 *   by the trusted shell as `{ type: 'media', states }`): `pending`,
 *   `processing` (with a stage only when the pipeline named one), `ready`,
 *   `failed` or `blocked`, plus a declared size;
 * - what the browser itself observes: the file is loading, loaded, or failed.
 *
 * While a block's file is `pending` or `processing`, or after it failed or was
 * blocked, the element gives way to a panel of the same box (the declared
 * size, else the box the element already had, else the kind's default ratio)
 * that says so in words, shows the video's own poster when it has one, and
 * keeps the image's alt text or the video's description readable. Nothing is
 * invented: no thumbnail that does not exist, no progress number. A loading
 * image keeps its reserved box and fades in once decoded (motion permitting);
 * a file the browser could not load offers **Try again**, which only asks for
 * the same reference again. `ready` asks again for a file that had not arrived.
 *
 * Video and audio never play by themselves: nothing here calls `play()`. In a
 * live frame they start with `preload="none"` and move to `metadata` only once
 * their block is not waiting, and never under a data-saver preference; the
 * reader's click on the native controls fetches and plays. An element that is
 * playing is never hidden or reloaded by a report, and an update that keeps its
 * source keeps the element (`live-reconcile-runtime.ts`).
 *
 * Every listener sits on the element it observes, so a replaced or removed
 * block releases them with its elements; no object URL is ever created.
 * Without JavaScript none of this exists and the frame is the compiled page.
 */

import { MOTION_ALLOWED } from './motion.js';

/** Words for each stage a writer may report. */
const STAGE_TEXT: Readonly<Record<string, string>> = {
  generating: 'Generating',
  uploading: 'Uploading',
  probing: 'Checking the file',
  transcoding: 'Transcoding',
  thumbnailing: 'Making the poster',
};

/** Words for each failure or block reason a writer may report. */
const REASON_TEXT: Readonly<Record<string, string>> = {
  timeout: 'the job timed out',
  unavailable: 'the file is unavailable',
  unsupported: 'the format is not supported',
  'too-large': 'the file is too large',
  policy: "the page's network policy does not allow it",
  cancelled: 'the job was cancelled',
  error: 'the job failed',
};

/** Live frames load video and audio lazily; the runtime upgrades them. */
const PRELOAD = /<(video|audio)([^>]*?) preload="metadata"/gu;

/** The live-frame form of a block's markup: video and audio wait for the runtime. */
export function liveMediaMarkup(html: string): string {
  return html.replace(PRELOAD, '<$1$2 preload="none" data-ak-live-preload="metadata"');
}

/** ES5-style runtime part; needs `qa`, `doc` and `motionAllowed` from the page runtime. */
export const LIVE_MEDIA_RUNTIME = `
var LIVE_MEDIA_STAGES = ${JSON.stringify(STAGE_TEXT)};
var LIVE_MEDIA_REASONS = ${JSON.stringify(REASON_TEXT)};
var LIVE_MEDIA_HIDE = { pending: 1, processing: 1, failed: 1, blocked: 1, error: 1 };
var liveMediaStates = {};
var liveMediaSeq = 0;
// The element whose Try again the reader pressed: focus follows it until it loads.
var liveMediaFocusEl = null;
// An embedded frame waits for the shell's first report before loading video.
var liveMediaKnown = window.parent === window;
function liveMediaKind(el) { return el.tagName === 'IMG' ? 'image' : el.tagName === 'VIDEO' ? 'video' : 'audio'; }
function liveMediaSaveData() {
  try {
    if (navigator.connection && navigator.connection.saveData) return true;
    return window.matchMedia ? window.matchMedia('(prefers-reduced-data: reduce)').matches : false;
  } catch (error) { return false; }
}
// The report that applies: the nearest enclosing block the writer named.
function liveMediaInfo(el) {
  for (var node = el; node && node !== doc.body; node = node.parentElement) {
    var keys = [node.getAttribute('data-ak-id'), node.getAttribute('data-ak-live-key')];
    for (var i = 0; i < keys.length; i += 1) {
      if (keys[i] && Object.prototype.hasOwnProperty.call(liveMediaStates, keys[i])) return liveMediaStates[keys[i]];
    }
  }
  return null;
}
function liveMediaPlaying(el) { return el.tagName !== 'IMG' && !el.paused && !el.ended; }
function liveMediaLabel(el, kind) {
  if (kind === 'image') { var alt = el.getAttribute('alt'); return alt ? alt : 'Decorative image'; }
  var text = (el.textContent || '').replace(/\\s+/g, ' ').trim();
  return text || (kind === 'video' ? 'Video' : 'Audio');
}
function liveMediaNote(kind, state, info) {
  var noun = kind === 'image' ? 'image' : kind === 'video' ? 'video' : 'audio';
  var reason = info && info.reason && LIVE_MEDIA_REASONS[info.reason];
  if (state === 'pending') return 'Waiting for this ' + noun;
  if (state === 'processing') return (info && info.stage && LIVE_MEDIA_STAGES[info.stage]) || 'Processing';
  if (state === 'failed') return 'Not available' + (reason ? ': ' + reason : '');
  if (state === 'blocked') return 'Blocked: ' + (reason || "the page's policy does not allow it");
  return 'This ' + noun + ' could not be loaded';
}
// A declared size reserves the element's box in every state, so the file lands without a shift.
function liveMediaSize(el, info) {
  if (!(info && info.width > 0 && info.height > 0)) return;
  el.style.setProperty('--ak-live-ar', info.width + ' / ' + info.height);
  el.style.setProperty('--ak-live-w', info.width + 'px');
  el.setAttribute('data-ak-live-sized', '');
}
// The panel shares the element's own grid cell, so the element keeps defining the box.
function liveMediaSlot(el) {
  var parent = el.parentNode;
  if (parent && parent.classList && parent.classList.contains('ak-live-slot')) return parent;
  var slot = doc.createElement('div');
  slot.className = 'ak-live-slot';
  if (window.getComputedStyle(el).display.indexOf('inline') === 0) slot.setAttribute('data-inline', '');
  parent.insertBefore(slot, el);
  slot.appendChild(el);
  return slot;
}
function liveMediaUnslot(el) {
  var slot = el.parentNode;
  if (!slot || !slot.classList || !slot.classList.contains('ak-live-slot')) return;
  qa('.ak-live-media', slot).forEach(function (panel) { slot.removeChild(panel); });
  if (liveMediaPlaying(el)) return;
  slot.parentNode.insertBefore(el, slot);
  slot.parentNode.removeChild(slot);
}
// Each named block's words (alt text, or the video's description), for the shell's announcements.
function liveMediaLabels() {
  var out = {};
  qa('img, video, audio', doc).forEach(function (el) {
    if (el.closest && el.closest('.ak-live-media, .ak-media-fallback, .ak-live-layer')) return;
    var label = liveMediaLabel(el, liveMediaKind(el)).slice(0, 160);
    for (var node = el; node && node !== doc.body; node = node.parentElement) {
      var keys = [node.getAttribute('data-ak-id'), node.getAttribute('data-ak-live-key')];
      for (var i = 0; i < keys.length; i += 1) if (keys[i] && !out[keys[i]]) out[keys[i]] = label;
    }
  });
  return out;
}
// Keep the reader's place after Try again: on the panel while it shows, else on the element.
function liveMediaHoldFocus(el) {
  var active = doc.activeElement;
  var panel = el.nextElementSibling;
  var shown = panel && panel.classList && panel.classList.contains('ak-live-media') ? panel : null;
  if (active && active !== doc.body && active !== el && active !== shown && !(shown && shown.contains(active))) {
    liveMediaFocusEl = null;
    return;
  }
  var to = shown || el;
  if (to === el && !el.hasAttribute('tabindex')) {
    el.setAttribute('tabindex', '-1');
    el.addEventListener('blur', function () { el.removeAttribute('tabindex'); }, { once: true });
  }
  if (active !== to) to.focus({ preventScroll: true });
}
function liveMediaRetry(el) {
  el.setAttribute('data-ak-live-net', 'loading');
  if (el.tagName === 'IMG') {
    var src = el.getAttribute('src');
    el.removeAttribute('src');
    if (src !== null) el.setAttribute('src', src);
  } else if (!liveMediaPlaying(el)) el.load();
  liveMediaApply(el);
}
function liveMediaPanel(el, kind, state, info) {
  var slot = liveMediaSlot(el);
  var panel = el.nextElementSibling;
  if (!panel || !panel.classList.contains('ak-live-media')) {
    panel = doc.createElement('div');
    panel.className = 'ak-live-media';
    panel.setAttribute('role', 'group');
    panel.setAttribute('tabindex', '-1');
    slot.appendChild(panel);
  }
  if (panel.getAttribute('data-state') === state && panel.getAttribute('data-stage') === String(info && info.stage || '')) return;
  panel.setAttribute('data-state', state);
  panel.setAttribute('data-kind', kind);
  panel.setAttribute('data-stage', String(info && info.stage || ''));
  var ratio = el.style.getPropertyValue('--ak-live-ar');
  if (ratio) panel.style.setProperty('--ak-live-ar', ratio);
  panel.setAttribute('aria-busy', state === 'pending' || state === 'processing' ? 'true' : 'false');
  var parts = [];
  var poster = el.tagName === 'VIDEO' ? el.getAttribute('poster') : '';
  // Only the video's own poster: a real image the page names, never a made-up thumbnail.
  if (poster) {
    var frame = doc.createElement('div');
    frame.className = 'ak-live-media-frame';
    var image = doc.createElement('img');
    image.alt = '';
    image.className = 'ak-live-media-poster';
    image.addEventListener('error', function () {
      if (frame.parentNode) frame.parentNode.removeChild(frame);
      panel.removeAttribute('data-poster');
    });
    image.src = poster;
    frame.appendChild(image);
    parts.push(frame);
    panel.setAttribute('data-poster', '');
  } else {
    panel.removeAttribute('data-poster');
    // A quiet pictogram of the kind stands in for the missing picture.
    if (kind !== 'audio') {
      var mark = doc.createElement('span');
      mark.className = 'ak-live-media-glyph';
      mark.setAttribute('aria-hidden', 'true');
      parts.push(mark);
    }
  }
  var id = 'ak-live-media-' + (liveMediaSeq += 1);
  var text = doc.createElement('div');
  text.className = 'ak-live-media-text';
  var label = doc.createElement('p');
  label.className = 'ak-live-media-label';
  label.id = id + '-label';
  label.textContent = liveMediaLabel(el, kind);
  var note = doc.createElement('p');
  note.className = 'ak-live-media-note';
  note.id = id + '-note';
  note.textContent = liveMediaNote(kind, state, info);
  text.append(label, note);
  panel.setAttribute('aria-labelledby', label.id);
  panel.setAttribute('aria-describedby', note.id);
  if (state === 'error') {
    var retry = doc.createElement('button');
    retry.type = 'button';
    retry.id = id + '-retry';
    retry.className = 'ak-live-media-retry';
    retry.textContent = 'Try again';
    // Named with the media it retries: several panels never read as the same button.
    retry.setAttribute('aria-labelledby', retry.id + ' ' + label.id);
    retry.setAttribute('aria-describedby', note.id);
    retry.addEventListener('click', function () {
      liveMediaFocusEl = el;
      liveMediaRetry(el);
    });
    text.appendChild(retry);
  }
  parts.push(text);
  panel.replaceChildren.apply(panel, parts);
}
// Decide one element's state from the writer's report and the browser's own.
function liveMediaApply(el) {
  if (!el.isConnected) return;
  var kind = liveMediaKind(el);
  var info = liveMediaInfo(el);
  var agent = info ? info.state : '';
  var net = el.getAttribute('data-ak-live-net') || 'idle';
  var state = agent === 'pending' || agent === 'processing' || agent === 'failed' || agent === 'blocked' ? agent : net === 'error' ? 'error' : net;
  // A report never interrupts what the reader is playing.
  if (LIVE_MEDIA_HIDE[state] && liveMediaPlaying(el)) state = 'loaded';
  liveMediaSize(el, info);
  if (LIVE_MEDIA_HIDE[state]) {
    liveMediaPanel(el, kind, state, info);
  } else {
    liveMediaUnslot(el);
    if (kind !== 'image' && liveMediaKnown && el.preload === 'none' && el.getAttribute('data-ak-live-preload') && !liveMediaSaveData()) {
      el.preload = 'metadata';
      if (el.readyState === 0 && el.paused) el.load();
    }
  }
  el.setAttribute('data-ak-live-media', state);
  el.setAttribute('data-ak-live-agent', agent);
  if (liveMediaFocusEl === el) {
    liveMediaHoldFocus(el);
    if (state === 'loaded') liveMediaFocusEl = null;
  }
}
function liveMediaLoaded(el, fresh) {
  if (!el.isConnected) return;
  var show = function () {
    if (!el.isConnected) return;
    el.setAttribute('data-ak-live-net', 'loaded');
    if (fresh && motionAllowed()) {
      el.setAttribute('data-ak-live-reveal', '');
      var done = function () { el.removeAttribute('data-ak-live-reveal'); };
      el.addEventListener('animationend', done, { once: true });
      setTimeout(done, 1200);
    }
    liveMediaApply(el);
  };
  if (el.tagName === 'IMG' && typeof el.decode === 'function') el.decode().then(show, show);
  else show();
}
function liveMediaWire(el) {
  if (el.hasAttribute('data-ak-live-net') || (el.closest && el.closest('.ak-live-media, .ak-live-layer'))) return;
  // A media element moved in from an earlier revision (kept because it plays) is already watched.
  if (el.closest && el.closest('.ak-media-fallback')) {
    // A broken poster in a static fallback is dropped, never shown as a broken image.
    if (el.tagName === 'IMG') el.addEventListener('error', function () { el.hidden = true; });
    return;
  }
  var fail = function () { el.setAttribute('data-ak-live-net', 'error'); liveMediaApply(el); };
  if (el.tagName === 'IMG') {
    el.addEventListener('load', function () { liveMediaLoaded(el, true); });
    el.addEventListener('error', fail);
    if (el.complete && el.naturalWidth > 0) el.setAttribute('data-ak-live-net', 'loaded');
    else if (el.complete && el.getAttribute('src')) el.setAttribute('data-ak-live-net', 'error');
    else el.setAttribute('data-ak-live-net', 'loading');
  } else {
    el.addEventListener('loadedmetadata', function () { liveMediaLoaded(el, false); });
    // A <source> reports its failure on itself; the capture phase sees it here.
    el.addEventListener('error', fail, true);
    el.setAttribute('data-ak-live-net', el.readyState > 0 ? 'loaded' : el.error ? 'error' : 'idle');
  }
  liveMediaApply(el);
}
function liveMediaScan() {
  qa('img, video, audio', doc).forEach(liveMediaWire);
  qa('[data-ak-live-net]', doc).forEach(liveMediaApply);
}
// New reports: a block that is ready now asks again for a file that had not arrived.
function liveMediaUpdate(states) {
  liveMediaKnown = true;
  liveMediaStates = states && typeof states === 'object' ? states : {};
  qa('[data-ak-live-net]', doc).forEach(function (el) {
    var info = liveMediaInfo(el);
    var was = el.getAttribute('data-ak-live-agent');
    if (info && info.state === 'ready' && was && was !== 'ready' && el.getAttribute('data-ak-live-net') !== 'loaded') {
      liveMediaRetry(el);
      return;
    }
    liveMediaApply(el);
  });
}
function wireLiveMedia() {
  liveMediaScan();
  if (window.parent === window) return;
  var parent = window.parent;
  window.addEventListener('message', function (event) {
    if (event.source !== parent || !event.data || event.data.ak !== 'live-shell' || event.data.type !== 'media') return;
    liveMediaUpdate(event.data.states);
  }, false);
}`;

/** The live media stylesheet: panels, the loading box and the guarded reveal. */
/** Pictograms as mask images (`img-src data:` already allows them); the colour comes from tokens. */
const IMAGE_GLYPH =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none" stroke="#000" stroke-width="2.5" stroke-linejoin="round"><rect x="5" y="9" width="38" height="30" rx="5"/><circle cx="17" cy="19" r="3.5"/><path d="M5 34l11-10 9 8 6-5 12 10"/></svg>';
const VIDEO_GLYPH =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none" stroke="#000" stroke-width="2.5" stroke-linejoin="round"><circle cx="24" cy="24" r="19"/><path d="M20 16.5l12 7.5-12 7.5z" fill="#000"/></svg>';
const glyph = (svg: string): string => `data:image/svg+xml,${encodeURIComponent(svg)}`;

const HIDDEN_STATES = ['pending', 'processing', 'failed', 'blocked', 'error'];
const hidden = (tag: string) =>
  HIDDEN_STATES.map((state) => `${tag}[data-ak-live-media="${state}"]`).join(',');

export const LIVE_MEDIA_CSS = [
  '.ak-live-slot{display:grid;max-width:100%;min-width:0}.ak-live-slot[data-inline]{display:inline-grid;vertical-align:middle}',
  '.ak-live-slot>*{grid-area:1/1;min-width:0}',
  // A waiting element keeps its box, hidden under the panel; audio gives way to it.
  `${hidden('img')},${hidden('video')}{visibility:hidden}`,
  `${hidden('audio')}{display:none!important}`,
  // A placeholder ratio stands in only when nothing declared one: `width` and
  // `height` attributes already give the box its ratio, and `:where()` keeps
  // the specificity, so a size the runtime reports still wins below.
  `${hidden('video')}{width:100%;height:auto}`,
  `${hidden('video:where(:not([width][height]))')}{aspect-ratio:var(--ak-live-ar,16 / 9)}`,
  `${hidden('.ak-media img:not([data-ak-live-sized]):where(:not([width][height]))')},.ak-media img[data-ak-live-media="loading"]:not([data-ak-live-sized]):where(:not([width][height])){width:100%;aspect-ratio:3 / 2}`,
  'img[data-ak-live-sized],video[data-ak-live-sized]{width:min(100%,var(--ak-live-w));aspect-ratio:var(--ak-live-ar);height:auto}',
  'img[data-ak-live-media="loading"]{background-color:color-mix(in srgb,var(--ak-color-text) 6%,var(--ak-color-surface))}',
  '.ak-live-media{position:relative;box-sizing:border-box;align-self:stretch;justify-self:stretch;min-height:0;display:flex;flex-direction:column;justify-content:flex-end;align-items:flex-start;gap:.4em;padding:calc(var(--ak-space-unit) * 2.5);overflow:hidden;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);color:var(--ak-color-text);background-color:color-mix(in srgb,var(--ak-color-text) 4%,var(--ak-color-surface));background-image:repeating-linear-gradient(135deg,transparent 0 14px,color-mix(in srgb,var(--ak-color-text) 4%,transparent) 14px 15px)}',
  '.ak-live-media[data-kind="audio"]{min-height:5.5rem}',
  // A quiet pictogram of the kind, centred in a roomy box; in a narrow one it
  // sits at the top in the flow, so the words below can never cover it.
  `.ak-live-media-glyph{position:absolute;left:50%;top:calc(50% - 1.6rem);width:clamp(1.75rem,9cqi,3.25rem);aspect-ratio:1;translate:-50% -50%;background-color:color-mix(in srgb,var(--ak-color-text) 24%,transparent);-webkit-mask:var(--ak-live-glyph) center/contain no-repeat;mask:var(--ak-live-glyph) center/contain no-repeat}`,
  '@container (max-width: 35.99rem){.ak-live-media-glyph{position:static;translate:none;flex:none;width:1.75rem;margin-bottom:auto}}',
  `.ak-live-media{container-type:inline-size;--ak-live-glyph:url("${glyph(IMAGE_GLYPH)}")}`,
  `.ak-live-media[data-kind="video"]{--ak-live-glyph:url("${glyph(VIDEO_GLYPH)}")}`,
  '.ak-live-media[data-state="processing"] .ak-live-media-glyph{background-color:color-mix(in srgb,var(--ak-color-accent) 55%,transparent)}',
  '.ak-live-media[data-state="failed"],.ak-live-media[data-state="blocked"],.ak-live-media[data-state="error"]{background-image:none}',
  '.ak-live-media-text{position:relative;z-index:1;display:flex;flex-direction:column;align-items:flex-start;gap:.45em;min-width:0}',
  '.ak-live-media-text>*{margin:0}',
  // Over a poster the words sit on a dark plate in both schemes: a poster is a
  // photograph, not a theme surface, so a theme-coloured scrim would wash it
  // grey in light mode. The plate is near-opaque, so the text keeps its
  // contrast whatever the poster shows behind it.
  '.ak-live-media[data-poster]{--ak-live-plate:rgb(10 12 17 / .86);--ak-live-on-plate:#f4f6fa;--ak-live-on-plate-muted:#c8d0dc;padding:0;gap:0;justify-content:flex-end;color:var(--ak-live-on-plate);background:#0a0c11;border-color:color-mix(in srgb,var(--ak-color-border) 60%,#0a0c11)}',
  '.ak-live-media-frame{position:absolute;inset:0;overflow:hidden}',
  '.ak-live-media-poster{display:block;width:100%;height:100%;object-fit:cover;border:0;border-radius:0;box-shadow:none;margin:0}',
  '.ak-live-media-frame::after{content:"";position:absolute;inset:0;background:linear-gradient(to top,rgb(6 8 12 / .72),rgb(6 8 12 / .28) 34%,transparent 58%)}',
  '.ak-live-media[data-poster] .ak-live-media-text{margin:calc(var(--ak-space-unit) * 2.5);max-width:min(46ch,calc(100% - var(--ak-space-unit) * 5));box-sizing:border-box;padding:.85em 1.05em .95em;border-radius:var(--ak-radius-medium);background:var(--ak-live-plate);border:1px solid rgb(255 255 255 / .12);box-shadow:0 10px 30px -12px rgb(0 0 0 / .6);-webkit-backdrop-filter:blur(14px) saturate(1.2);backdrop-filter:blur(14px) saturate(1.2)}',
  '.ak-live-media[data-poster] .ak-live-media-note{color:var(--ak-live-on-plate-muted);background:rgb(255 255 255 / .08);border-color:rgb(255 255 255 / .16)}',
  '.ak-live-media[data-poster] .ak-live-media-note::before{background:var(--ak-live-on-plate-muted)}',
  '.ak-live-media[data-poster] .ak-live-media-retry{color:var(--ak-live-on-plate);background:rgb(255 255 255 / .1);border-color:rgb(255 255 255 / .24)}',
  // A narrow or short box has no room beside the poster's centre (its play
  // mark, its subject): the poster keeps its own ratio and the words move to a
  // strip below it, so they never cover it.
  '@container (max-width: 47.99rem){.ak-live-media-frame{position:relative;inset:auto;aspect-ratio:var(--ak-live-ar,16 / 9);flex:none;width:100%}.ak-live-media-frame::after{display:none}.ak-live-media[data-poster] .ak-live-media-text{margin:0;max-width:none;width:100%;border:0;border-top:1px solid rgb(255 255 255 / .1);border-radius:0;box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none;background:var(--ak-live-plate);padding:.8em 1em .9em}}',
  '.ak-live-media-label{max-width:46ch;font-family:var(--ak-font-heading);font-weight:600;font-size:calc(var(--ak-font-size-base) * 1.02);line-height:1.3}',
  '.ak-live-media-note{display:inline-flex;align-items:center;gap:.5em;padding:.3em .75em;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:999px;background:color-mix(in srgb,var(--ak-color-surface) 86%,transparent);font-family:var(--ak-font-mono);font-size:.72rem;letter-spacing:.04em;color:var(--ak-color-text-muted)}',
  '.ak-live-media-note::before{content:"";flex:none;width:.5em;height:.5em;border-radius:50%;background:var(--ak-color-text-muted)}',
  '.ak-live-media[data-state="processing"] .ak-live-media-note::before{background:var(--ak-color-accent)}',
  '.ak-live-media[data-state="failed"] .ak-live-media-note::before,.ak-live-media[data-state="error"] .ak-live-media-note::before{background:var(--ak-color-danger)}',
  '.ak-live-media[data-state="blocked"] .ak-live-media-note::before{background:var(--ak-color-warning)}',
  '.ak-live-media-retry{font:inherit;font-size:.84rem;font-weight:550;color:var(--ak-color-text);background:var(--ak-color-surface);border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-small);padding:.3em .85em;cursor:pointer}',
  '.ak-live-media-retry:hover{border-color:var(--ak-color-accent)}.ak-live-media-retry:focus-visible{outline:2px solid var(--ak-color-accent);outline-offset:2px}',
  `@media ${MOTION_ALLOWED}{[data-ak-live-reveal]{animation:ak-m-fade var(--ak-motion-relaxed,.4s) var(--ak-ease-enter,ease-out) both}}`,
  '@media print{.ak-live-media-retry{display:none}}',
].join('\n');
