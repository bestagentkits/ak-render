/**
 * Playback of animation tracks and slide transitions, included in the player of
 * a deck that has any; other decks carry none of it. It drives the Web
 * Animations API from compile-time numbers and follows the player through
 * `akDeck.on('change')`. What each step shows is a function of the slide and
 * step alone, so going back or jumping gives the same picture.
 *
 * Nothing moves under reduced motion, a still motion policy or on a phone:
 * reveals and exits then apply at once. Print, overview and capture show every
 * object at its frame.
 */

export const MOTION_PLAYER = `(function (data) {
  'use strict';
  var root = document.documentElement;
  var deck = window.akDeck;
  if (!deck) return;
  var live = [], leaving = null, was = null;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var narrow = window.matchMedia('(max-width: 600px)');

  function still() {
    return reduce.matches || narrow.matches || root.hasAttribute('data-motion');
  }
  function covered() {
    return root.classList.contains('ak-overview') || root.classList.contains('ak-frozen');
  }
  function node(id) { return document.getElementById('ak-o-' + id); }
  function slideNode(id) { return document.getElementById('s-' + id); }
  function clear() {
    live.splice(0).forEach(function (animation) { animation.cancel(); });
    if (leaving) leaving.classList.remove('is-leaving');
    leaving = null;
    root.classList.remove('ak-moving');
    Array.prototype.forEach.call(document.querySelectorAll('.is-exited,.is-moved'), function (el) {
      el.classList.remove('is-exited', 'is-moved');
    });
  }
  function run(el, frames, options) {
    var animation = el.animate(frames, options);
    live.push(animation);
    return animation;
  }
  /* The objects a slide has taken away by a step: the last entrance or exit wins. */
  function exited(slide, step) {
    var out = {};
    ((data[slide] || {}).cues || []).forEach(function (cue) {
      if (cue.build <= step && cue.kind !== 'emphasis') out[cue.object] = cue.kind === 'exit';
    });
    return Object.keys(out).filter(function (id) { return out[id]; });
  }
  function hide(slide, step) {
    exited(slide, step).forEach(function (id) { var el = node(id); if (el) el.classList.add('is-exited'); });
  }
  /* Every cue up to the step, in order: earlier builds at their end, this one
     playing from the start, or from its end backwards when stepping back. */
  function cues(slide, step, mode, wait) {
    var list = (data[slide] || {}).cues || [];
    var seen = {};
    var back = [];
    list.forEach(function (cue) {
      var reversing = mode === 'back' && cue.build === step + 1;
      if (cue.build > step && !reversing) return;
      var el = node(cue.object);
      if (!el) return;
      var first = !seen[cue.object] && cue.kind === 'entrance';
      seen[cue.object] = true;
      var delay = cue.start + (cue.build === 0 ? wait : 0);
      var animation = run(el, cue.frames, {
        delay: cue.build === step && mode === 'play' ? delay : 0,
        duration: cue.duration,
        easing: cue.easing,
        fill: first ? 'both' : 'forwards'
      });
      if (reversing) {
        animation.currentTime = cue.duration;
        back.push(animation);
      } else if (cue.build !== step || mode !== 'play') animation.finish();
      else if (cue.kind === 'exit') {
        animation.onfinish = function () { el.classList.add('is-exited'); };
      }
    });
    back.forEach(function (animation) {
      animation.onfinish = function () { animation.cancel(); };
      animation.reverse();
    });
  }
  /* How an object is drawn now: what a transition starts from or arrives at. */
  function look(el) {
    var style = window.getComputedStyle(el);
    return {
      opacity: style.opacity,
      translate: style.translate,
      scale: style.scale,
      rotate: style.rotate,
      clipPath: style.clipPath
    };
  }
  /* The slide being left, read while its animations still hold it, a move or a
     transition cut short included. What it did not show stays out. */
  function leftAs(slide, step) {
    var out = {};
    Array.prototype.forEach.call(slide.querySelectorAll('.ak-obj'), function (el) {
      var held = look(el);
      held.hidden = el.classList.contains('is-exited') || el.classList.contains('is-moved')
        || Number(el.getAttribute('data-step')) > step || held.opacity === '0';
      out[el.id] = held;
    });
    return out;
  }
  function pairOf(value, otherwise) {
    var parts = value === 'none' ? [] : value.split(' ').map(parseFloat);
    var x = parts.length ? parts[0] : otherwise;
    return [x, parts.length > 1 ? parts[1] : (otherwise ? x : otherwise)];
  }
  /* \`move\` is the transition between the two slides, \`reversed\` when going back,
     \`held\` the slide left behind as it was last drawn. */
  function transition(move, old, next, reversed, held) {
    var timing = { duration: move.duration, easing: move.easing, fill: 'backwards' };
    var frame = next.querySelector('.ak-frame');
    if (move.kind === 'fade') { run(frame, [{ opacity: 0 }, { opacity: 1 }], timing); return; }
    if (move.kind !== 'morph') return;
    var matched = {}, gone = {};
    function shown(id) { var was = held['ak-o-' + id]; return was && !was.hidden ? was : null; }
    /* The object grows out of where its source was left, and ends where this
       slide has it. \`to\` holds the step between the two frames. */
    function grow(id, sourceId, to) {
      var el = node(id);
      var source = shown(sourceId);
      if (!el || !source) return;
      var end = look(el);
      /* What is not on this slide yet has nothing to arrive as. */
      if (end.opacity === '0' || window.getComputedStyle(el).visibility === 'hidden') return;
      matched[el.id] = true;
      gone['ak-o-' + sourceId] = true;
      var scale = pairOf(to.scale, 1), shift = pairOf(to.translate, 0);
      if (reversed) { scale = [1 / scale[0], 1 / scale[1]]; shift = [-shift[0], -shift[1]]; }
      var moved = pairOf(source.translate, 0), sized = pairOf(source.scale, 1);
      run(el, [
        {
          translate: shift[0] + moved[0] + 'px ' + (shift[1] + moved[1]) + 'px',
          scale: scale[0] * sized[0] + ' ' + scale[1] * sized[1],
          rotate: source.rotate === 'none' ? '0deg' : source.rotate,
          opacity: source.opacity
        },
        { translate: end.translate, scale: end.scale, rotate: end.rotate, opacity: end.opacity }
      ], timing);
    }
    move.pairs.forEach(function (pair) {
      if (!reversed) {
        pair.to.forEach(function (to) { grow(to.id, pair.from, to); });
        return;
      }
      /* Going back, a split merges: the source grows out of its first part. */
      var part = pair.to.filter(function (to) { return shown(to.id); })[0];
      if (part) grow(pair.from, part.id, part);
    });
    Array.prototype.forEach.call(next.querySelectorAll('.ak-obj'), function (el) {
      if (!matched[el.id]) run(el, [{ opacity: 0 }, { opacity: look(el).opacity }], timing);
    });
    /* What has no partner fades out above the new slide. */
    leaving = old;
    old.classList.add('is-leaving');
    Array.prototype.forEach.call(old.querySelectorAll('.ak-obj'), function (el) {
      var was = held[el.id];
      if (gone[el.id] || was.hidden) { el.classList.add('is-moved'); return; }
      var out = {
        opacity: 0,
        translate: was.translate,
        scale: was.scale,
        rotate: was.rotate,
        clipPath: was.clipPath
      };
      delete was.hidden;
      run(el, [was, out], { duration: move.duration, easing: move.easing, fill: 'forwards' });
    });
    var last = run(old, [{ opacity: 1 }, { opacity: 1 }], { duration: move.duration });
    last.onfinish = function () {
      old.classList.remove('is-leaving');
      if (leaving === old) leaving = null;
    };
  }
  /* Hiding the old slide cancels any CSS reveal still in progress. Read
     its frame before the player changes the current slide. */
  var outgoing = null;
  function beforeLeave(state) {
    if (covered() || still() || !was || Math.abs(state.index - was.index) !== 1) return;
    var move = (data[state.index > was.index ? state.slideId : was.slideId] || {}).transition;
    var old = slideNode(was.slideId);
    if (move && old) outgoing = { move: move, old: old, held: leftAs(old, was.step) };
  }
  function show(state) {
    var from = was;
    var out = outgoing;
    outgoing = null;
    was = { slideId: state.slideId, index: state.index, step: state.step };
    var id = state.slideId;
    var same = from && from.slideId === id;
    var forward = !from || state.index > from.index;
    clear();
    if (covered()) return;
    hide(id, state.step);
    if (still()) return;
    var wait = out ? out.move.duration : 0;
    var mode = 'play';
    if (same && state.step < from.step) mode = 'back';
    else if (!same && !forward) mode = 'end';
    else if (same && state.step === from.step) mode = 'end';
    if (mode === 'play') {
      /* An exit in the step being played is hidden when it has played. */
      exited(id, state.step).forEach(function (objectId) {
        if (exited(id, state.step - 1).indexOf(objectId) < 0) {
          var el = node(objectId);
          if (el) el.classList.remove('is-exited');
        }
      });
    }
    cues(id, state.step, mode, wait);
    /* After the cues, so that it lies over them and can read where they end. */
    if (out) {
      root.classList.add('ak-moving');
      transition(out.move, out.old, slideNode(id), !forward, out.held);
    }
  }

  deck.on('change', show);
  var freeze = deck.freeze;
  deck.freeze = function (target) {
    var state = freeze(target);
    clear();
    Array.prototype.forEach.call(document.querySelectorAll('.is-gone'), function (el) { el.classList.remove('is-gone'); });
    /* A capture asks for the final picture, with everything on it; a preview
       pinned to a numbered step leaves out what has exited by then. */
    if (state && typeof target.step === 'number') {
      exited(state.slideId, state.step).forEach(function (id) { var el = node(id); if (el) el.classList.add('is-gone'); });
    }
    return state;
  };
  function refresh() {
    was = null;
    clear();
    if (covered()) return;
    var state = deck.state();
    was = state;
    hide(state.slideId, state.step);
    if (!still()) cues(state.slideId, state.step, 'end', 0);
  }
  var seen = covered();
  new MutationObserver(function () {
    if (covered() === seen) return;
    seen = covered();
    refresh();
  }).observe(root, { attributes: true, attributeFilter: ['class'] });
  [reduce, narrow].forEach(function (query) { if (query.addEventListener) query.addEventListener('change', refresh); });
  show(deck.state());
  return beforeLeave;
}(AK_MOTION));`;

/**
 * Styles of the motion player. Where nothing may move (print, overview, capture,
 * phone) `!important` outranks a running animation, so every object is at its frame.
 * On paper that is the whole deck, a transition under way included; `--ak-turn`
 * is the angle of an object's frame.
 */
export const MOTION_PLAYER_CSS = `@media screen{
.ak-play [data-ak-cued]{transition:none}
.ak-frozen .is-gone{visibility:hidden}
.ak-play:not(.ak-overview):not(.ak-frozen) .is-exited,.ak-play .is-leaving .is-moved{visibility:hidden}
.ak-play:not(.ak-overview):not(.ak-frozen) .ak-slide.is-leaving{display:grid;grid-template-columns:100%;position:fixed;inset:0;z-index:2;pointer-events:none;background:none}
.ak-play .is-leaving .ak-frame{background:none}
.ak-play .is-leaving .ak-decor{visibility:hidden}
.ak-play.ak-moving:not(.ak-overview) .ak-slide.is-current .ak-frame{animation:none}
.ak-overview [data-ak-cued],.ak-frozen [data-ak-cued]{opacity:1!important;translate:none!important;scale:none!important;clip-path:none!important}
}
@media screen and (max-width:600px){[data-ak-cued]{translate:none!important;scale:none!important;clip-path:none!important}}
@media print{.ak-slide,.ak-frame,.ak-obj{opacity:1!important;translate:none!important;scale:none!important}
.ak-obj{visibility:visible!important;rotate:var(--ak-turn,none)!important}
[data-ak-cued]{clip-path:none!important}}`;
