/**
 * The live preview choreographer, emitted only into a live preview frame
 * (`RenderOptions.livePreview`); see `live-motion.ts`.
 *
 * One orchestrator per frame:
 *
 * - Every top-level block carries `data-ak-live-block` (`enter`, `change` or
 *   `hold`). Before anything else runs, the page's own arrival entrances and
 *   load-time entrances inside those blocks are settled, so a revision reload
 *   never replays the whole page; the live presets alone present what changed.
 * - Only `enter` and `change` blocks in the first viewport play, in document
 *   order, at most `concurrent` at once and `playsPerFrame` in all. Nothing
 *   scrolls, takes focus or waits off-screen.
 * - A play sets transient attributes the guarded CSS animates, draws the
 *   skeleton and trace in one `aria-hidden` overlay layer positioned over the
 *   block (so nothing in the page reflows), and clears everything at the
 *   computed end of its animations, with a timer as backstop.
 * - Hiding the page, printing, the reader turning on reduced motion, or the
 *   page leaving settles every play at once: the final state is the page.
 *
 * With motion off (`motionAllowed()` false) or without JavaScript nothing
 * plays and nothing is hidden: the frame is the compiled page.
 */

import { FRAMED_KINDS, LIVE_MOTION_LIMITS } from './live-motion.js';

/**
 * Each revision is a new document that decodes its embedded faces again. Until
 * they are in, text is laid out in a system fallback; a wider one wraps a title
 * and everything under it jumps when the face arrives. The frame stays unpainted
 * for those few milliseconds (a hidden box cannot shift), at most a second.
 */
export const LIVE_FONT_HOLD_RUNTIME = `
function wireLiveFonts() {
  if (!doc.fonts || !doc.fonts.size) return;
  var show = function () { root.style.visibility = ''; };
  root.style.visibility = 'hidden';
  Promise.all(Array.from(doc.fonts, function (face) { return face.load(); })).then(show, show);
  window.setTimeout(show, 1000);
}
`;

export const LIVE_MOTION_RUNTIME = `
var LIVE_LIMITS = ${JSON.stringify({
  concurrent: LIVE_MOTION_LIMITS.concurrent,
  plays: LIVE_MOTION_LIMITS.playsPerFrame,
  items: LIVE_MOTION_LIMITS.staggerItems,
  figures: LIVE_MOTION_LIMITS.figures,
  marks: LIVE_MOTION_LIMITS.marks,
})};
var LIVE_FRAMED = ${JSON.stringify(FRAMED_KINDS)};
var LIVE_ATTRS = ['data-ak-live-line', 'data-ak-live-fade', 'data-ak-live-item', 'data-ak-live-fig'];
function liveSettleLoad(block) {
  qa('[data-ak-animate]', block).forEach(function (el) { el.removeAttribute('data-ak-animate'); });
  if (block.hasAttribute('data-ak-animate')) block.removeAttribute('data-ak-animate');
  if (typeof block.getAnimations !== 'function') return;
  block.getAnimations({ subtree: true }).forEach(function (animation) {
    try {
      // Ambient loops and scroll-position indicators keep running.
      if (animation.timeline && doc.timeline && animation.timeline !== doc.timeline) return;
      var timing = animation.effect && animation.effect.getComputedTiming ? animation.effect.getComputedTiming() : null;
      if (!timing || timing.iterations === Infinity) return;
      animation.finish();
    } catch (error) { /* an animation that cannot finish is left as it is */ }
  });
}
function liveMark(list, attribute, cap) {
  list.slice(0, cap).forEach(function (el, index) {
    el.setAttribute(attribute, '');
    el.style.setProperty('--ak-live-i', String(Math.min(index, LIVE_LIMITS.items - 1)));
  });
}
function liveItems(block, kind) {
  var rows = qa('tbody > tr', block);
  if (rows.length) return rows;
  if (kind !== 'list' && kind !== 'table' && kind !== 'card') return [];
  var list = q('.ak-list, .ak-steps, .ak-timeline, .ak-grid, .ak-stats, ol, ul', block);
  return list ? Array.prototype.slice.call(list.children) : [];
}
// The frame's one orchestrator; an in-place update (live-reconcile) hands it
// the blocks it inserted, so later revisions play exactly like the first.
var liveMotion = { play: function () {}, drop: function () {}, settle: function () {} };
function wireLiveMotion() {
  var blocks = qa('[data-ak-live-block]');
  blocks.forEach(liveSettleLoad);
  if (!doc.body) return;
  var queue = [];
  var watcher = null;
  var layer = doc.createElement('div');
  layer.className = 'ak-live-layer';
  layer.setAttribute('aria-hidden', 'true');
  var running = [];
  var frame = 0;
  var place = function (play) {
    var base = layer.getBoundingClientRect();
    var box = play.block.getBoundingClientRect();
    play.parts.forEach(function (part) {
      part.style.left = (box.left - base.left) + 'px';
      part.style.top = (box.top - base.top) + 'px';
      part.style.width = box.width + 'px';
      part.style.height = box.height + 'px';
    });
    if (play.rect) {
      play.rect.setAttribute('width', String(Math.max(0, box.width - 1.5)));
      play.rect.setAttribute('height', String(Math.max(0, box.height - 1.5)));
    }
  };
  // Keep the overlay on its block while fonts and images settle the layout.
  var follow = function () {
    frame = 0;
    running.forEach(place);
    if (running.length && typeof window.requestAnimationFrame === 'function') frame = window.requestAnimationFrame(follow);
  };
  var finish = function (play) {
    if (play.done) return;
    play.done = true;
    window.clearTimeout(play.timer);
    var block = play.block;
    block.removeAttribute('data-ak-live-play');
    LIVE_ATTRS.forEach(function (attribute) {
      qa('[' + attribute + ']', block).forEach(function (el) { el.removeAttribute(attribute); el.style.removeProperty('--ak-live-i'); });
    });
    qa('[data-ak-live-len]', block).forEach(function (path) { path.removeAttribute('pathLength'); path.removeAttribute('data-ak-live-len'); });
    play.parts.forEach(function (part) { if (part.parentNode) part.parentNode.removeChild(part); });
    running = running.filter(function (other) { return other !== play; });
    next();
  };
  var start = function (block) {
    var mode = block.getAttribute('data-ak-live-block');
    var kind = block.getAttribute('data-ak-live-kind') || 'block';
    var play = { block: block, parts: [], rect: null, done: false, timer: 0 };
    var radius = window.getComputedStyle(block).borderTopLeftRadius || '0px';
    if (mode === 'enter') {
      var skeleton = doc.createElement('div');
      skeleton.className = 'ak-live-sk';
      skeleton.setAttribute('data-kind', kind);
      if (parseFloat(radius) > 0) skeleton.style.borderRadius = radius;
      play.parts.push(skeleton);
      layer.appendChild(skeleton);
    }
    if (LIVE_FRAMED.indexOf(kind) >= 0 && doc.createElementNS) {
      var ns = 'http://www.w3.org/2000/svg';
      var trace = doc.createElementNS(ns, 'svg');
      trace.setAttribute('class', 'ak-live-trace');
      var rect = doc.createElementNS(ns, 'rect');
      rect.setAttribute('x', '.75');
      rect.setAttribute('y', '.75');
      rect.setAttribute('rx', String(parseFloat(radius) || 0));
      rect.setAttribute('pathLength', '1');
      trace.appendChild(rect);
      trace.setAttribute('data-mode', mode);
      play.rect = rect;
      play.parts.push(trace);
      layer.appendChild(trace);
    }
    var lines = qa('.ak-chart-line, .ak-kpi-line, [data-ak-edge] path', block).filter(function (path) {
      var dash = window.getComputedStyle(path).strokeDasharray;
      return !dash || dash === 'none';
    }).slice(0, LIVE_LIMITS.marks);
    lines.forEach(function (path) {
      if (!path.hasAttribute('pathLength')) { path.setAttribute('pathLength', '1'); path.setAttribute('data-ak-live-len', ''); }
    });
    liveMark(lines, 'data-ak-live-line', LIVE_LIMITS.marks);
    liveMark(qa('.ak-chart-area, .ak-chart-bar, .ak-chart-point, .ak-chart-slice, .ak-kpi-area', block), 'data-ak-live-fade', LIVE_LIMITS.marks);
    var figures = qa('.ak-stat dd, .ak-kpi-value, [data-ak-count]:not(ul):not(ol)', block);
    liveMark(figures, 'data-ak-live-fig', LIVE_LIMITS.figures);
    // Figures already move; their cards do not stagger as well.
    if (mode === 'enter' && !figures.length) liveMark(liveItems(block, kind), 'data-ak-live-item', LIVE_LIMITS.items);
    running.push(play);
    place(play);
    block.setAttribute('data-ak-live-play', mode);
    // The play ends with its last animation: the block's own and the overlay's.
    var longest = 0;
    [block].concat(play.parts).forEach(function (el) {
      if (typeof el.getAnimations !== 'function') { longest = Math.max(longest, 2400); return; }
      el.getAnimations({ subtree: true }).forEach(function (animation) {
        var timing = animation.effect && animation.effect.getComputedTiming ? animation.effect.getComputedTiming() : null;
        if (timing && isFinite(timing.endTime)) longest = Math.max(longest, timing.endTime);
      });
    });
    if (longest === 0) { finish(play); return; }
    play.timer = window.setTimeout(function () { finish(play); }, longest + 60);
    if (!frame && typeof window.requestAnimationFrame === 'function') frame = window.requestAnimationFrame(follow);
  };
  var next = function () {
    while (running.length < LIVE_LIMITS.concurrent && queue.length) start(queue.shift());
    if (!running.length && !queue.length && layer.parentNode) layer.parentNode.removeChild(layer);
    else if ((running.length || queue.length) && !layer.parentNode) doc.body.appendChild(layer);
  };
  var settleAll = function () {
    queue = [];
    if (watcher) watcher.disconnect();
    running.slice().forEach(finish);
  };
  var play = function (list) {
    if (!motionAllowed() || doc.hidden) return;
    var view = window.innerHeight || root.clientHeight;
    var fresh = list.filter(function (block) {
      var mode = block.getAttribute('data-ak-live-block');
      return mode === 'enter' || mode === 'change';
    }).slice(0, LIVE_LIMITS.plays);
    var visible = function (block) {
      var box = block.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < view;
    };
    // Above the fold plays first; a fresh block further down plays once the
    // reader scrolls to it. Nothing scrolls or takes focus for it.
    var now = fresh.filter(visible);
    var later = fresh.filter(function (block) { return now.indexOf(block) < 0; });
    queue = queue.concat(now);
    if (later.length && typeof window.IntersectionObserver === 'function') {
      if (!watcher) {
        watcher = new window.IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            watcher.unobserve(entry.target);
            // Seen while scrolling in, so it is already on screen: accents only.
            entry.target.setAttribute('data-ak-live-block', 'change');
            queue.push(entry.target);
          });
          next();
        }, { threshold: 0.2 });
      }
      later.forEach(function (block) { watcher.observe(block); });
    }
    next();
  };
  // A block leaving the page takes its play and its watch with it.
  var drop = function (block) {
    queue = queue.filter(function (other) { return other !== block; });
    if (watcher) watcher.unobserve(block);
    running.slice().forEach(function (other) { if (other.block === block) finish(other); });
  };
  liveMotion = { play: play, drop: drop, settle: settleAll };
  doc.addEventListener('visibilitychange', function () { if (doc.hidden) settleAll(); });
  window.addEventListener('beforeprint', settleAll);
  window.addEventListener('pagehide', settleAll);
  if (window.matchMedia) {
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    var onReduce = function () { if (reduce.matches) settleAll(); };
    if (reduce.addEventListener) reduce.addEventListener('change', onReduce);
    else if (reduce.addListener) reduce.addListener(onReduce);
  }
  play(blocks);
}`;
