/**
 * The review runtime: comments on selected text and on top-level sections,
 * decision answers, and the copied feedback text. Comment text is only ever
 * written with `textContent`, never parsed as markup.
 *
 * Written in the runtime's ES5 style: no arrow functions, no template literals.
 */

export const REVIEW_RUNTIME = `
function wireReview() {
  var panel = q('[data-ak-feedback]');
  var main = q('.ak-main');
  if (!panel || !main) return;
  var storeKey = 'ak-render-review:' + panel.getAttribute('data-ak-review-key');
  var store = { comments: [], general: '', decisions: {} };
  try {
    var saved = JSON.parse(window.localStorage.getItem(storeKey) || 'null');
    // Storage is user-controlled and may be stale or corrupted. Do not let
    // malformed saved feedback disable every review control on the page.
    if (saved && Array.isArray(saved.comments) && saved.comments.length <= 500 &&
        saved.comments.every(function (comment) {
          return comment && typeof comment.id === 'string' && typeof comment.where === 'string' &&
            typeof comment.quote === 'string' && typeof comment.anchor === 'string' &&
            typeof comment.text === 'string';
        }) && typeof saved.general === 'string' &&
        saved.decisions && typeof saved.decisions === 'object' && !Array.isArray(saved.decisions) &&
        Object.keys(saved.decisions).every(function (key) {
          var answer = saved.decisions[key];
          return answer && typeof answer.choice === 'string' && typeof answer.note === 'string';
        })) store = saved;
  } catch (error) {}
  var save = function () {
    try { window.localStorage.setItem(storeKey, JSON.stringify(store)); } catch (error) {}
  };
  var clean = function (text) { return String(text || '').replace(/\\s+/g, ' ').trim(); };
  var make = function (tag, className, text) {
    var el = doc.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  };
  var button = function (className, text, variant) {
    var el = make('button', 'ak-btn ' + className, text);
    el.type = 'button';
    if (variant) el.setAttribute('data-variant', variant);
    return el;
  };
  var ranges = [];
  var canHighlight = !!(window.CSS && CSS.highlights && typeof window.Highlight === 'function');
  var highlightRanges = function (name, list) {
    if (!canHighlight) return;
    var highlight = new window.Highlight();
    list.forEach(function (range) { highlight.add(range); });
    CSS.highlights.set(name, highlight);
  };
  var commentById = function (id) {
    return store.comments.filter(function (comment) { return comment.id === id; })[0] || null;
  };
  var rangeOf = function (comment) {
    var entry = ranges.filter(function (candidate) { return candidate.id === comment.id; })[0];
    return entry ? entry.range : null;
  };
  var paintHighlights = function () {
    highlightRanges('ak-review', store.comments.map(rangeOf).filter(Boolean));
  };
  // Finds a saved quote again after a reload, matching the whitespace-collapsed text.
  var findRange = function (el, quote) {
    var needle = String(quote || '').replace(/…$/, '');
    if (!el || needle === '') return null;
    var walker = doc.createTreeWalker(el, 4);
    var text = '';
    var map = [];
    var space = true;
    for (var node = walker.nextNode(); node; node = walker.nextNode()) {
      var value = node.nodeValue;
      for (var i = 0; i < value.length; i += 1) {
        if (/\\s/.test(value[i])) {
          if (space) continue;
          space = true;
          text += ' ';
        } else {
          space = false;
          text += value[i];
        }
        map.push([node, i]);
      }
    }
    var at = text.indexOf(needle);
    if (at === -1) return null;
    var last = map[at + needle.length - 1];
    var range = doc.createRange();
    range.setStart(map[at][0], map[at][1]);
    range.setEnd(last[0], last[1] + 1);
    return range;
  };
  var anchorOf = function (node) {
    var el = node.nodeType === 1 ? node : node.parentElement;
    var block = el ? el.closest('[data-ak-id]') : null;
    return block && main.contains(block) ? block.getAttribute('data-ak-id') : '';
  };
  store.comments.forEach(function (comment) {
    var range = comment.anchor ? findRange(byId(comment.anchor)[0], comment.quote) : null;
    if (range) ranges.push({ id: comment.id, range: range });
  });

  qa('[data-ak-decision] input, [data-ak-decision] textarea, [data-ak-feedback] textarea, [data-ak-feedback] button').forEach(function (el) {
    el.disabled = false;
  });
  root.setAttribute('data-ak-review-ready', '');

  var decisions = qa('[data-ak-decision]');
  var readDecision = function (fieldset) {
    var checked = q('input:checked', fieldset);
    return { choice: checked ? checked.value : '', note: q('[data-ak-decision-note]', fieldset).value };
  };
  decisions.forEach(function (fieldset) {
    var id = fieldset.getAttribute('data-ak-id');
    var answer = store.decisions[id];
    if (answer) {
      qa('input[type="radio"]', fieldset).forEach(function (radio) { radio.checked = radio.value === answer.choice; });
      q('[data-ak-decision-note]', fieldset).value = answer.note || '';
    }
    var remember = function () { store.decisions[id] = readDecision(fieldset); save(); };
    fieldset.addEventListener('change', remember, false);
    fieldset.addEventListener('input', remember, false);
    // A live preview that restores an answer syncs it without a DOM event (ak:sync does not bubble).
    qa('input, textarea', fieldset).forEach(function (field) { field.addEventListener('ak:sync', remember, false); });
  });

  var general = q('[data-ak-feedback-general]', panel);
  general.value = store.general || '';
  var rememberGeneral = function () { store.general = general.value; save(); };
  general.addEventListener('input', rememberGeneral, false);
  general.addEventListener('ak:sync', rememberGeneral, false);

  // Where a comment points: the top-level section, the block's own title, and code line numbers.
  var whereOf = function (range) {
    var start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    var parts = [];
    var section = start.closest('.ak-main > .ak-section');
    var sectionTitle = section ? q('.ak-section-head h2', section) : null;
    if (sectionTitle) parts.push(clean(sectionTitle.textContent));
    var block = start.closest('.ak-block:not(.ak-section), .ak-code');
    var blockTitle = block ? q('.ak-section-head :is(h2,h3), .ak-code-head .ak-label', block) : null;
    if (blockTitle && clean(blockTitle.textContent) !== parts[0]) parts.push(clean(blockTitle.textContent));
    var lineOf = function (node) {
      var el = node.nodeType === 1 ? node : node.parentElement;
      var line = el ? el.closest('.ak-line') : null;
      return line ? qa('.ak-line', line.parentElement).indexOf(line) + 1 : 0;
    };
    var first = lineOf(range.startContainer);
    var last = lineOf(range.endContainer);
    if (first) parts.push(last > first ? 'lines ' + first + '-' + last : 'line ' + first);
    return parts.join(' › ') || doc.title;
  };

  var editor = make('div', 'ak-review-editor');
  editor.setAttribute('role', 'dialog');
  editor.setAttribute('aria-label', 'Comment');
  editor.hidden = true;
  var editorWhere = make('p', 'ak-review-where');
  var editorQuote = make('blockquote', 'ak-review-quote');
  var editorLabel = make('label', '', 'Comment');
  var editorText = make('textarea');
  editorText.id = 'ak-review-editor-text';
  editorText.rows = 4;
  editorLabel.htmlFor = editorText.id;
  var editorSave = button('ak-review-save', 'Save', 'primary');
  var editorCancel = button('ak-review-cancel', 'Cancel', 'ghost');
  var editorActions = make('div', 'ak-review-editor-actions');
  editorActions.appendChild(editorSave);
  editorActions.appendChild(editorCancel);
  [editorWhere, editorQuote, editorLabel, editorText, editorActions].forEach(function (el) { editor.appendChild(el); });
  doc.body.appendChild(editor);
  var editing = null;
  var returnFocus = null;

  var place = function (el, rect) {
    var width = Math.min(380, doc.documentElement.clientWidth - 16);
    var left = Math.max(8, Math.min(rect.left + window.scrollX, window.scrollX + doc.documentElement.clientWidth - width - 8));
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(rect.bottom + window.scrollY + 8) + 'px';
  };
  var closeEditor = function () {
    editor.hidden = true;
    editing = null;
    if (returnFocus && returnFocus.focus) returnFocus.focus();
    returnFocus = null;
  };
  var openEditor = function (comment, rect, opener) {
    editing = comment;
    returnFocus = opener || null;
    editorWhere.textContent = comment.where;
    editorQuote.textContent = comment.quote;
    editorQuote.hidden = comment.quote === '';
    editorText.value = comment.text || '';
    editor.hidden = false;
    place(editor, rect);
    editorText.focus();
  };
  var saveEditor = function () {
    if (!editing) return;
    var text = editorText.value.trim();
    var existing = store.comments.filter(function (comment) { return comment.id === editing.id; })[0];
    if (text === '') {
      store.comments = store.comments.filter(function (comment) { return comment.id !== editing.id; });
    } else if (existing) {
      existing.text = text;
    } else {
      var range = editing.range;
      delete editing.range;
      editing.text = text;
      store.comments.push(editing);
      if (range) ranges.push({ id: editing.id, range: range });
    }
    var announced = text === '' ? 'Comment removed' : 'Comment saved';
    save();
    renderList();
    closeEditor();
    announce(announced);
  };
  editorSave.addEventListener('click', saveEditor, false);
  editorCancel.addEventListener('click', closeEditor, false);
  editor.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') { event.preventDefault(); closeEditor(); }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); saveEditor(); }
  }, false);
  var newComment = function (where, quote, range, anchor, id) {
    return {
      id: id || 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      where: where,
      quote: quote,
      anchor: anchor,
      text: '',
      range: range
    };
  };

  var floating = button('ak-review-float', 'Comment', 'primary');
  floating.hidden = true;
  doc.body.appendChild(floating);
  var pending = null;
  var readSelection = function () {
    var selection = window.getSelection ? window.getSelection() : null;
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    var range = selection.getRangeAt(0);
    var common = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    if (!common || !main.contains(common)) return null;
    if (common.closest('[data-ak-feedback], [data-ak-decision], input, textarea, select, button')) return null;
    var quote = clean(selection.toString());
    if (quote === '') return null;
    if (quote.length > 300) quote = quote.slice(0, 300) + '…';
    return { range: range.cloneRange(), quote: quote };
  };
  doc.addEventListener('selectionchange', function () {
    pending = readSelection();
    floating.hidden = pending === null;
    if (pending) place(floating, pending.range.getBoundingClientRect());
  }, false);
  // Keep the selection alive while the button is pressed.
  floating.addEventListener('mousedown', function (event) { event.preventDefault(); }, false);
  floating.addEventListener('click', function () {
    if (!pending) return;
    var rect = pending.range.getBoundingClientRect();
    var comment = newComment(whereOf(pending.range), pending.quote, pending.range, anchorOf(pending.range.startContainer));
    floating.hidden = true;
    openEditor(comment, rect, null);
  }, false);

  // Clicking commented text opens its comment again.
  main.addEventListener('click', function (event) {
    var selection = window.getSelection ? window.getSelection() : null;
    if (selection && !selection.isCollapsed) return;
    if (event.target.closest && event.target.closest('a, button, input, textarea, select, label')) return;
    store.comments.forEach(function (comment) {
      var range = rangeOf(comment);
      if (!range || !editor.hidden) return;
      var rects = range.getClientRects();
      for (var i = 0; i < rects.length; i += 1) {
        var rect = rects[i];
        if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) {
          openEditor(comment, range.getBoundingClientRect(), null);
          return;
        }
      }
    });
  }, false);

  var sectionButtons = {};
  var syncSectionButtons = function () {
    Object.keys(sectionButtons).forEach(function (sectionId) {
      var entry = sectionButtons[sectionId];
      var has = commentById('section:' + sectionId) !== null;
      entry.button.textContent = has ? 'Edit comment' : 'Comment';
      entry.button.setAttribute('aria-label', (has ? 'Edit comment on ' : 'Comment on ') + entry.title);
      if (has) entry.button.setAttribute('data-ak-has-comment', '');
      else entry.button.removeAttribute('data-ak-has-comment');
    });
  };
  qa('.ak-main > .ak-section > .ak-section-head').forEach(function (head) {
    var title = q('h2', head);
    var sectionId = head.parentElement.getAttribute('data-ak-id');
    if (!title || !sectionId) return;
    var add = make('button', 'ak-review-add', 'Comment');
    add.type = 'button';
    head.appendChild(add);
    sectionButtons[sectionId] = { button: add, title: clean(title.textContent) };
    add.addEventListener('click', function () {
      var comment = commentById('section:' + sectionId) || newComment(clean(title.textContent), '', null, sectionId, 'section:' + sectionId);
      openEditor(comment, add.getBoundingClientRect(), add);
    }, false);
  });

  var flashTimer = 0;
  var goTo = function (comment) {
    var range = rangeOf(comment);
    var el = comment.anchor ? byId(comment.anchor)[0] : null;
    var start = range ? range.startContainer : el;
    if (!start) return;
    if (start.nodeType !== 1) start = start.parentElement;
    start.scrollIntoView({ behavior: motionAllowed() ? 'smooth' : 'auto', block: 'center' });
    window.clearTimeout(flashTimer);
    qa('[data-ak-review-flash]').forEach(function (other) { other.removeAttribute('data-ak-review-flash'); });
    if (range) highlightRanges('ak-review-focus', [range]);
    else el.setAttribute('data-ak-review-flash', '');
    flashTimer = window.setTimeout(function () {
      highlightRanges('ak-review-focus', []);
      if (el) el.removeAttribute('data-ak-review-flash');
    }, 1600);
    var section = sectionButtons[comment.anchor];
    if (section && !range) {
      section.button.focus({ preventScroll: true });
    } else if (el) {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
    }
  };

  var list = q('[data-ak-feedback-list]', panel);
  var bar = make('div', 'ak-review-bar');
  var barButton = button('ak-review-bar-button', '', '');
  bar.appendChild(barButton);
  doc.body.appendChild(bar);
  if ('IntersectionObserver' in window) {
    new window.IntersectionObserver(function (entries) {
      bar.hidden = entries[0].isIntersecting;
    }).observe(panel);
  }
  barButton.addEventListener('click', function () {
    panel.scrollIntoView({ behavior: motionAllowed() ? 'smooth' : 'auto', block: 'start' });
    var copyButton = q('[data-ak-feedback-copy]', panel);
    if (copyButton) copyButton.focus({ preventScroll: true });
  }, false);

  var renderList = function () {
    list.textContent = '';
    store.comments.forEach(function (comment) {
      var item = make('li', 'ak-feedback-item');
      var jump = make('button', 'ak-review-where ak-review-jump', comment.where);
      jump.type = 'button';
      jump.setAttribute('aria-label', 'Go to ' + comment.where);
      jump.disabled = !comment.anchor;
      jump.addEventListener('click', function () { goTo(comment); }, false);
      item.appendChild(jump);
      if (comment.quote) item.appendChild(make('blockquote', 'ak-review-quote', comment.quote));
      item.appendChild(make('p', 'ak-feedback-text', comment.text));
      var actions = make('div', 'ak-feedback-item-actions');
      var edit = button('ak-feedback-edit', 'Edit', 'ghost');
      var remove = button('ak-feedback-remove', 'Remove', 'ghost');
      edit.addEventListener('click', function () { openEditor(comment, edit.getBoundingClientRect(), edit); }, false);
      remove.addEventListener('click', function () {
        store.comments = store.comments.filter(function (other) { return other.id !== comment.id; });
        save();
        renderList();
        announce('Comment removed');
      }, false);
      actions.appendChild(edit);
      actions.appendChild(remove);
      item.appendChild(actions);
      list.appendChild(item);
    });
    list.hidden = store.comments.length === 0;
    var count = store.comments.length;
    barButton.textContent = count === 0 ? 'Select text to comment' : count + (count === 1 ? ' comment' : ' comments') + ' · Review';
    paintHighlights();
    syncSectionButtons();
  };

  var indent = function (text) { return String(text).replace(/\\n/g, '\\n   '); };
  var buildFeedback = function () {
    var lines = ['Feedback on "' + doc.title + '"', ''];
    if (decisions.length > 0) {
      lines.push('## Decisions');
      decisions.forEach(function (fieldset, index) {
        var checked = q('input:checked', fieldset);
        var answer = checked ? checked.value + (checked.hasAttribute('data-ak-recommended') ? ' (the recommended option)' : '') : 'no answer';
        lines.push((index + 1) + '. ' + clean(q('legend', fieldset).textContent));
        lines.push('   Answer: ' + answer);
        var note = q('[data-ak-decision-note]', fieldset).value.trim();
        if (note) lines.push('   Note: ' + indent(note));
      });
      lines.push('');
    }
    if (store.comments.length > 0) {
      lines.push('## Comments');
      store.comments.forEach(function (comment, index) {
        lines.push((index + 1) + '. On "' + comment.where + '"');
        if (comment.quote) lines.push('   > ' + comment.quote);
        lines.push('   ' + indent(comment.text));
      });
      lines.push('');
    }
    var notes = general.value.trim();
    if (notes) lines.push('## General notes', notes, '');
    if (decisions.length === 0 && store.comments.length === 0 && !notes) lines.push('No comments.');
    return lines.join('\\n').trim() + '\\n';
  };
  var copy = q('[data-ak-feedback-copy]', panel);
  copy.addEventListener('click', function () { copyText(buildFeedback(), copy); }, false);

  var clear = q('[data-ak-feedback-clear]', panel);
  var armed = 0;
  clear.addEventListener('click', function () {
    if (!armed) {
      clear.textContent = 'Click again to clear';
      armed = window.setTimeout(function () { armed = 0; clear.textContent = 'Clear'; }, 3000);
      return;
    }
    window.clearTimeout(armed);
    armed = 0;
    clear.textContent = 'Clear';
    store = { comments: [], general: '', decisions: {} };
    ranges = [];
    general.value = '';
    decisions.forEach(function (fieldset) {
      qa('input[type="radio"]', fieldset).forEach(function (radio) { radio.checked = radio.hasAttribute('data-ak-recommended'); });
      q('[data-ak-decision-note]', fieldset).value = '';
    });
    try { window.localStorage.removeItem(storeKey); } catch (error) {}
    renderList();
    announce('Feedback cleared');
  }, false);

  renderList();
}`;
