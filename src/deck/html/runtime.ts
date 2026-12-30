/**
 * The playback runtime, inlined in every deck. The document is complete without
 * it; it adds the player: slide and step state, controls, overview, jump,
 * blackout, autoplay, loop, resume and fullscreen. It reads only the markup the
 * compiler wrote, writes only classes, `data-ak-step` and the stage scale `--k`,
 * and reaches no network.
 *
 * `window.akDeck` is the contract other tools build on (presenter, editor canvas,
 * export); `docs/slides.md` documents it.
 */

export function deckRuntime(motion?: string): string {
  // Keep the outgoing slide visible until motion has sampled its CSS transitions.
  // The hook is private to the player and absent from decks without motion.
  const capture = motion ? '\n    if (was !== index && beforeLeave) beforeLeave(state());' : '';
  return `(function () {
  'use strict';
  var root = document.documentElement;
  var slides = Array.prototype.slice.call(document.querySelectorAll('.ak-doc > .ak-slide'));
  var bar = document.querySelector('body > .ak-bar');
  if (!slides.length || !bar) return;
  var progress = document.querySelector('body > .ak-progress');
  var live = document.querySelector('[data-ak-status]');
  var veil = document.querySelector('.ak-veil');
  var jumpPanel = document.querySelector('[data-ak-panel="jump"]');
  var helpPanel = document.querySelector('[data-ak-panel="help"]');
  var toast = document.querySelector('.ak-toast');
  var count = bar.querySelector('[data-ak-do="jump"]');
  var more = bar.querySelector('[data-ak-do="more"]');
  var extras = bar.querySelector('.ak-extra');
  var KEY = 'ak-deck:' + root.getAttribute('data-deck-id');
  var AUTOPLAY_MS = 8000;
  var index = 0, step = 0, loop = false, timer = 0, idleTimer = 0, toastTimer = 0, typed = '', typedTimer = 0, room = 88, returnFocus = null;
  var frozen = false, ticking = false, seen = '', listeners = [];
  var picks = slides.map(function (slide) { return slide.querySelector('.ak-pick'); });

  /* A step or slide number from storage or a caller: a whole number, never below 0. */
  function whole(value) {
    var n = Math.floor(Number(value));
    return n > 0 ? n : 0;
  }

  function stepsOf(i) { return Number(slides[i].getAttribute('data-steps')) || 0; }
  function store(value) {
    try {
      if (value === undefined) return JSON.parse(localStorage.getItem(KEY) || 'null');
      localStorage.setItem(KEY, JSON.stringify(value));
    } catch (error) { return null; }
  }
  /* Frames of one view share a width, so the shown one gives the scale for all.
     Set here because engines do not re-run container-unit maths for a frame
     that was not displayed. */
  function fit() {
    /* A wider window shows every control, so there is no panel left to close. */
    if (menuOpen() && !more.offsetWidth) menu(false);
    /* A scrolling slide keeps clear of the toolbar's real height. */
    var tools = bar.getBoundingClientRect();
    if (tools.height) {
      room = Math.max(88, Math.ceil(window.innerHeight - tools.top) + 12);
      root.style.setProperty('--ak-bar-room', room + 'px');
    }
    var width = slides[index].firstElementChild.clientWidth;
    if (!width) return;
    slides.forEach(function (slide) {
      slide.firstElementChild.firstElementChild.style.setProperty('--k', String(width / 1280));
    });
  }
  function render(announce) {
    slides.forEach(function (slide, i) {
      var current = i === index;
      slide.classList.toggle('is-current', current);
      var shown = current ? step : stepsOf(i);
      slide.setAttribute('data-ak-step', String(shown));
      Array.prototype.forEach.call(slide.querySelectorAll('[data-step]'), function (el) {
        el.classList.toggle('is-pending', Number(el.getAttribute('data-step')) > shown);
      });
    });
    count.textContent = (index + 1) + ' / ' + slides.length;
    count.setAttribute('aria-label', 'Slide ' + (index + 1) + ' of ' + slides.length + '. Jump to a slide');
    fit();
    var done = slides.length === 1 ? 1 : index / (slides.length - 1);
    progress.value = done;
    if (announce && !frozen) {
      var note = slides[index].getAttribute('aria-label');
      if (stepsOf(index)) note += '. Step ' + step + ' of ' + stepsOf(index);
      live.textContent = note;
    }
    if (!frozen) {
      store({ i: index, s: step });
      /* The address follows the deck, so a reload or a copied link returns here. */
      try { history.replaceState(null, '', '#' + slides[index].id); } catch (error) {}
    }
    emit();
  }
  function state() {
    return {
      slideId: slides[index].getAttribute('data-ak-slide'),
      index: index,
      step: step,
      steps: stepsOf(index),
      count: slides.length
    };
  }
  function emit() {
    var key = index + ':' + step;
    if (key === seen) return;
    seen = key;
    listeners.slice().forEach(function (listener) {
      /* A broken listener is reported, and playback carries on. */
      try { listener(state()); } catch (error) { setTimeout(function () { throw error; }); }
    });
  }
  function find(slideId) {
    for (var i = 0; i < slides.length; i += 1) {
      if (slides[i].getAttribute('data-ak-slide') === slideId) return i;
    }
    return -1;
  }
  function goTo(slideId, to) {
    var at = slideId === undefined ? index : find(slideId);
    if (at < 0) return false;
    if (root.classList.contains('ak-overview')) overview(false);
    show(at, to === 'final' ? stepsOf(at) : whole(to));
    return true;
  }
  /* A still, chrome-free view of one slide for capture. Input is ignored from
     here on; only the API moves the deck. */
  function freeze(target) {
    var at = !target || target.slideId === undefined ? index : find(target.slideId);
    if (at < 0) return null;
    autoplay(false);
    overview(false);
    blackout(false);
    menu(false);
    jumpPanel.hidden = helpPanel.hidden = toast.hidden = true;
    hold(null);
    frozen = true;
    clearTimeout(idleTimer);
    clearTimeout(toastTimer);
    root.classList.add('ak-frozen', 'ak-immersive');
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    var to = target && target.step !== undefined ? target.step : 'final';
    show(at, to === 'final' ? stepsOf(at) : whole(to));
    return state();
  }
  /* A slide taller than the screen scrolls; the step just shown is brought into
     view, clear of the toolbar. */
  function reveal() {
    var slide = slides[index];
    var shown = slide.querySelectorAll('[data-step="' + step + '"]');
    if (!shown.length || !(slide.scrollHeight > slide.clientHeight + 1)) return;
    var view = slide.getBoundingClientRect();
    var below = shown[shown.length - 1].getBoundingClientRect().bottom - (view.bottom - room);
    var above = view.top + 12 - shown[0].getBoundingClientRect().top;
    if (below > 0) slide.scrollTop += below;
    else if (above > 0) slide.scrollTop -= above;
  }
  function show(i, s) {
    var was = index;
    var had = step;
    typed = '';
    index = Math.min(slides.length - 1, whole(i));
    step = Math.min(stepsOf(index), whole(s));${capture}
    render(true);
    if (index !== was) slides[index].scrollTop = 0;
    else if (step !== had) reveal();
    /* Moving by hand gives the new slide its full time. */
    if (timer && !ticking) autoplay(true);
  }
  function next() {
    if (step < stepsOf(index)) show(index, step + 1);
    else if (index < slides.length - 1) show(index + 1, 0);
    else if (loop) show(0, 0);
    else return false;
    return true;
  }
  function back() {
    if (step > 0) show(index, step - 1);
    else if (index > 0) show(index - 1, stepsOf(index - 1));
    else if (loop) show(slides.length - 1, stepsOf(slides.length - 1));
    else return false;
    return true;
  }
  function say(message, action, run) {
    toast.firstElementChild.textContent = message;
    var button = toast.lastElementChild;
    button.textContent = action || 'Dismiss';
    button.onclick = function () { toast.hidden = true; if (run) run(); };
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.hidden = true; }, 6000);
  }
  function pressed(name, on) {
    var button = bar.querySelector('[data-ak-do="' + name + '"]');
    if (button) button.setAttribute('aria-pressed', String(on));
  }
  /* Autoplay waits while something covers the slide, and the slide then gets
     its full time again. */
  function covered() {
    return !veil.hidden || !jumpPanel.hidden || !helpPanel.hidden || root.classList.contains('ak-overview');
  }
  function uncovered() {
    if (timer && !covered()) autoplay(true);
  }
  /* On a narrow screen the less used controls sit behind "More". */
  function menuOpen() { return bar.classList.contains('ak-more'); }
  function menu(on) {
    if (on === menuOpen()) return;
    bar.classList.toggle('ak-more', on);
    more.setAttribute('aria-expanded', String(on));
    wake();
  }
  function focusSlide() {
    slides.forEach(function (slide) { slide.removeAttribute('tabindex'); });
    slides[index].setAttribute('tabindex', '-1');
    slides[index].focus({ preventScroll: true });
  }
  function tick() {
    if (covered()) return;
    ticking = true;
    var moved = next();
    ticking = false;
    if (!moved) autoplay(false);
  }
  function autoplay(on) {
    clearInterval(timer);
    timer = on ? setInterval(tick, AUTOPLAY_MS) : 0;
    pressed('autoplay', Boolean(timer));
  }
  /* \`chosen\` puts focus on the slide, so Enter moves on instead of reopening. */
  function overview(on, chosen) {
    if (on === root.classList.contains('ak-overview')) return;
    root.classList.toggle('ak-overview', on);
    pressed('overview', on);
    menu(false);
    slides.forEach(function (slide) { slide.removeAttribute('tabindex'); });
    fit();
    wake();
    if (on) {
      picks[index].focus();
      slides[index].scrollIntoView({ block: 'center' });
      return;
    }
    window.scrollTo(0, 0);
    uncovered();
    if (chosen) focusSlide();
    else bar.querySelector('[data-ak-do="overview"]').focus({ preventScroll: true });
  }
  function blackout(on) {
    var lifted = !on && !veil.hidden;
    veil.hidden = !on;
    pressed('blackout', on);
    if (on) veil.focus();
    else uncovered();
    if (lifted) focusSlide();
  }
  /* A modal dialog holds focus: everything behind it is inert while it is open. */
  function hold(element) {
    Array.prototype.forEach.call(document.body ? document.body.children : [], function (child) {
      if (child === element || child === toast || child.tagName === 'SCRIPT') return;
      if (element) child.setAttribute('inert', '');
      else child.removeAttribute('inert');
    });
  }
  function panel(element, on) {
    if (on) {
      returnFocus = document.activeElement;
      element.hidden = false;
      hold(element);
      var target = element.querySelector('input, button');
      if (target.tagName === 'INPUT') { target.value = String(index + 1); target.focus(); target.select(); }
      else target.focus();
    } else if (!element.hidden) {
      element.hidden = true;
      hold(null);
      uncovered();
      if (returnFocus && returnFocus.focus) returnFocus.focus({ preventScroll: true });
    }
    wake();
  }
  function immersive(on) {
    root.classList.toggle('ak-immersive', on);
    pressed('fullscreen', on);
    wake();
  }
  function fullscreen() {
    if (document.fullscreenElement) { document.exitFullscreen(); return; }
    if (root.classList.contains('ak-immersive')) { immersive(false); return; }
    function refused() {
      immersive(true);
      say('Fullscreen is not available here. Controls are tucked away; press F11 for full screen.');
    }
    if (!root.requestFullscreen || document.fullscreenEnabled === false) { refused(); return; }
    var request = root.requestFullscreen();
    if (request && request.catch) request.catch(refused);
  }
  function theme() {
    var dark = root.getAttribute('data-theme')
      ? root.getAttribute('data-theme') === 'dark'
      : window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.setAttribute('data-theme', dark ? 'light' : 'dark');
  }
  function toggleLoop() { loop = !loop; pressed('loop', loop); }
  var actions = {
    prev: back,
    next: next,
    jump: function () { panel(jumpPanel, jumpPanel.hidden); },
    overview: function () { overview(!root.classList.contains('ak-overview')); },
    autoplay: function () { autoplay(!timer); },
    loop: toggleLoop,
    blackout: function () { blackout(veil.hidden); },
    theme: theme,
    fullscreen: fullscreen,
    help: function () { panel(helpPanel, helpPanel.hidden); },
    more: function () { menu(!menuOpen()); }
  };

  /* The toolbar leaves after a quiet moment; focus or the pointer on it keeps it. */
  function wake() {
    if (frozen) return;
    root.classList.remove('ak-idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      if (root.classList.contains('ak-overview') || !jumpPanel.hidden || !helpPanel.hidden || menuOpen()) return;
      if (bar.matches(':hover') || bar.contains(document.activeElement)) return;
      root.classList.add('ak-idle');
    }, root.classList.contains('ak-immersive') ? 1200 : 3000);
  }

  function editing(target) {
    return Boolean(target && target.closest && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
  }
  /* The slide an address names: \`#s-<id>\` as the player writes it, or \`#<id>\`. */
  function addressed(hash) {
    var name = hash.slice(1);
    try { name = decodeURIComponent(name); } catch (error) {}
    if (!name) return -1;
    var at = slides.findIndex(function (slide) { return slide.id === name; });
    return at >= 0 ? at : find(name);
  }
  var pointed = null;
  document.addEventListener('keydown', function (event) {
    var key = event.key;
    if (frozen || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (key === 'Escape') {
      if (!veil.hidden) blackout(false);
      else if (menuOpen()) { menu(false); more.focus({ preventScroll: true }); }
      else if (!jumpPanel.hidden) panel(jumpPanel, false);
      else if (!helpPanel.hidden) panel(helpPanel, false);
      else if (root.classList.contains('ak-overview')) overview(false, true);
      else if (root.classList.contains('ak-immersive')) immersive(false);
      return;
    }
    if (editing(event.target)) return;
    /* Shift is part of Shift+Space, so only Tab hands focus to the keyboard. */
    if (key === 'Tab') pointed = null;
    if (key === 'Tab' || key === 'Shift') { wake(); return; }
    if (!veil.hidden) { blackout(false); event.preventDefault(); return; }
    if (!jumpPanel.hidden || !helpPanel.hidden) return;
    var control = event.target.closest && event.target.closest('button, a[href], summary');
    /* A button left focused by a mouse click does not take the advance keys. */
    if (control && control !== pointed && (key === 'Enter' || key === ' ')) return;
    if (root.classList.contains('ak-overview')) {
      var at = picks.indexOf(document.activeElement);
      var move = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 0;
      if (move && at >= 0) { event.preventDefault(); if (picks[at + move]) picks[at + move].focus(); return; }
      if (key === 'o' || key === 'O' || key === 'g') overview(false, true);
      return;
    }
    var done = true;
    if (/^[0-9]$/.test(key)) {
      typed = (typed + key).slice(-3);
      clearTimeout(typedTimer);
      typedTimer = setTimeout(function () { typed = ''; }, 2000);
    }
    else if (key === 'Enter' && typed) { show(Number(typed) - 1, 0); typed = ''; }
    else {
      typed = '';
      if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown' || key === 'Enter' || (key === ' ' && !event.shiftKey)) next();
      else if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp' || key === 'Backspace' || key === ' ') back();
      else if (key === 'Home') show(0, 0);
      else if (key === 'End') show(slides.length - 1, stepsOf(slides.length - 1));
      else if (key === 'f' || key === 'F') fullscreen();
      else if (key === 'o' || key === 'O' || key === 'g') overview(true);
      else if (key === 'b' || key === 'B' || key === '.') blackout(true);
      else if (key === 'a' || key === 'A') autoplay(!timer);
      else if (key === 'l' || key === 'L') toggleLoop();
      else if (key === 't' || key === 'T') theme();
      else if (key === '?') panel(helpPanel, true);
      else done = false;
    }
    if (done) event.preventDefault();
  });

  document.addEventListener('click', function (event) {
    if (frozen) return;
    var target = event.target;
    var button = target.closest('[data-ak-do]');
    if (button) {
      if (bar.contains(button)) pointed = event.detail > 0 ? button : null;
      var name = button.getAttribute('data-ak-do');
      /* What covers the slide closes the panel first, so focus returns to "More". */
      if (menuOpen() && extras.contains(button) && /^(blackout|fullscreen|help)$/.test(name)) {
        more.focus({ preventScroll: true });
        menu(false);
      }
      actions[name]();
      return;
    }
    /* A tap beside the open panel only closes it; the deck stays where it was. */
    if (menuOpen()) {
      if (!bar.contains(target)) menu(false);
      return;
    }
    if (target === veil) { blackout(false); return; }
    if (target === jumpPanel || target === helpPanel) { panel(target, false); return; }
    var slide = target.closest('.ak-slide');
    if (!slide) return;
    if (root.classList.contains('ak-overview')) { show(slides.indexOf(slide), 0); overview(false, true); return; }
    var link = target.closest('a[href^="#"]');
    var to = link ? addressed(link.getAttribute('href')) : -1;
    /* A framed deck with \`srcdoc\` would send its own links to the host page. */
    if (to >= 0 && event.button === 0 && !(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) {
      event.preventDefault();
      try { history.pushState(null, '', '#' + slides[to].id); } catch (error) {}
      show(to, 0);
      focusSlide();
      return;
    }
    if (target.closest('a, button, input, summary, label, video, audio, .ak-obj-block')) return;
    if (String(window.getSelection())) return;
    var box = slide.getBoundingClientRect();
    if (event.clientX - box.left < box.width * 0.25) back(); else next();
  });

  /* A swipe that begins in something that scrolls sideways is its scroll, not a slide change. */
  function scrollsAcross(node) {
    for (; node && node.nodeType === 1 && !node.classList.contains('ak-slide'); node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
    }
    return false;
  }
  var touch = null;
  document.addEventListener('touchstart', function (event) {
    wake();
    touch = event.touches.length === 1 && !scrollsAcross(event.target)
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY }
      : null;
  }, { passive: true });
  document.addEventListener('touchend', function (event) {
    if (frozen || !touch || root.classList.contains('ak-overview') || event.target.closest('body > .ak-bar, .ak-panel')) return;
    var dx = event.changedTouches[0].clientX - touch.x;
    var dy = event.changedTouches[0].clientY - touch.y;
    touch = null;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      event.preventDefault();
      menu(false);
      /* A swipe on a black screen only lifts it; the deck stays where it was. */
      if (!veil.hidden) blackout(false);
      else if (dx < 0) next(); else back();
    }
  });

  jumpPanel.querySelector('form').addEventListener('submit', function (event) {
    event.preventDefault();
    var value = Number(jumpPanel.querySelector('input').value);
    panel(jumpPanel, false);
    /* Focus follows the choice, so Enter moves on instead of reopening. */
    if (value >= 1) { overview(false); show(value - 1, 0); focusSlide(); }
  });
  document.addEventListener('mousemove', wake);
  document.addEventListener('focusin', wake);
  document.addEventListener('focusin', function (event) {
    if (menuOpen() && event.target !== more && !extras.contains(event.target)) menu(false);
  });
  document.addEventListener('fullscreenchange', function () { immersive(Boolean(document.fullscreenElement)); });
  window.addEventListener('resize', fit);
  window.addEventListener('hashchange', function () {
    var at = addressed(location.hash);
    if (at < 0 || frozen) return;
    show(at, 0);
    focusSlide();
  });

  root.classList.add('ak-play');
  bar.hidden = false;
  progress.hidden = false;
  var saved = store();
  var linked = addressed(location.hash);
  var resume = saved && whole(saved.i) < slides.length && (whole(saved.i) > 0 || whole(saved.s) > 0);
  /* A link to another slide wins; the saved step applies to the saved slide. */
  var returning = resume && (linked < 0 || linked === whole(saved.i));
  if (returning) {
    show(saved.i, saved.s);
    say('Resumed at slide ' + (index + 1), 'Start over', function () { show(0, 0); });
  } else show(Math.max(linked, 0), 0);
  wake();

  function images() {
    return Promise.all(Array.prototype.map.call(document.images, function (image) {
      return image.decode ? image.decode().catch(function () {}) : null;
    }));
  }
  window.akDeck = {
    state: state,
    goTo: goTo,
    next: function () { return next(); },
    previous: function () { return back(); },
    on: function (name, listener) {
      if (name !== 'change' || typeof listener !== 'function') {
        throw new TypeError('akDeck.on expects "change" and a function');
      }
      listeners.push(listener);
      return function () {
        var at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    freeze: freeze,
    ready: Promise.resolve(document.fonts && document.fonts.ready).then(images).then(state)
  };${motion ? `\n  var beforeLeave = ${motion}` : ''}
}());`;
}

export const DECK_RUNTIME = deckRuntime();
