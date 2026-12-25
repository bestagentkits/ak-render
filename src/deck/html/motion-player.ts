/**
 * Playback of animation tracks and slide transitions, appended to the player of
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
  /* \`move\` is the transition between the two slides, \`reversed\` when going back. */
  function transition(move, old, next, reversed) {
    var timing = { duration: move.duration, easing: move.easing, fill: 'backwards' };
    var frame = next.querySelector('.ak-frame');
    if (move.kind === 'fade') { run(frame, [{ opacity: 0 }, { opacity: 1 }], timing); return; }
    if (move.kind !== 'morph') return;
    var matched = {}, gone = {};
    move.pairs.forEach(function (pair) {
      pair.to.forEach(function (to, n) {
        /* Going back, a split merges: the source grows out of its first part. */
        if (reversed && n > 0) { gone[to.id] = false; return; }
        var el = node(reversed ? pair.from : to.id);
        if (!el) return;
        matched[el.id] = true;
        (reversed ? pair.to : [{ id: pair.from }]).forEach(function (other) {
          var source = node(other.id);
          if (source) gone[source.id] = true;
        });
        var scale = to.scale.split(' ');
        var shift = to.translate.split(' ');
        run(el, [
          {
            translate: reversed ? -parseFloat(shift[0]) + 'px ' + -parseFloat(shift[1]) + 'px' : to.translate,
            scale: reversed ? 1 / scale[0] + ' ' + 1 / scale[1] : to.scale,
            rotate: (reversed ? to.to : to.from) + 'deg'
          },
          { translate: '0px 0px', scale: '1 1', rotate: (reversed ? to.from : to.to) + 'deg' }
        ], timing);
      });
    });
    Array.prototype.forEach.call(next.querySelectorAll('.ak-obj'), function (el) {
      if (!matched[el.id]) run(el, [{ opacity: 0 }, { opacity: 1 }], timing);
    });
    /* What has no partner fades out above the new slide. */
    leaving = old;
    old.classList.add('is-leaving');
    Array.prototype.forEach.call(old.querySelectorAll('.ak-obj'), function (el) {
      if (gone[el.id]) el.classList.add('is-moved');
      else run(el, [{ opacity: 1 }, { opacity: 0 }], { duration: move.duration, easing: move.easing, fill: 'forwards' });
    });
    var last = run(old, [{ opacity: 1 }, { opacity: 1 }], { duration: move.duration });
    last.onfinish = function () {
      old.classList.remove('is-leaving');
      if (leaving === old) leaving = null;
    };
  }
  function show(state) {
    var from = was;
    was = { slideId: state.slideId, index: state.index, step: state.step };
    clear();
    if (covered()) return;
    var id = state.slideId;
    var same = from && from.slideId === id;
    var forward = !from || state.index > from.index;
    hide(id, state.step);
    if (still()) return;
    var wait = 0;
    var mode = 'play';
    if (!same && from && Math.abs(state.index - from.index) === 1) {
      var move = (data[forward ? id : from.slideId] || {}).transition;
      var old = slideNode(from.slideId);
      if (move && old) {
        root.classList.add('ak-moving');
        hide(from.slideId, from.step);
        transition(move, old, slideNode(id), !forward);
        wait = move.duration;
      }
    }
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
}(AK_MOTION));`;

/**
 * Styles of the motion player. Where nothing may move (print, overview, capture,
 * phone) `!important` outranks a running animation, so every object is at its frame.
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
@media print{[data-ak-cued]{opacity:1!important;visibility:visible!important;translate:none!important;scale:none!important;clip-path:none!important}}`;
