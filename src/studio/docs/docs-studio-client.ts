/**
 * The Docs Studio app script: the document list, the framed editor and its
 * save channel, history and export. It holds no document logic of its own;
 * every read and write goes through the server to the file store.
 */

export const DOCS_STUDIO_JS = `(function () {
'use strict';
var $ = function (id) { return document.getElementById(id); };
var session = location.pathname.split('/')[2];
var current = null;
var frame = null;
var docs = [];
var toastTimer = 0;

function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(label, onClick, className) {
  var node = el('button', 'btn' + (className ? ' ' + className : ''), label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}
function api(path, body) {
  var init = body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ak-docs': session },
    body: JSON.stringify(body)
  };
  return fetch(path, init).then(function (response) {
    return response.json().then(function (value) {
      if (!response.ok) throw new Error(value.message || 'request failed');
      return value;
    });
  }, function () { throw new Error('Studio is not running any more'); });
}
function toast(text, action) {
  var node = $('toast');
  node.textContent = text;
  if (action) node.append(action);
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { node.hidden = true; }, action ? 12000 : 5000);
}
function fail(error) { toast(error.message); }
function when(iso) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
function ask(title, text, yes) {
  var dialog = $('confirm-dialog');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = yes;
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise(function (resolve) {
    dialog.addEventListener('close', function () { resolve(dialog.returnValue === 'yes'); }, { once: true });
  });
}
function editor() {
  try { return frame && frame.contentWindow.akEditor; } catch (error) { return null; }
}
function dirty() {
  var api_ = editor();
  return !!(api_ && api_.status().dirty);
}

function statusLabel(status) {
  return { untracked: 'not opened yet', changed: 'changed outside', invalid: 'needs a fix', missing: 'file missing' }[status];
}
function renderList() {
  var list = $('docs');
  var focused = document.activeElement && document.activeElement.dataset.id;
  list.replaceChildren();
  docs.forEach(function (info) {
    var item = el('li');
    var node = el('button', 'doc');
    node.type = 'button';
    node.dataset.id = info.id;
    if (current && current.id === info.id) node.setAttribute('aria-current', 'true');
    node.append(el('b', '', info.title), el('span', 'eyebrow', info.path));
    var label = statusLabel(info.status);
    if (label) node.append(el('span', 'pill', label));
    node.addEventListener('click', function () { open(info.id); });
    item.append(node);
    list.append(item);
    if (focused === info.id) node.focus();
  });
  var none = $('no-docs');
  none.hidden = docs.length > 0;
  none.textContent = $('q').value ? 'Nothing matches that search.' : 'No documents in this folder yet.';
}
function refreshList() {
  return api('api/documents?q=' + encodeURIComponent($('q').value)).then(function (value) {
    docs = value.documents;
    $('root').textContent = value.root;
    $('root').title = value.root;
    renderList();
  }).catch(fail);
}

function setHead(info) {
  $('title').textContent = info.title;
  $('path').textContent = info.path;
  ['history-toggle', 'export', 'rename'].forEach(function (id) { $(id).disabled = false; });
}
// The chosen scheme for a framed page: a view setting, never saved into the
// document or into the page's own stored preference.
function paint(node) {
  var scheme = document.documentElement.dataset.theme;
  var page = node && node.contentDocument;
  if (!scheme || !page || !page.documentElement) return;
  page.documentElement.setAttribute('data-theme', scheme);
  page.querySelectorAll('[data-ak-theme-toggle]').forEach(function (toggle) {
    toggle.setAttribute('aria-pressed', String(scheme === 'dark'));
    toggle.textContent = scheme === 'dark' ? 'Light' : 'Dark';
  });
}
function mount(id) {
  var next = document.createElement('iframe');
  next.title = 'Document editor';
  next.src = 'page/' + encodeURIComponent(id);
  // A new frame rather than a navigation, so leaving never raises the browser's own prompt.
  if (frame) frame.remove();
  frame = next;
  $('welcome').hidden = true;
  $('frame-host').append(next);
  next.addEventListener('load', function () { paint(next); });
  return new Promise(function (resolve) { next.addEventListener('load', resolve, { once: true }); });
}
function open(id, force) {
  var leaving = current && current.id !== id && !force && dirty();
  var ready = leaving
    ? ask('Leave without saving?', 'Your unsaved changes stay as a draft in this browser.', 'Leave')
    : Promise.resolve(true);
  return ready.then(function (go) {
    if (!go) return null;
    var flush = editor() ? Promise.resolve(editor().flushDraft()).catch(function () {}) : Promise.resolve();
    return flush.then(function () {
      $('banner').hidden = true;
      current = { id: id, base: null, path: '' };
      return mount(id);
    }).then(function () {
      return api('api/document?id=' + encodeURIComponent(id));
    }).then(function (info) {
      current.base = info.revision && info.revision.id;
      current.path = info.path;
      current.status = info.status;
      setHead(info);
      history.replaceState(null, '', '#' + encodeURIComponent(info.id));
      if (info.status === 'invalid' || info.status === 'missing') showBanner(info);
      return refreshList().then(renderHistory);
    });
  }).catch(fail);
}

function showBanner(info) {
  var text = {
    invalid: info.path + ' was edited elsewhere and does not validate. Fix it there, or save here to replace it.',
    missing: info.path + ' was deleted. Saving here asks before writing it again.'
  }[info.status] || info.path + ' changed on disk since you opened it.';
  $('banner-text').textContent = text;
  $('banner').hidden = false;
}
function poll() {
  if (!current || !current.base || document.visibilityState !== 'visible') return;
  var id = current.id;
  api('api/document?id=' + encodeURIComponent(id)).then(function (info) {
    if (!current || current.id !== id) return;
    current.status = info.status;
    if (info.status !== 'clean' || (info.revision && info.revision.id !== current.base)) showBanner(info);
    else $('banner').hidden = true;
  }).catch(function () {});
}

window.addEventListener('message', function (event) {
  if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin) return;
  var data = event.data || {};
  var route = { 'ak-render:save': 'api/save', 'ak-render:save-copy': 'api/copy' }[data.type];
  if (!route || !current) return;
  var target = frame.contentWindow;
  var id = current.id;
  api(route, { id: id, spec: data.spec, base: data.base, overwrite: data.overwrite === true })
    .catch(function (error) { return { status: 'error', message: error.message }; })
    .then(function (reply) {
      reply.type = 'ak-render:saved';
      reply.request = data.request;
      target.postMessage(reply, location.origin);
      if (reply.status !== 'saved' || !current || current.id !== id) return;
      if (route === 'api/copy') {
        toast('Copy saved as ' + reply.name, button('Open', function () { open(reply.id); }));
      } else {
        current.base = reply.revision;
        $('banner').hidden = true;
        if (reply.preserved === false) toast('Saved. The file was rewritten, so comments moved to the backup folder.');
      }
      refreshList().then(function () {
        var info = docs.filter(function (item) { return item.id === id; })[0];
        if (info && route !== 'api/copy') setHead(info);
        renderHistory();
      });
    });
});

function revisionName(revision, index, total) {
  return revision.message || (index === total - 1 ? 'First version' : 'Saved');
}
function changesList(diff) {
  var list = el('ul', 'changes');
  if (diff.same) list.append(el('li', '', 'Same as the current version.'));
  diff.blocks.forEach(function (change) {
    var fields = change.fields && change.fields.length ? ' (' + change.fields.join(', ') + ')' : '';
    list.append(el('li', '', change.kind + ' ' + change.type + ' ' + change.id + fields));
  });
  if (diff.document.length) list.append(el('li', '', 'document: ' + diff.document.join(', ')));
  return list;
}
function restore(revision) {
  var overwrite = current.status === 'invalid' || current.status === 'missing';
  var text = 'The version from ' + when(revision.at) + ' is saved again as the newest one. Nothing is removed from history.';
  if (overwrite) text += ' The file on disk is replaced; its current bytes are kept in the backup folder.';
  if (dirty()) text += ' Unsaved changes stay as a draft in this browser.';
  ask('Restore this version?', text, 'Restore').then(function (yes) {
    if (!yes) return null;
    return api('api/restore', { id: current.id, revision: revision.id, base: current.base, overwrite: overwrite })
      .then(function (reply) {
        if (reply.status === 'conflict') { toast('The document changed meanwhile. Reload, then restore.'); return null; }
        if (reply.status !== 'saved') { toast(reply.message); return null; }
        toast('Restored the version from ' + when(revision.at) +
          (reply.preserved === false ? '. The file was rewritten; comments are in the backup folder.' : ''));
        return open(current.id, true);
      });
  }).catch(fail);
}
function preview(revision) {
  $('preview-title').textContent = 'Version from ' + when(revision.at);
  $('preview').src = 'api/view?id=' + encodeURIComponent(current.id) + '&revision=' + encodeURIComponent(revision.id);
  $('preview-dialog').showModal();
}
function loadHistory() {
  return api('api/history?id=' + encodeURIComponent(current.id));
}
function renderHistory() {
  if ($('history').hidden || !current) return;
  var id = current.id;
  loadHistory().then(function (value) {
    if (!current || current.id !== id) return;
    var list = $('revisions');
    list.replaceChildren();
    value.revisions.forEach(function (revision, index) {
      var item = el('li', 'rev' + (index === 0 ? ' head' : ''));
      var who = revision.actor.name || revision.actor.kind;
      item.append(el('b', '', revisionName(revision, index, value.revisions.length)),
        el('p', 'eyebrow', when(revision.at) + ' · ' + who));
      var actions = el('div', 'actions');
      var changes = button('Changes', function () {
        var shown = item.querySelector('.changes');
        if (shown) { shown.remove(); changes.setAttribute('aria-expanded', 'false'); return; }
        api('api/diff?id=' + encodeURIComponent(id) + '&revision=' + encodeURIComponent(revision.id)).then(function (diff) {
          item.append(changesList(diff));
          changes.setAttribute('aria-expanded', 'true');
        }).catch(fail);
      });
      changes.setAttribute('aria-expanded', 'false');
      actions.append(button('Preview', function () { preview(revision); }), changes);
      if (index > 0) actions.append(button('Restore', function () { restore(revision); }));
      item.append(actions);
      list.append(item);
    });
  }).catch(fail);
}
function toggleHistory(show) {
  $('history').hidden = !show;
  document.body.classList.toggle('with-history', show);
  $('history-toggle').setAttribute('aria-expanded', String(show));
  if (show) { renderHistory(); $('history-close').focus(); } else $('history-toggle').focus();
}

var naming = null;
function nameDialog(mode) {
  naming = mode;
  var form = $('name-form');
  var renaming = mode === 'rename';
  $('name-title').textContent = renaming ? 'Rename or move' : 'New document';
  $('name-submit').textContent = renaming ? 'Rename' : 'Create';
  $('title-field').hidden = renaming;
  $('name-error').textContent = '';
  form.reset();
  if (renaming) form.elements.path.value = current.path;
  $('name-dialog').showModal();
  (renaming ? form.elements.path : form.elements.title).focus();
}
function slug(text) {
  return text.normalize('NFD').replace(/\\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}
$('name-form').addEventListener('input', function (event) {
  var form = $('name-form');
  if (naming === 'new' && event.target === form.elements.title) {
    form.elements.path.value = slug(form.elements.title.value) ? slug(form.elements.title.value) + '.yaml' : '';
  }
});
$('name-form').addEventListener('submit', function (event) {
  event.preventDefault();
  var form = $('name-form');
  var path = form.elements.path.value.trim();
  if (!/\\.(ya?ml|json)$/i.test(path)) path += '.yaml';
  var renaming = naming === 'rename';
  var send = renaming
    ? api('api/rename', { id: current.id, path: path })
    : api('api/create', { path: path, title: form.elements.title.value });
  send.then(function (reply) {
    if (reply.status !== 'saved') { $('name-error').textContent = reply.message; return null; }
    $('name-dialog').close();
    return open(reply.id, renaming);
  }).catch(function (error) { $('name-error').textContent = error.message; });
});

function syncExport() {
  var form = $('export-form');
  $('history-choice').disabled = form.elements.kind.value !== 'editable';
  $('export-revisions').hidden = form.elements.history.value !== 'some';
}
$('export-form').addEventListener('change', syncExport);
$('export').addEventListener('click', function () {
  $('export-form').reset();
  syncExport();
  loadHistory().then(function (value) {
    var list = $('export-revisions');
    list.replaceChildren();
    value.revisions.forEach(function (revision, index) {
      var label = el('label', 'choice');
      var box = el('input');
      box.type = 'checkbox';
      box.value = revision.id;
      label.append(box, el('span', '', revisionName(revision, index, value.revisions.length) + ' · ' + when(revision.at)));
      var item = el('li');
      item.append(label);
      list.append(item);
    });
    $('export-dialog').showModal();
  }).catch(fail);
});
$('export-form').addEventListener('submit', function (event) {
  event.preventDefault();
  var form = $('export-form');
  var kind = form.elements.kind.value;
  var history_ = 'none';
  if (kind === 'editable') {
    history_ = form.elements.history.value;
    if (history_ === 'some') {
      history_ = Array.prototype.map.call($('export-revisions').querySelectorAll('input:checked'), function (box) { return box.value; }).join(',') || 'none';
    }
  }
  var link = el('a');
  link.href = 'api/export?id=' + encodeURIComponent(current.id) + '&kind=' + kind + '&history=' + encodeURIComponent(history_);
  link.download = '';
  document.body.append(link);
  link.click();
  link.remove();
  $('export-dialog').close();
  toast(dirty() ? 'Exported the last saved version; unsaved changes are not in it.' : 'Exported. Look in your downloads.');
});

document.querySelectorAll('[data-close]').forEach(function (node) {
  node.addEventListener('click', function () { node.closest('dialog').close(); });
});
$('new').addEventListener('click', function () { nameDialog('new'); });
function importAs(html, stem, n) {
  return api('api/import', { html: html, path: stem + (n > 1 ? '-' + n : '') + '.yaml' }).catch(function (error) {
    if (n < 20 && /already exists/.test(error.message)) return importAs(html, stem, n + 1);
    throw error;
  });
}
$('import').addEventListener('click', function () { $('import-file').click(); });
$('import-file').addEventListener('change', function () {
  var file = $('import-file').files[0];
  $('import-file').value = '';
  if (!file) return;
  var stem = slug(file.name.replace(/\\.[^.]+$/, '')) || 'page';
  file.text().then(function (html) { return importAs(html, stem, 1); }).then(function (reply) {
    if (reply.status !== 'saved') { toast(reply.message); return null; }
    toast(reply.rejected ? 'Imported. ' + reply.rejected + ' damaged versions were left out.' : 'Imported with its history.');
    return open(reply.id);
  }).catch(fail);
});
$('rename').addEventListener('click', function () {
  if (dirty()) { toast('Save before renaming.'); return; }
  nameDialog('rename');
});
$('reload').addEventListener('click', function () { if (current) open(current.id, true); });
$('history-toggle').addEventListener('click', function () { toggleHistory($('history').hidden); });
$('history-close').addEventListener('click', function () { toggleHistory(false); });
$('theme').addEventListener('click', function () {
  var root = document.documentElement;
  var dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  paint(frame);
  paint($('preview'));
});
$('preview').addEventListener('load', function () { paint($('preview')); });
var searchTimer = 0;
$('q').addEventListener('input', function () {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshList, 150);
});
document.addEventListener('keydown', function (event) {
  var typing = /INPUT|TEXTAREA/.test(event.target.tagName);
  if (event.key === '/' && !typing && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    $('q').focus();
  } else if (event.key === 'Escape' && !$('history').hidden && !document.querySelector('dialog[open]')) {
    toggleHistory(false);
  } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && (event.target === $('q') || event.target.classList.contains('doc'))) {
    var items = Array.prototype.slice.call(document.querySelectorAll('.doc'));
    var at = items.indexOf(event.target);
    var next = items[event.key === 'ArrowDown' ? at + 1 : at - 1] || (at === 0 ? $('q') : null);
    if (next) { event.preventDefault(); next.focus(); }
  }
});
window.addEventListener('beforeunload', function (event) { if (dirty()) event.preventDefault(); });
setInterval(poll, 3000);
refreshList().then(function () {
  var wanted = decodeURIComponent(location.hash.slice(1));
  var only = docs.length === 1 ? docs[0].id : '';
  if (wanted || only) open(wanted || only);
});
})();
`;
