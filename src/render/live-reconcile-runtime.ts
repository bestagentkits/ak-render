/**
 * The in-place update half of a live preview frame (#104, epic #101), emitted
 * only into frames compiled with `RenderOptions.livePreview`.
 *
 * The frame never fetches anything (its CSP keeps `connect-src` as the page
 * declares it). The trusted preview shell, its parent, posts each new revision
 * as compiler output: the keyed top-level blocks (`live-frame.ts`), the icon
 * sprite, the outline and the asset manifest. The frame:
 *
 * - accepts a message only from its parent window, and only with the manifest
 *   it was loaded with; any other manifest means other assets, so it refuses
 *   and the shell loads the whole frame instead;
 * - parses every new block before touching the page, then applies removals,
 *   replacements, insertions and moves in one task, so the reader never sees a
 *   half-applied revision;
 * - keeps the reader's place: the first block in view stays where it was, focus
 *   and edited fields carry into a replaced block, open disclosures, selected
 *   tabs and slides stay selected, and a playing video whose source is
 *   unchanged keeps its element and so its playback;
 * - mounts the widgets of new blocks on their own subtree (`liveScope` limits
 *   the page's wiring queries to it) and releases those of removed ones, 3D
 *   scenes included, so repeated updates never stack listeners or contexts;
 * - hands new and changed blocks to the live choreography, and rolls a changed
 *   figure from its old value to its new one when motion is allowed (the text
 *   for assistive technology is the new value throughout);
 * - brings what reads a carried or restored field in line with its value
 *   (slider output, before/after split, search and table filters, controls,
 *   state bindings) by calling their sync code directly: no DOM event is sent,
 *   and an author binding runs only when it derives from the value
 *   (`set-value`, `filter`), never one that acts (`next`, `toggle`,
 *   `open-url`, `copy`, `download`, `theme`, ...), so a revision changes
 *   nothing the reader did not;
 * - re-applies, per list, the search the reader typed in last when the
 *   revision replaced that list, and keeps the caret and selection of the field
 *   being typed in;
 * - reports the reader's view (first block in view, focus and caret, edited
 *   fields, open disclosures, selected tabs and slides per block, the last
 *   search per list) to the shell, which hands it to the next frame when it
 *   must load one.
 *
 * Without JavaScript none of this exists and the frame is the compiled page.
 */

/** ES5-style runtime part; needs `liveMotion` (live-motion-runtime.ts). */
export const LIVE_RECONCILE_RUNTIME = `
var LIVE_FIGURES = '.ak-stat dd, .ak-kpi-value, [data-ak-count]:not(ul):not(ol)';
var LIVE_FIELDS = 'input, select, textarea';
var LIVE_FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';
var livePost = function () {};
// List id -> the search field the reader typed in last for that list.
var liveSearched = {};
function liveMain() { return doc.getElementById('ak-main-content'); }
function liveTop() {
  var main = liveMain();
  if (!main) return [];
  return Array.prototype.slice.call(main.children).filter(function (el) { return el.hasAttribute('data-ak-live-key'); });
}
// The page may scroll smoothly; keeping the reader's place must not.
function liveScroll(top, absolute) {
  var options = { top: top, left: 0, behavior: 'instant' };
  try {
    if (absolute) window.scrollTo(options); else window.scrollBy(options);
  } catch (error) {
    if (absolute) window.scrollTo(0, top); else window.scrollBy(0, top);
  }
}
function liveIndex(list, el) { return Array.prototype.indexOf.call(list, el); }
// A block's own element counts: a tab set or a carousel is often the block itself.
function liveAll(sel, ctx) {
  var list = Array.prototype.slice.call(ctx.querySelectorAll(sel));
  if (ctx.matches && ctx.matches(sel)) list.unshift(ctx);
  return list;
}
function liveParseFigure(text) {
  var match = /^([^\\d-]*)(-?)(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d+)?([^\\d]*)$/.exec(String(text).trim());
  if (!match) return null;
  return {
    prefix: match[1], suffix: match[5], grouped: match[3].indexOf(',') !== -1,
    places: match[4] ? match[4].length - 1 : 0,
    value: parseFloat(match[2] + match[3].replace(/,/g, '') + (match[4] || ''))
  };
}
// The old value rolls to the new one in a hidden layer; the real text, which
// assistive technology, copy and print read, is the new value from the start.
function liveRoll(el, fromText) {
  if (el.children.length || !motionAllowed()) return;
  var to = liveParseFigure(el.textContent);
  var from = liveParseFigure(fromText);
  if (!to || !from || to.prefix !== from.prefix || to.suffix !== from.suffix || to.value === from.value) return;
  var text = el.textContent;
  var format = function (value) {
    var fixed = Math.abs(value).toFixed(to.places);
    if (to.grouped) {
      var parts = fixed.split('.');
      parts[0] = parts[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',');
      fixed = parts.join('.');
    }
    return to.prefix + (value < 0 ? '-' : '') + fixed + to.suffix;
  };
  var real = doc.createElement('span');
  real.className = 'ak-sr';
  real.textContent = text;
  var shown = doc.createElement('span');
  shown.setAttribute('aria-hidden', 'true');
  shown.textContent = format(from.value);
  el.textContent = '';
  el.appendChild(real);
  el.appendChild(shown);
  var settled = false;
  var settle = function () {
    if (settled) return;
    settled = true;
    el.textContent = text;
    window.removeEventListener('beforeprint', settle);
    doc.removeEventListener('visibilitychange', settle);
  };
  window.addEventListener('beforeprint', settle);
  doc.addEventListener('visibilitychange', settle);
  var began = null;
  var step = function (now) {
    if (settled) return;
    if (began === null) began = now;
    var progress = Math.min((now - began) / 900, 1);
    if (progress >= 1 || !motionAllowed()) { settle(); return; }
    shown.textContent = format(from.value + (to.value - from.value) * (1 - Math.pow(1 - progress, 3)));
    window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}
// Widgets of one new subtree: the page's own wiring, scoped by liveScope.
function liveMount(el) {
  liveScope = el;
  try {
    if (typeof wireTabs === 'function') wireTabs();
    if (typeof wireCarousels === 'function') wireCarousels();
    if (typeof wireSliders === 'function') wireSliders();
    if (typeof wireFilters === 'function') wireFilters();
    if (typeof wireBeforeAfter === 'function') wireBeforeAfter();
  } finally {
    liveScope = null;
  }
  if (window.akRender3d && liveAll('[data-ak-3d]', el).length) window.akRender3d.mountAll();
}
// What a replaced block carries over from the one it replaces.
// The caret and selection of a text field; null where the type has none.
function liveSelection(el) {
  try {
    if (el && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
      return { start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection || 'none' };
    }
  } catch (error) { /* a type without selection */ }
  return null;
}
// Put the caret back, clamped to the field's current value.
function liveSelect(el, saved) {
  if (!el || !saved || typeof saved !== 'object' || typeof el.setSelectionRange !== 'function') return;
  var length = String(el.value || '').length;
  var clamp = function (value) { return typeof value === 'number' && isFinite(value) ? Math.min(Math.max(Math.floor(value), 0), length) : length; };
  var start = clamp(saved.start);
  var end = Math.max(clamp(saved.end), start);
  var direction = saved.direction === 'forward' || saved.direction === 'backward' ? saved.direction : 'none';
  try { el.setSelectionRange(start, end, direction); } catch (error) { /* a type without selection */ }
}
// The search the reader typed in last for a list, while it is on the page.
function liveLastSearch(listId) {
  var last = Object.prototype.hasOwnProperty.call(liveSearched, listId) ? liveSearched[listId] : null;
  return last && doc.contains(last) ? last : null;
}
function liveCapture(old) {
  var fields = liveAll(LIVE_FIELDS, old);
  var active = doc.activeElement && old.contains(doc.activeElement) ? doc.activeElement : null;
  var focus = active ? liveIndex(liveAll(LIVE_FOCUSABLE, old), active) : -1;
  var searched = [];
  Object.keys(liveSearched).forEach(function (listId) {
    var index = liveIndex(fields, liveSearched[listId]);
    if (index >= 0) searched.push({ list: listId, index: index });
  });
  return {
    fields: fields.map(function (field) {
      var edited = field.type === 'checkbox' || field.type === 'radio' ? field.checked !== field.defaultChecked : field.tagName === 'SELECT' ? false : field.value !== field.defaultValue;
      if (field.tagName === 'SELECT') {
        for (var i = 0; i < field.options.length; i += 1) if (field.options[i].selected !== field.options[i].defaultSelected) edited = true;
      }
      return { tag: field.tagName, type: field.type, name: field.name, edited: edited, value: field.value, checked: field.checked };
    }),
    open: liveAll('details', old).map(function (details) { return details.open; }),
    tabs: liveAll('[data-ak-tabs]', old).map(function (tabs) {
      return liveIndex(liveAll('[role="tab"]', tabs).filter(function (tab) { return tab.closest('[data-ak-tabs]') === tabs; }).map(function (tab) { return tab.getAttribute('aria-selected'); }), 'true');
    }),
    slides: liveAll('[data-ak-carousel-root]', old).map(function (carousel) {
      return liveIndex(liveAll('[data-ak-slide]', carousel).filter(function (slide) { return slide.closest('[data-ak-carousel-root]') === carousel; }).map(function (slide) { return slide.hidden; }), false);
    }),
    media: liveAll('video, audio', old),
    figures: liveAll(LIVE_FIGURES, old).map(function (figure) { return figure.textContent; }),
    focus: focus,
    selection: active ? liveSelection(active) : null,
    searched: searched
  };
}
function liveSource(media) {
  var source = media.getAttribute('src') ? media : q('source[src]', media);
  return source ? source.getAttribute('src') : '';
}
// Returns the fields that took the reader's value with that value, to sync once mounted.
function liveCarry(state, next) {
  var carried = [];
  liveAll(LIVE_FIELDS, next).forEach(function (field, index) {
    var old = state.fields[index];
    // A reader's edit is never overwritten by a new revision of the same field.
    if (!old || !old.edited || old.tag !== field.tagName || old.type !== field.type || old.name !== field.name) return;
    if (field.type === 'checkbox' || field.type === 'radio') field.checked = old.checked;
    else field.value = old.value;
    carried.push({ field: field, value: old.value, checked: old.checked });
  });
  // The reader's last search for a list is the same field in the new block.
  var fields = liveAll(LIVE_FIELDS, next);
  state.searched.forEach(function (saved) {
    var field = fields[saved.index];
    if (field && field.getAttribute('data-ak-search') === saved.list) liveSearched[saved.list] = field;
  });
  // A playing or started video with the same source keeps its element.
  liveAll('video, audio', next).forEach(function (media, index) {
    var old = state.media[index];
    if (!old || liveSource(old) === '' || liveSource(old) !== liveSource(media)) return;
    if (old.paused && old.currentTime === 0) return;
    media.parentNode.replaceChild(old, media);
  });
  return carried;
}
// Open disclosures, the selected tab and the shown slide of one block, by
// position; the block must already be wired.
function liveWidgets(state, block) {
  var open = Array.isArray(state.open) ? state.open : [];
  var tabs = Array.isArray(state.tabs) ? state.tabs : [];
  var slides = Array.isArray(state.slides) ? state.slides : [];
  liveAll('details', block).forEach(function (details, index) {
    if (index < open.length && typeof open[index] === 'boolean') details.open = open[index];
  });
  liveAll('[data-ak-tabs]', block).forEach(function (set, index) {
    var selected = tabs[index];
    if (typeof activateTab === 'function' && typeof selected === 'number' && selected > 0) activateTab(set, selected, false, null, false);
  });
  liveAll('[data-ak-carousel-root]', block).forEach(function (carousel, index) {
    var shown = slides[index];
    if (typeof showSlide === 'function' && typeof shown === 'number' && shown > 0) showSlide(carousel, shown, null, false);
  });
}
// An author binding of a field's event, run only where it derives from the
// value: the walk is the page's \`fire\`, but an action that acts (next,
// toggle, open-url, copy, download, theme, ...) or that the reader's own view
// already carries (select-tab, expand, collapse) never runs during a sync.
var LIVE_SYNC_ACTIONS = { 'set-value': true, filter: true };
function liveFire(source, eventName, detail) {
  if (typeof run !== 'function') return;
  var target = source;
  while (target && target !== doc.documentElement) {
    var bindings = readJson(target, 'data-ak-on-' + eventName);
    if (bindings.length) {
      bindings.forEach(function (binding) {
        if (binding && Object.prototype.hasOwnProperty.call(LIVE_SYNC_ACTIONS, binding.action)) run(binding, source, detail);
      });
      return;
    }
    if (target.hasAttribute('data-ak-id')) return;
    target = target.parentElement;
  }
}
// A core search applies when it is the reader's last one for its list, or
// when the reader has typed in none of that list's searches.
function liveSearchWins(input) {
  var last = liveLastSearch(input.getAttribute('data-ak-search'));
  return !last || last === input;
}
// A restored or carried value reaches what depends on it (slider output,
// before/after split, search and table filters, controls and filter bars,
// state bindings) through their own sync code, never through a DOM event: an
// event would run the author's actions again on every revision.
function liveNotify(fields) {
  fields.forEach(function (field) {
    var value = field.value;
    if (field.hasAttribute('data-ak-slider')) {
      var output = q('[data-ak-slider-output]', field.closest('.ak-slider') || doc);
      if (output) output.textContent = value;
      liveFire(field, 'change', { value: value });
    }
    var split = field.classList.contains('ak-ba-range') ? field.closest('[data-ak-before-after]') : null;
    var stage = split ? q('.ak-ba-stage', split) : null;
    if (stage) stage.style.setProperty('--ak-split', value + '%');
    var list = field.getAttribute('data-ak-search');
    if (list && typeof applyFilter === 'function' && liveSearchWins(field)) {
      applyFilter(byId(list), value, field.getAttribute('data-ak-match') || 'text');
      liveFire(field, 'filter', { query: value });
    }
    var table = field.hasAttribute('data-ak-dt-search') ? field.closest('[data-ak-data-table]') : null;
    if (table && typeof searchDataTable === 'function' && q('table', table)) searchDataTable(table, q('table', table), value, false);
    var control = field.closest('[data-ak-control]');
    if (control && typeof readControl === 'function') {
      var read = readControl(control);
      var path = control.getAttribute('data-ak-bind');
      if (path) setPath(path, read);
      liveFire(control, 'change', { value: read });
    }
    // A filter bar re-reads every one of its fields.
    if (typeof controlSyncHooks !== 'undefined') controlSyncHooks.forEach(function (hook) { hook(field); });
    // A widget that listens to its own field (a 3D scene's slider, a review
    // answer, a diagram search) takes the value through its ak:sync hook:
    // the event does not bubble, so no delegated listener and no author
    // binding sees it.
    liveSync(field);
  });
}
function liveSync(field) {
  var event;
  try { event = new CustomEvent('ak:sync', { bubbles: false, cancelable: false }); } catch (error) { return; }
  field.dispatchEvent(event);
}
// A search in an untouched block filters a list the revision replaced or
// inserted: the new list takes the reader's query too, from the search the
// reader typed in last when several filter it.
function liveRefilter(added) {
  if (typeof applyFilter !== 'function' || !added.length) return;
  var inside = function (el) { return added.some(function (block) { return block.contains(el); }); };
  var done = {};
  qa('[data-ak-search]').forEach(function (input) {
    var listId = input.getAttribute('data-ak-search');
    if (!listId || done[listId] || inside(input) || !liveSearchWins(input)) return;
    var last = liveLastSearch(listId) === input;
    if (!last && String(input.value).trim() === '') return;
    var lists = byId(listId);
    if (!lists.some(inside)) return;
    applyFilter(lists, input.value, input.getAttribute('data-ak-match') || 'text');
    if (last) done[listId] = true;
  });
}
function liveRestoreWidgets(state, next, carried) {
  liveWidgets(state, next);
  // A widget that mounted after the carry (a 3D scene sets its own controls
  // from its defaults) takes the reader's value back before the sync.
  liveNotify(carried.map(function (entry) {
    var field = entry.field;
    if (field.type === 'checkbox' || field.type === 'radio') field.checked = entry.checked;
    else if (field.value !== entry.value) field.value = entry.value;
    return field;
  }));
  if (state.focus >= 0) {
    var target = liveAll(LIVE_FOCUSABLE, next)[state.focus];
    if (target && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
      liveSelect(target, state.selection);
    }
  }
  liveAll(LIVE_FIGURES, next).slice(0, LIVE_LIMITS.figures).forEach(function (figure, index) {
    if (index < state.figures.length) liveRoll(figure, state.figures[index]);
  });
}
// The reader's place: the first block whose bottom is below the top edge.
function liveAnchor() {
  var top = liveTop();
  for (var i = 0; i < top.length; i += 1) {
    var box = top[i].getBoundingClientRect();
    if (box.bottom > 0) return { key: top[i].getAttribute('data-ak-live-key'), offset: box.top };
  }
  return null;
}
function liveKeep(anchor) {
  if (!anchor || (window.scrollY || 0) <= 0) return;
  var el = liveTop().filter(function (node) { return node.getAttribute('data-ak-live-key') === anchor.key; })[0];
  if (!el) return;
  var delta = el.getBoundingClientRect().top - anchor.offset;
  if (delta) liveScroll(delta, false);
}
function liveView() {
  var anchor = liveAnchor();
  var focus = null;
  var active = doc.activeElement;
  var fields = [];
  var widgets = [];
  var searched = [];
  liveTop().forEach(function (block) {
    var key = block.getAttribute('data-ak-live-key');
    var state = liveCapture(block);
    if (active && block.contains(active)) focus = { key: key, index: liveIndex(liveAll(LIVE_FOCUSABLE, block), active), selection: state.selection };
    state.searched.forEach(function (saved) {
      if (searched.length < 20) searched.push({ key: key, list: saved.list, index: saved.index });
    });
    state.fields.forEach(function (field, index) {
      if (field.edited && fields.length < 50) fields.push({ key: key, index: index, tag: field.tag, type: field.type, name: field.name, value: String(field.value).slice(0, 2000), checked: field.checked });
    });
    if ((state.open.length || state.tabs.length || state.slides.length) && widgets.length < 100) {
      widgets.push({ key: key, open: state.open.slice(0, 50), tabs: state.tabs.slice(0, 20), slides: state.slides.slice(0, 20) });
    }
  });
  return { anchor: anchor, top: window.scrollY || 0, focus: focus, fields: fields, widgets: widgets, searched: searched };
}
// A fresh frame takes the previous frame's view, so a reload is not a reset.
function liveRestore(view) {
  if (!view || typeof view !== 'object') return;
  var byKey = {};
  liveTop().forEach(function (block) { byKey[block.getAttribute('data-ak-live-key')] = block; });
  if (Array.isArray(view.widgets)) view.widgets.forEach(function (saved) {
    var block = saved && byKey[saved.key];
    if (block) liveWidgets(saved, block);
  });
  if (Array.isArray(view.searched)) view.searched.forEach(function (saved) {
    var block = saved && byKey[saved.key];
    var field = block && typeof saved.index === 'number' ? liveAll(LIVE_FIELDS, block)[saved.index] : null;
    if (field && typeof saved.list === 'string' && field.getAttribute('data-ak-search') === saved.list) liveSearched[saved.list] = field;
  });
  var restored = [];
  if (Array.isArray(view.fields)) view.fields.forEach(function (saved) {
    var block = saved && byKey[saved.key];
    var field = block ? liveAll(LIVE_FIELDS, block)[saved.index] : null;
    if (!field || field.tagName !== saved.tag || field.type !== saved.type || field.name !== saved.name) return;
    if (field.type === 'checkbox' || field.type === 'radio') field.checked = saved.checked === true;
    else field.value = String(saved.value);
    restored.push(field);
  });
  liveNotify(restored);
  var anchor = view.anchor;
  var el = anchor && byKey[anchor.key];
  if (el) liveScroll(el.getBoundingClientRect().top - Number(anchor.offset || 0), false);
  else if (typeof view.top === 'number') liveScroll(view.top, true);
  var focus = view.focus && byKey[view.focus.key];
  var target = focus ? liveAll(LIVE_FOCUSABLE, focus)[view.focus.index] : null;
  if (target && typeof target.focus === 'function') {
    target.focus({ preventScroll: true });
    liveSelect(target, view.focus.selection);
  }
}
function liveRegion(selector, html, after) {
  var current = q(selector);
  var next = null;
  if (html) {
    var holder = doc.createElement('template');
    holder.innerHTML = html;
    next = holder.content.firstElementChild;
  }
  if (current && next) current.parentNode.replaceChild(next, current);
  else if (current) current.parentNode.removeChild(current);
  else if (next && after) after.parentNode.insertBefore(next, after.nextSibling);
  return next;
}
// Apply one revision. Returns '' on success or the reason it was refused.
function liveApply(patch) {
  var main = liveMain();
  if (!main || !patch || !Array.isArray(patch.order) || !patch.blocks || typeof patch.blocks !== 'object') return 'shape';
  if (patch.manifest !== root.getAttribute('data-ak-live-manifest')) return 'manifest';
  var held = {};
  liveTop().forEach(function (el) { held[el.getAttribute('data-ak-live-key')] = el; });
  // Parse everything first: a revision applies whole or not at all.
  var holder = doc.createElement('template');
  var fresh = {};
  for (var i = 0; i < patch.order.length; i += 1) {
    var key = patch.order[i];
    var block = Object.prototype.hasOwnProperty.call(patch.blocks, key) ? patch.blocks[key] : null;
    if (!block || typeof key !== 'string' || typeof block.hash !== 'string') return 'shape';
    var old = held[key];
    if (old && old.getAttribute('data-ak-live-hash') === block.hash) continue;
    if (typeof block.html !== 'string') return 'missing';
    holder.innerHTML = block.html;
    var node = holder.content.firstElementChild;
    if (!node || holder.content.children.length !== 1 || node.getAttribute('data-ak-live-key') !== key) return 'shape';
    fresh[key] = node;
  }
  var anchor = liveAnchor();
  var wanted = {};
  patch.order.forEach(function (key) { wanted[key] = true; });
  var removed = [];
  var replaced = [];
  // Markers between blocks name IR ids; moves would orphan them.
  Array.prototype.slice.call(main.childNodes).forEach(function (node) {
    if (node.nodeType === 8 && /^ ak:/.test(node.data)) main.removeChild(node);
  });
  Object.keys(held).forEach(function (key) {
    if (wanted[key]) return;
    removed.push(held[key]);
    liveMotion.drop(held[key]);
    main.removeChild(held[key]);
  });
  Object.keys(fresh).forEach(function (key) {
    var old = held[key];
    if (!old) return;
    var state = liveCapture(old);
    liveMotion.drop(old);
    old.parentNode.replaceChild(fresh[key], old);
    replaced.push({ el: fresh[key], state: state, carried: liveCarry(state, fresh[key]) });
  });
  // Order: the list starts after any element the page frame owns (the h1).
  var cursor = null;
  patch.order.forEach(function (key) {
    var el = fresh[key] || held[key];
    var expected = cursor ? cursor.nextElementSibling : liveTop()[0] || null;
    if (expected !== el) {
      if (cursor) main.insertBefore(el, cursor.nextSibling);
      else if (expected) main.insertBefore(el, expected);
      else main.appendChild(el);
    }
    cursor = el;
  });
  var shell = q('.ak-shell');
  // The title heads the list while no block does.
  var heading = main.querySelector(':scope > .ak-page-title');
  if (heading) main.removeChild(heading);
  if (patch.title) main.insertAdjacentHTML('afterbegin', patch.title);
  liveRegion('.ak-icon-sprite', patch.sprite, main);
  if (typeof patch.outline === 'string') {
    var nav = liveRegion('.ak-toc', patch.outline, main);
    if (nav && typeof wireOutline === 'function') wireOutline();
  }
  // Effects run only after the commit: release, mount, sync, keep the place.
  if (removed.length || replaced.length) {
    if (window.akRender3d && typeof window.akRender3d.unmountDetached === 'function') window.akRender3d.unmountDetached();
  }
  var added = [];
  Object.keys(fresh).forEach(function (key) {
    added.push(fresh[key]);
    if (fresh[key].getAttribute('data-ak-live-life') === 'mount') liveMount(fresh[key]);
  });
  replaced.forEach(function (entry) { liveRestoreWidgets(entry.state, entry.el, entry.carried); });
  syncBindings();
  liveRefilter(added);
  liveKeep(anchor);
  liveMotion.play(added);
  // New and replaced media take the writer's last report and their own loading state.
  if (typeof liveMediaScan === 'function') liveMediaScan();
  if (shell) shell.setAttribute('data-ak-live-revision', String(patch.revision));
  return '';
}
function wireLiveReconcile() {
  if (window.parent === window) return;
  var parent = window.parent;
  livePost = function (message) { message.ak = 'live-frame'; parent.postMessage(message, '*'); };
  // The reader's own typing names the search that decides a list.
  doc.addEventListener('input', function (event) {
    var field = event.target;
    var listId = field && field.getAttribute ? field.getAttribute('data-ak-search') : null;
    if (listId && event.isTrusted !== false) liveSearched[listId] = field;
  }, true);
  var ready = function () {
    livePost({
      type: 'ready',
      manifest: root.getAttribute('data-ak-live-manifest'),
      blocks: liveTop().map(function (el) {
        return { key: el.getAttribute('data-ak-live-key'), hash: el.getAttribute('data-ak-live-hash'), life: el.getAttribute('data-ak-live-life') };
      }),
      // The words a media block's announcement reads (its alt or description), never its key.
      labels: typeof liveMediaLabels === 'function' ? liveMediaLabels() : {}
    });
  };
  window.addEventListener('message', function (event) {
    // Only the shell that embeds this frame speaks to it.
    if (event.source !== parent || !event.data || event.data.ak !== 'live-shell') return;
    var data = event.data;
    if (data.type === 'restore') { liveRestore(data.view); livePost({ type: 'restored' }); return; }
    if (data.type === 'view') { livePost({ type: 'view', view: liveView() }); return; }
    if (data.type !== 'patch') return;
    var reason;
    try { reason = liveApply(data.patch); } catch (error) { reason = 'error'; }
    // The frame's new holdings first, so the shell plans its next patch on them.
    if (reason === '') ready();
    livePost({ type: 'applied', revision: data.patch && data.patch.revision, ok: reason === '', reason: reason });
  }, false);
  ready();
}`;

/**
 * The scoped query helper a live frame uses instead of the page's own: while
 * `liveScope` is set (a mount of one inserted block), a query without a context
 * looks only inside that block, the block itself included.
 */
export const LIVE_SCOPED_QA = `var liveScope = null;
function qa(sel, ctx) {
  var base = ctx || liveScope || doc;
  var list = Array.prototype.slice.call(base.querySelectorAll(sel));
  if (!ctx && liveScope && liveScope.matches && liveScope.matches(sel)) list.unshift(liveScope);
  return list;
}`;
