/**
 * The presenter console's script. The presenter owns the position: it moves the
 * previews and the audience window through `window.akDeck`, follows the
 * audience window when that is driven directly, and takes its position when it
 * finds one that was already running. The audience window is the
 * published deck with its own player, so it keeps playing without this one.
 * Elapsed time and ink live in memory; only the position is remembered, and a
 * timing file is written when asked.
 */

import { BASE_SLOT, INK_PAINTER } from './presenter-bridge.js';

/** Only a loopback presenter has a phone bridge and a move counter. */
export function presenterRuntime(phone = ''): string {
  const changed = phone ? 'revision += 1; ' : '';
  return `(function () {
  'use strict';
  var root = document.documentElement;
  var data = JSON.parse(document.getElementById('ak-presenter-notes').textContent);
  var deck = JSON.parse(document.getElementById('ak-presenter-deck').textContent);
  var KEY = 'ak-presenter:' + data.id;
  function q(selector) { return document.querySelector(selector); }
  function control(name) { return q('[data-apv="' + name + '"]'); }
  var screens = { current: q('[data-apv-screen="current"]'), next: q('[data-apv-screen="next"]') };
  var frames = { current: screens.current.firstElementChild, next: screens.next.firstElementChild };
  var ink = q('.apv-ink'), black = q('.apv-black'), length = q('#apv-length'), status = q('[data-apv-status]');
  var slides = [], at = 0, step = 0, ready = false;
  var running = false, totalUs = 0, spentUs = Object.create(null), last = 0, unsaved = false, cleared = null;
  var tool = '', strokes = [], stroke = null, laser = null, dark = false;
  var audience = null, lost = '', adopting = false, heard = '';

  /* A deck timed only in part says nothing about how long the talk is. */
  var planned = data.slides.every(function (slide) { return slide.duration; })
    ? data.slides.reduce(function (sum, slide) { return sum + slide.duration; }, 0) : 0;
  if (planned) length.value = String(Math.max(1, Math.round(planned / 60)));
  var typedLength = false;

  function clock(seconds) {
    var s = Math.floor(Math.abs(seconds));
    var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, rest = s % 60;
    var two = function (n) { return (n < 10 ? '0' : '') + n; };
    return (seconds <= -1 ? '-' : '') + (h ? h + ':' + two(m) : m) + ':' + two(rest);
  }
  /* The talk length in seconds: the deck's own timing until one is typed. */
  function target() {
    if (!typedLength && planned) return planned;
    var minutes = Number(length.value);
    return minutes > 0 ? minutes * 60 : 0;
  }
  /* Add integer microseconds. Summing 150 ticks of 0.2 seconds in floating
     point leaves the clock just short of 30 when the display rounds down. */
  function nowUs() { return Math.round(performance.now() * 1000); }
  function seconds(id) { return (id === undefined ? totalUs : spentUs[id] || 0) / 1000000; }
  function tick() {
    var now = nowUs();
    if (running) {
      var passed = now - last;
      totalUs += passed;
      var id = slides[at].id;
      spentUs[id] = (spentUs[id] || 0) + passed;
    }
    last = now;
  }
  function warnings() {
    var out = [], goal = target(), slide = slides[at];
    var used = seconds(slide.id), total = seconds();
    if (slide.duration && used >= slide.duration + 1) out.push('This slide is ' + clock(used - slide.duration) + ' over its time');
    if (goal && total >= goal + 1) out.push('Over time by ' + clock(total - goal));
    else if (goal && total > 0 && goal - total <= Math.min(120, goal / 10)) out.push(clock(goal - total) + ' left');
    var due = 0, timed = true;
    for (var i = 0; i <= at; i += 1) { if (!slides[i].duration) timed = false; due += slides[i].duration || 0; }
    if (timed && total >= due + 30) out.push('Behind the plan by ' + clock(total - due));
    if (lost) out.push(lost);
    return out;
  }
  var warned = '';
  function paintTime() {
    var now = new Date(), total = seconds();
    q('[data-apv-clock]').textContent = ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2);
    q('[data-apv-elapsed]').textContent = clock(total);
    var goal = target();
    var remaining = q('[data-apv-remaining]');
    /* Counted from the whole seconds shown as elapsed, so the two add up. */
    remaining.textContent = goal ? clock(goal - Math.floor(total)) : '\\u2013';
    remaining.classList.toggle('is-over', Boolean(goal) && total >= goal + 1);
    if (!slides.length) return;
    var slide = slides[at];
    q('[data-apv-slide-time]').textContent = clock(seconds(slide.id)) + (slide.duration ? ' / ' + clock(slide.duration) : '') + (slide.section ? ' \\u00b7 ' + slide.section : '');
    var found = warnings();
    /* Written only on change, so a screen reader is not told every tick. */
    var key = found.map(function (text) { return text.replace(/[0-9:]+/, ''); }).join('|');
    var list = q('[data-apv-warnings]');
    if (key !== warned) {
      warned = key;
      list.textContent = '';
      found.forEach(function () { list.appendChild(document.createElement('li')); });
      /* The figures count on unannounced; a new warning is said once. */
      q('[data-apv-announce]').textContent = found.join('. ');
    }
    Array.prototype.forEach.call(list.children, function (item, i) {
      if (item.textContent !== found[i]) item.textContent = found[i];
    });
  }
  function words(element) {
    return (element.textContent || '').replace(/\\s+/g, ' ').trim();
  }
  function upcoming() {
    if (step < slides[at].steps) return { at: at, step: step + 1 };
    if (at < slides.length - 1) return { at: at + 1, step: 0 };
    return null;
  }
  function paint() {
    var next = upcoming();
    frames.current.contentWindow.akDeck.freeze({ slideId: slides[at].id, step: step });
    var shown = next || { at: at, step: step };
    frames.next.contentWindow.akDeck.freeze({ slideId: slides[shown.at].id, step: shown.step });
    screens.next.classList.toggle('is-end', !next);
    var cue = 'End of the deck';
    if (next && next.at === at) {
      var parts = slides[at].element.querySelectorAll('[data-step="' + next.step + '"]');
      var said = Array.prototype.map.call(parts, words).join(' \\u00b7 ');
      cue = 'Reveal ' + next.step + ' of ' + slides[at].steps + (said ? ': ' + said : '');
    } else if (next) cue = 'Slide ' + (next.at + 1) + (slides[next.at].name ? ': ' + slides[next.at].name : '');
    q('[data-apv-cue]').textContent = cue;
    var notes = q('[data-apv-notes]');
    var text = slides[at].notes || '';
    notes.classList.toggle('is-empty', !text);
    text = text || 'No notes for this slide.';
    if (notes.textContent !== text) { notes.textContent = text; notes.scrollTop = 0; }
    q('[data-apv-count]').textContent = (at + 1) + ' / ' + slides.length;
    slides.forEach(function (slide, i) { slide.pick.setAttribute('aria-current', String(i === at)); });
    var list = q('[data-apv-picker]'), pick = slides[at].pick.parentNode;
    var view = list.getBoundingClientRect(), box = pick.getBoundingClientRect();
    if (box.top < view.top) list.scrollTop -= view.top - box.top;
    else if (box.bottom > view.bottom) list.scrollTop += box.bottom - view.bottom;
    paintTime();
  }
  function go(index, to, fromAudience) {
    if (!ready) return;
    index = Math.min(slides.length - 1, Math.max(0, index));
    to = Math.min(slides[index].steps, Math.max(0, to));
    tick();
    if (index !== at) { strokes = []; stroke = null; laser = null; }
    ${changed}at = index;
    step = to;
    if (!fromAudience && boot) send({ type: 'go', slideId: slides[at].id, step: step });
    drawInk();
    paint();
    try { localStorage.setItem(KEY, JSON.stringify({ id: slides[at].id, step: step })); } catch (error) {}
  }
  function next() { var to = upcoming(); if (to) go(to.at, to.step); }
  function back() {
    if (step > 0) go(at, step - 1);
    else if (at > 0) go(at - 1, slides[at - 1].steps);
  }

  /* Ink is drawn in stage units, here and over the audience's current slide. */
  var paintInk = ${INK_PAINTER};
  function send(message) {
    if (!audience || audience.closed) return;
    message.ak = 'presenter';
    audience.postMessage(message, '*');
  }
  function drawInk() {
    paintInk(document, ink, strokes, laser);
    if (boot) send({ type: 'ink', strokes: strokes, laser: laser });
  }
  function point(event) {
    var box = ink.getBoundingClientRect();
    return [Math.round((event.clientX - box.left) / box.width * 1280), Math.round((event.clientY - box.top) / box.height * 720)];
  }
  ink.addEventListener('pointerdown', function (event) {
    if (event.button !== 0) return;
    if (tool === 'draw') {
      event.preventDefault();
      ink.setPointerCapture(event.pointerId);
      stroke = [point(event)];
      strokes.push(stroke);
      drawInk();
    } else if (!tool) next();
  });
  ink.addEventListener('pointermove', function (event) {
    if (tool === 'laser') { laser = point(event); drawInk(); }
    else if (stroke) { stroke.push(point(event)); drawInk(); }
  });
  ink.addEventListener('pointerup', function () { stroke = null; });
  ink.addEventListener('pointercancel', function () { stroke = null; });
  ink.addEventListener('pointerleave', function () { if (laser) { laser = null; drawInk(); } });
  function choose(name) {
    tool = tool === name ? '' : name;
    stroke = null;
    laser = null;
    ['laser', 'draw'].forEach(function (each) { control(each).setAttribute('aria-pressed', String(tool === each)); });
    ink.classList.toggle('is-laser', tool === 'laser');
    ink.classList.toggle('is-draw', tool === 'draw');
    drawInk();
  }
  function clearInk() { strokes = []; stroke = null; laser = null; drawInk(); }

  function showBlack() {
    black.hidden = !dark;
    control('blackout').setAttribute('aria-pressed', String(dark));
  }
  function blackout() {
    dark = !dark;
    showBlack();
    send({ type: 'black', on: dark });
  }

  /* The window is greeted rather than held: it may be closed, reloaded or
     moved to another screen at any time, and it answers again when it is back.
     It shows the published bytes and nothing else of this file. */
  var audienceUrl = '', boot = '', asked = 0, left = false;
  /* This file's address, as a browser writes it: with no raw angle bracket
     that could end the audience window's script. */
  function here() {
    return location.href.split('#')[0];
  }
  function address() {
    if (!audienceUrl) {
      /* The listener ends the page, so a slide quoting the slot is not taken for it. */
      var slot = ${JSON.stringify(BASE_SLOT)}, found = deck.audience.lastIndexOf(slot);
      var bytes = deck.audience.slice(0, found) + JSON.stringify(here()) + deck.audience.slice(found + slot.length);
      audienceUrl = URL.createObjectURL(new Blob([bytes], { type: 'text/html;charset=utf-8' }));
    }
    return audienceUrl + '#s-' + slides[at].id;
  }
  function openAudience() {
    if (audience && !audience.closed && boot) { audience.focus(); return; }
    var held = audience;
    audience = window.open('', 'ak-audience-' + data.id, 'popup,width=1280,height=720');
    boot = '';
    asked = 0;
    left = false;
    if (!audience) {
      lost = 'The browser blocked the audience window';
      status.textContent = 'Allow pop-ups for this file and press W again, or press S to show the slides on this screen.';
      paintTime();
      return;
    }
    lost = '';
    var fresh = false;
    /* A window kept from before this page was reloaded answers where it is. */
    try { fresh = audience.location.href === 'about:blank'; } catch (error) {}
    if (fresh) audience.location.replace(address());
    /* The talk may have moved on in a window this page did not open. */
    if (!held) adopting = !fresh;
    status.textContent = 'Opening the audience window\\u2026';
    hello();
  }
  function watch() {
    if (!audience) return;
    if (audience.closed) {
      audience = null;
      boot = '';
      lost = 'The audience window was closed';
      status.textContent = 'Your place is kept. Press W to open the audience window again.';
      return;
    }
    /* A window that stops answering is showing something else, such as the
       address of a presenter that has since been reloaded. One that never said
       it was leaving may only be busy with a large deck, and loading it again
       would take it out of fullscreen, so it is given five times as long. */
    asked += 1;
    if (asked === (left ? 10 : 50)) {
      left = false;
      boot = '';
      adopting = false;
      audience.location.replace(address());
    }
    hello();
  }
  function hello() {
    send({ type: 'hello', base: here() });
  }
  function indexOf(slideId) {
    for (var i = 0; i < slides.length; i += 1) if (slides[i].id === slideId) return i;
    return -1;
  }
  function follow(message) {
    var i = indexOf(message.slideId);
    if (i >= 0 && (i !== at || message.step !== step)) go(i, message.step, true);
  }
  function dress(theme) {
    Object.keys(frames).forEach(function (name) {
      var html = frames[name].contentDocument.documentElement;
      if (theme) html.setAttribute('data-theme', theme);
      else html.removeAttribute('data-theme');
    });
  }
  window.addEventListener('message', function (event) {
    var message = event.data;
    if (!ready || !audience || !message || message.ak !== 'audience') return;
    /* Said on the way out, so it may arrive from no window. */
    if (message.type === 'bye' && message.boot === boot) left = true;
    if (event.source !== audience) return;
    if (message.type === 'here') {
      asked = 0;
      left = false;
      dress(message.theme);
      var where = message.slideId + ' ' + message.step;
      var again = where === heard;
      heard = where;
      if (message.boot === boot) {
        /* Moves that crossed on the way leave the two apart. Told twice, so an
           answer sent before a move arrived is not taken for that. */
        if (again && where !== slides[at].id + ' ' + step) send({ type: 'go', slideId: slides[at].id, step: step });
        return;
      }
      boot = message.boot;
      if (adopting) {
        adopting = false;
        dark = message.black;
        showBlack();
        follow(message);
      }
      lost = '';
      status.textContent = 'Audience window connected. Move it to the projector and press F in it for fullscreen.';
      send({ type: 'go', slideId: slides[at].id, step: step });
      send({ type: 'black', on: dark });
      drawInk();
      paintTime();
    } else if (message.type === 'moved') {
      follow(message);
    } else if (message.type === 'black') {
      dark = Boolean(message.on);
      showBlack();
    } else if (message.type === 'unopened') {
      status.textContent = 'The audience window cannot open a file: ' + message.href + '. Open it from its folder.';
    }
  });
  function solo(on) {
    root.classList.toggle('apv-solo', on);
    control('solo').setAttribute('aria-pressed', String(on));
    fit();
    if (!on && document.fullscreenElement) document.exitFullscreen();
  }
  function timer() {
    tick();
    ${changed}running = !running;
    if (running) { unsaved = true; cleared = null; }
    control('timer').firstChild.textContent = running ? 'Pause' : totalUs ? 'Resume' : 'Start';
    paintTime();
  }
  /* Clearing is undone by clearing again, until a new run starts. */
  function reset() {
    ${changed}if (cleared && !running && !totalUs) {
      totalUs = cleared.totalUs;
      spentUs = cleared.spentUs;
      unsaved = cleared.unsaved;
      cleared = null;
      status.textContent = 'Timing brought back.';
    } else {
      tick();
      if (totalUs) cleared = { totalUs: totalUs, spentUs: spentUs, unsaved: unsaved };
      running = false;
      totalUs = 0;
      spentUs = Object.create(null);
      unsaved = false;
      status.textContent = cleared ? 'Timing cleared. Press R again to bring it back.' : 'Timing cleared.';
    }
    control('timer').firstChild.textContent = totalUs ? 'Resume' : 'Start';
    paintTime();
  }
  function tenth(value) { return Math.round(value * 10) / 10; }
  function save() {
    tick();
    var record = {
      kind: 'ak-deck-rehearsal',
      version: 1,
      title: data.title,
      talkSeconds: target() || null,
      elapsedSeconds: tenth(seconds()),
      slides: slides.map(function (slide) {
        return { id: slide.id, title: slide.name, seconds: tenth(seconds(slide.id)), plannedSeconds: slide.duration || null };
      })
    };
    var url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2) + '\\n'], { type: 'application/json' }));
    var link = document.createElement('a');
    link.href = url;
    link.download = (data.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'deck') + '-rehearsal.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    /* A running timer is already past what the file holds. */
    unsaved = running;
    status.textContent = 'Timing file downloaded.';
  }

  var actions = {
    prev: back,
    next: next,
    timer: timer,
    reset: reset,
    save: save,
    laser: function () { choose('laser'); },
    draw: function () { choose('draw'); },
    clear: clearInk,
    blackout: blackout,
    solo: function () { solo(!root.classList.contains('apv-solo')); },
    audience: openAudience
  };
  var keys = { k: 'timer', r: 'reset', v: 'save', l: 'laser', d: 'draw', c: 'clear', b: 'blackout', '.': 'blackout', s: 'solo', w: 'audience' };
  var typed = '', typedTimer = 0;
  document.addEventListener('keydown', function (event) {
    if (!ready || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    var key = event.key;
    if (event.target.tagName === 'INPUT') {
      /* A clicker's keys move the talk even while a length is being typed. */
      if (key === 'PageDown') next();
      else if (key === 'PageUp') back();
      else { if (key === 'Enter' || key === 'Escape') event.target.blur(); return; }
      event.preventDefault();
      return;
    }
    /* The arrows scroll long notes that hold focus. */
    if ((key === 'ArrowUp' || key === 'ArrowDown') && event.target.hasAttribute('data-apv-notes') && event.target.scrollHeight > event.target.clientHeight) return;
    if (event.target.tagName === 'BUTTON' && (key === 'Enter' || key === ' ')) return;
    var done = true;
    if (/^[0-9]$/.test(key)) {
      typed = (typed + key).slice(-3);
      clearTimeout(typedTimer);
      typedTimer = setTimeout(function () { typed = ''; }, 2000);
    } else if (key === 'Enter' && typed) { go(Number(typed) - 1, 0); typed = ''; }
    else {
      typed = '';
      if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown' || key === 'Enter' || (key === ' ' && !event.shiftKey)) next();
      else if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp' || key === 'Backspace' || key === ' ') back();
      else if (key === 'Home') go(0, 0);
      else if (key === 'End') go(slides.length - 1, slides[slides.length - 1].steps);
      else if (key === 'Escape') { if (tool) choose(tool); else if (strokes.length) clearInk(); else solo(false); }
      else if (key === 'f' || key === 'F') {
        if (document.fullscreenElement) document.exitFullscreen();
        else if (root.requestFullscreen) { var asked = root.requestFullscreen(); if (asked && asked.catch) asked.catch(function () {}); }
      }
      else if (keys[key.toLowerCase()]) actions[keys[key.toLowerCase()]]();
      else done = false;
    }
    if (done) event.preventDefault();
  });
  document.addEventListener('click', function (event) {
    var button = event.target.closest('button');
    if (!button || !ready) return;
    var name = button.getAttribute('data-apv');
    if (name) actions[name]();
    else go(Number(button.getAttribute('data-apv-slide')), 0);
    /* A mouse click leaves Space and Enter to the deck. */
    if (event.detail > 0) button.blur();
  });
  length.addEventListener('input', function () { ${changed}typedLength = true; paintTime(); });

  function fit() {
    Object.keys(screens).forEach(function (name) {
      frames[name].style.transform = 'scale(' + screens[name].clientWidth / 1280 + ')';
    });
  }
  window.addEventListener('resize', fit);
  if (window.ResizeObserver) {
    var observer = new ResizeObserver(fit);
    observer.observe(screens.current);
    observer.observe(screens.next);
  }
  window.addEventListener('beforeunload', function (event) {
    /* Unsaved rehearsal timing cannot be made again. */
    if (unsaved) { event.preventDefault(); event.returnValue = ''; }
  });
  /* The audience is left playing, without this window's ink. A reload keeps the
     black screen; the audience window lifts it itself once this one is closed. */
  window.addEventListener('pagehide', function () { send({ type: 'clear' }); });

  function start() {
    var doc = frames.current.contentDocument;
    var sections = doc.querySelectorAll('.ak-doc > .ak-slide');
    var picker = q('[data-apv-picker]');
    slides = data.slides.map(function (slide, i) {
      var element = sections[i];
      var name = (element.getAttribute('aria-label') || '').replace(/^Slide \\d+ of \\d+(: )?/, '');
      var item = document.createElement('li'), pick = document.createElement('button');
      pick.type = 'button';
      pick.setAttribute('data-apv-slide', String(i));
      pick.appendChild(document.createElement('span')).textContent = String(i + 1);
      pick.appendChild(document.createElement('span')).textContent = name || 'Untitled';
      picker.appendChild(item).appendChild(pick);
      return { id: slide.id, notes: slide.notes, duration: slide.duration, section: slide.section, name: name, steps: Number(element.getAttribute('data-steps')) || 0, element: element, pick: pick };
    });
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (error) {}
    var found = saved ? slides.map(function (slide) { return slide.id; }).indexOf(saved.id) : -1;
    ready = true;
    root.classList.add('apv-ready');
    fit();
    go(Math.max(found, 0), found < 0 ? 0 : Number(saved.step) || 0);
    status.textContent = 'Press W to open the audience window, or S to show the slides on this screen.';
    last = nowUs();
    setInterval(function () { tick(); watch(); paintTime(); }, 200);
  }
  q('[data-apv-title]').textContent = data.title;
  var waiting = 2;
  Object.keys(frames).forEach(function (name) {
    frames[name].addEventListener('load', function () {
      if (!frames[name].contentWindow.akDeck) return;
      waiting -= 1;
      if (waiting === 0) start();
    });
    frames[name].srcdoc = deck.preview;
  });
${phone}}());`;
}
