/**
 * What the presenter and its audience window share. The window shows the
 * published deck with this listener added to its script. It is driven by
 * messages, not by reaching into it: a file opened from disk has no web origin,
 * so the two cannot touch each other's document, and messages keep working when
 * either side is reloaded. A message carries a position, a black screen, the
 * theme, ink or the presenter's address, never anything the private file holds. A link that leaves the deck
 * opens apart from it, with no way back to this window or the presenter.
 */

/** Draws ink, in stage units, into an `<svg>` of the 1280 by 720 stage. */
export const INK_PAINTER = `function (doc, layer, strokes, laser) {
  while (layer.firstChild) layer.removeChild(layer.firstChild);
  function add(name, attributes) {
    var node = doc.createElementNS('http://www.w3.org/2000/svg', name);
    Object.keys(attributes).forEach(function (key) { node.setAttribute(key, attributes[key]); });
    layer.appendChild(node);
  }
  strokes.forEach(function (points) {
    add('polyline', { points: (points.length === 1 ? [points[0], points[0]] : points).join(' '), fill: 'none', stroke: '#ff3b5c', 'stroke-width': '7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  });
  if (laser) {
    add('circle', { cx: laser[0], cy: laser[1], r: '22', fill: '#ff2d2d', 'fill-opacity': '.28' });
    add('circle', { cx: laser[0], cy: laser[1], r: '9', fill: '#ff2d2d', stroke: '#fff', 'stroke-width': '2.5' });
  }
}`;

/** Stands for the presenter's address until the presenter writes it in. */
export const BASE_SLOT = "/*ak-base*/''";

export const AUDIENCE_BRIDGE = `
;(function () {
  'use strict';
  var host = window.opener;
  var api = window.akDeck;
  if (!host || !api) return;
  var paint = ${INK_PAINTER};
  var veil = document.querySelector('.ak-veil');
  /* Tells a reloaded window from the one that was there before. */
  var boot = String(Date.now()) + Math.random();
  var applying = false, black = !veil.hidden, strokes = [], laser = null, layer = null;
  /* Whether the black screen is the presenter's, and so leaves with it. */
  var lent = false;
  /* The presenter's address: a relative link means a file beside it. It is
     written in before the window opens, so a click never comes too early for
     it, and a greeting brings it up to date. */
  var base = ${BASE_SLOT};
  function send(message) {
    message.ak = 'audience';
    host.postMessage(message, '*');
  }
  function here() {
    var state = api.state();
    send({ type: 'here', boot: boot, slideId: state.slideId, step: state.step, black: !veil.hidden, theme: document.documentElement.getAttribute('data-theme') });
  }
  document.addEventListener('click', function (event) {
    var link = !event.defaultPrevented && event.target.closest('a');
    var href = link && (link.getAttribute('href') || link.getAttribute('xlink:href'));
    if (!href || href.charAt(0) === '#') return;
    event.preventDefault();
    var url = href;
    try { url = new URL(href, base).href; } catch (error) {}
    /* This window's own address is not a file, so the browser keeps it from
       opening one. */
    if (/^file:/i.test(url)) send({ type: 'unopened', href: href });
    else window.open(url, '_blank', 'noopener,noreferrer');
  });
  function drawInk() {
    var stage = document.querySelector('.ak-slide.is-current .ak-stage');
    if (!layer) {
      if (!strokes.length && !laser) return;
      layer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      layer.id = 'ak-presenter-ink';
      layer.setAttribute('viewBox', '0 0 1280 720');
      layer.setAttribute('aria-hidden', 'true');
      layer.style.cssText = 'position:absolute;left:0;top:0;width:1280px;height:720px;z-index:30;pointer-events:none';
    }
    if (stage && layer.parentNode !== stage) stage.appendChild(layer);
    paint(document, layer, strokes, laser);
  }
  api.on('change', function (state) {
    /* Ink belongs to the slide it was drawn on. */
    if (layer && layer.parentNode !== document.querySelector('.ak-slide.is-current .ak-stage')) {
      strokes = [];
      laser = null;
      drawInk();
    }
    if (!applying) send({ type: 'moved', slideId: state.slideId, step: state.step });
  });
  /* The black screen can also be set here, by key or by a click on it. */
  new MutationObserver(function () {
    if (!veil.hidden === black) return;
    black = !veil.hidden;
    lent = false;
    send({ type: 'black', on: black });
  }).observe(veil, { attributes: true, attributeFilter: ['hidden'] });
  function setBlack(on) {
    black = on;
    if (!veil.hidden !== black) document.querySelector('[data-ak-do="blackout"]').click();
  }
  function clearInk() {
    strokes = [];
    laser = null;
    drawInk();
  }
  window.addEventListener('message', function (event) {
    var message = event.data;
    if (!message || message.ak !== 'presenter') return;
    /* What a presenter sends as it is reloaded arrives from no window. All that
       can ask for is less on the screen. */
    if (event.source === null && message.type === 'clear') clearInk();
    if (event.source !== host) return;
    if (message.type === 'go') {
      applying = true;
      var state = api.state();
      if (state.slideId !== message.slideId || state.step !== message.step) api.goTo(message.slideId, message.step);
      applying = false;
      drawInk();
    } else if (message.type === 'black') {
      if (!veil.hidden !== message.on) lent = message.on;
      setBlack(message.on);
    } else if (message.type === 'ink') {
      strokes = message.strokes;
      laser = message.laser;
      drawInk();
    } else if (message.type === 'clear') clearInk();
    else if (message.type === 'hello') {
      base = message.base;
      here();
    }
  });
  /* A closed presenter may send nothing, so it is looked for. A crashed one keeps
     its tab open and is not seen as closed until that tab is. */
  var watching = setInterval(function () {
    if (!host.closed) return;
    clearInterval(watching);
    clearInk();
    if (lent) setBlack(false);
  }, 500);
  /* Lets the presenter tell a window that has left from one that is only busy. */
  window.addEventListener('pagehide', function () { send({ type: 'bye', boot: boot }); });
  /* A position saved by an earlier showing is the presenter's to keep. */
  var toast = document.querySelector('.ak-toast');
  if (toast) toast.hidden = true;
  here();
}());`;
