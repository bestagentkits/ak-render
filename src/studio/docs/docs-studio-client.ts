/**
 * The Docs Studio app script: the document list, the framed editor and its
 * save channel, history and export. It holds no document logic of its own;
 * every read and write goes through the server to the file store.
 */

import { STUDIO_STRINGS } from './docs-studio-strings.js';

export const DOCS_STUDIO_JS = `(function () {
'use strict';
var STRINGS = ${JSON.stringify(STUDIO_STRINGS)};
var lang = stored('ak-docs-lang') || (/^vi\\b/i.test(navigator.language) ? 'vi' : 'en');
function stored(name) {
  try { return localStorage.getItem(name); } catch (error) { return null; }
}
// Set by the server when the documents live in AK Cloud rather than a folder.
var cloud = document.body.classList.contains('cloud');
function t(name, value, second) {
  return ((cloud && STRINGS[lang]['cloud_' + name]) || STRINGS[lang][name]).replace('{0}', function () { return value; }).replace('{1}', function () { return second; });
}
var ERRORS = { REVISION_CONFLICT: 'errorConflict', PERMISSION_DENIED: 'errorDenied', ALREADY_EXISTS: 'errorExists', NAME_HELD: 'errorHeld', LOCKED: 'errorLocked', PATH_NOT_ALLOWED: 'errorPath', WRONG_DOCUMENT: 'errorWrong', TOO_DEEP: 'errorDeep', INVALID_DOCUMENT: 'errorInvalid', SPEC_VALIDATION_ERROR: 'errorInvalid', DOCUMENT_NOT_FOUND: 'errorGone', IO_ERROR: 'errorIo', TOO_LARGE: 'problemLarge', TOO_MANY_COPIES: 'errorCopies', NETWORK: 'errorOffline', REDIRECT: 'errorOffline', DOC_UNAVAILABLE: 'errorUnavailable', RATE_LIMITED: 'errorBusy', UNAUTHENTICATED: 'errorSignIn', DOC_FORBIDDEN: 'errorNotAllowed', DOC_QUOTA: 'errorQuota', BAD_RESPONSE: 'errorAnswer', DOC_NOT_FOUND: 'errorGone', DOC_REJECTED: 'errorInvalid', DOC_CONFLICT: 'errorConflict' };
// Cloud did not answer usefully; asking again later may work.
var AWAY = { NETWORK: true, REDIRECT: true, DOC_UNAVAILABLE: true, BAD_RESPONSE: true };
// A refusal in the person's language. The server's own English is never part of
// the sentence; it travels as the technical detail.
function reason(value) {
  return t(ERRORS[value.code] || 'requestFailed', value.held);
}
function refusal(value) {
  var error = new Error(reason(value));
  error.code = value.code;
  error.detail = value.message;
  error.retryAfter = value.retryAfter;
  return error;
}
var $ = function (id) { return document.getElementById(id); };
var session = location.pathname.split('/')[2];
// The document on screen: its frame, or its panel when it has none. It changes
// only once another one is accepted.
var current = null;
var frame = null;
// The one chosen and still loading; the latest choice wins.
var choice = null;
// Chosen with nothing on screen while Cloud did not answer.
var wanted = null;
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
      if (!response.ok) throw refusal(value);
      return value;
    });
  }, function () { throw new Error(t('notRunning')); });
}
// The folded-away English under a plain sentence.
function technical(detail) {
  var node = el('details', 'technical');
  node.append(el('summary', '', t('technical')), el('pre', '', detail));
  return node;
}
function toast(text, action, detail) {
  var node = $('toast');
  node.textContent = text;
  if (action) node.append(action);
  clearTimeout(toastTimer);
  var hide = function () { node.hidden = true; };
  if (detail) {
    var more = technical(detail);
    // Being read: stays until the next message.
    more.addEventListener('toggle', function () { if (more.open) clearTimeout(toastTimer); });
    node.append(more);
  }
  node.hidden = false;
  toastTimer = setTimeout(hide, action || detail ? 12000 : 5000);
}
// With documents in Cloud a failure is said in the banner, in the flow of the
// page, so it neither covers a control nor says the same thing twice.
function complain(text, detail, held) {
  if (cloud) say(text, detail, held);
  else toast(text, null, detail);
}
// A script failure carries no code of ours; its own words are only the detail.
// \`held\` names what failed: its message stays until that works.
function fail(error, held) {
  var kind = typeof held === 'string' ? held : '';
  // A failed export leaves no other trace, so it is not read as being offline.
  if (cloud && AWAY[error.code] && kind !== 'export') { away(error.detail); return; }
  if (cloud && error.code === 'DOC_NOT_FOUND') { gone(); return; }
  if (cloud && error.code === 'UNAUTHENTICATED' && editor()) { signedOut(error.detail); return; }
  if (error.name === 'Error') complain(error.message, error.detail, kind);
  else complain(t('requestFailed'), String(error), kind);
}
function refused(reply) { complain(reason(reply), reply.message); }
function when(iso) {
  return new Date(iso).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
}
// Whether dropping the open page now would lose words. Only a draft read back
// from storage, written again if it had been cleared, can be promised.
function unstored() {
  var page = editor();
  if (!page || !page.status().dirty) return Promise.resolve(false);
  return Promise.resolve(page.keepDraft()).then(
    function (kept) { return !kept; },
    function () { return true; }
  );
}
// Hands the unsaved words over as a spec file, the dialog staying open.
function copier() {
  var page = editor();
  // In Cloud there is no file, so the document's title names the download.
  var stem = cloud
    ? slug((current.info && current.info.title) || '') || 'document'
    : current.path.split('/').pop().replace(/\\.[^.]+$/, '');
  var name = stem + '-unsaved.json';
  return function () {
    var link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(page.spec(), null, 2) + '\\n'], { type: 'application/json' }));
    link.download = name;
    $('confirm-dialog').append(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
  };
}
function ask(title, text, yes, copy) {
  $('confirm-copy').hidden = !copy;
  $('confirm-copy').onclick = copy || null;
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
  var key = { untracked: 'statusUntracked', changed: 'statusChanged', invalid: 'statusInvalid', missing: 'statusMissing', damaged: 'statusDamaged', unreadable: 'statusUnreadable' }[status];
  return key && t(key);
}
// The line under a title: the file, or in Cloud the revision.
function line(info) {
  return cloud && info.revision ? t('cloudRevision', info.revision.id) : info.path;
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
    node.append(el('b', '', info.title), el('span', 'eyebrow', line(info)));
    var label = statusLabel(info.status);
    if (label) node.append(el('span', 'pill', label));
    if (info.unversioned) node.append(el('span', 'eyebrow', t('unversioned')));
    node.addEventListener('click', function () { open(info.id, false, info.path); });
    item.append(node);
    list.append(item);
    if (focused === info.id) node.focus();
  });
  var none = $('no-docs');
  none.hidden = docs.length > 0;
  none.textContent = t($('q').value ? 'noMatch' : 'noDocuments');
}
// Large files are read in the background; refresh once their state is known.
var checking = false;
function awaitChecks() {
  if (checking) return;
  checking = true;
  api('api/checks').then(function () { checking = false; refreshList(); }, function () { checking = false; });
}
function refreshList() {
  return api('api/documents?q=' + encodeURIComponent($('q').value)).then(function (value) {
    docs = value.documents;
    listed = true;
    if (cloud) {
      commandSuffix = value.commandSuffix || '';
      knowDrafts(value.draftScope);
    }
    var root = cloud ? t('cloudRoot') : value.root;
    $('root').textContent = root;
    $('root').title = root;
    renderList();
    if (value.checking) awaitChecks();
    if (listDown) {
      listDown = false;
      dismiss();
    }
    done('list');
  }).catch(function (error) {
    if (cloud && error.code === 'RATE_LIMITED') { busy(error); return; }
    if (!cloud || !AWAY[error.code]) { fail(error, 'list'); return; }
    listDown = true;
    unreachable(error.detail);
  });
}
// Cloud did not answer when the list or a first page was asked for.
var listDown = false;
// Whether a list has ever arrived: what is shown is then still there.
var listed = false;
var commandSuffix = '';
function unreachable(detail) {
  notice(t(listed ? 'unreachable' : 'listOffline'), detail, 'retry');
}
// Cloud asked for quiet: nothing is asked again before the time it gave.
var busyUntil = 0;
function busy(error) {
  var seconds = error.retryAfter || 0;
  listDown = true;
  busyUntil = Date.now() + seconds * 1000;
  notice(seconds && !listed ? t('listBusy', seconds) : t('errorBusy'), error.detail, 'retry');
  if (seconds) setTimeout(function () { $('retry').disabled = Date.now() < busyUntil; }, seconds * 1000 + 50);
}
function away(detail) {
  if (frame) showOffline();
  else {
    listDown = true;
    unreachable(detail);
  }
}
// The document a fresh page should show: the one named, or the only one.
function openFirst() {
  var wanted = decodeURIComponent(location.hash.slice(1));
  var only = docs.length === 1 ? docs[0].id : '';
  if (wanted || only) open(wanted || only);
}
function retry() {
  return refreshList().then(function () {
    if (listDown) return;
    dismiss();
    if (choice) return;
    if (!frame) {
      var again = current || wanted;
      if (again) open(again.id, true, again.path, true);
      else openFirst();
    } else poll();
    if (historyDown) renderHistory();
  });
}

function openable(info) {
  return !info.unopened && info.status !== 'unreadable' && info.status !== 'damaged';
}
function setHead(info) {
  if (current && current.id === info.id) current.info = info;
  $('title').textContent = info.title;
  $('path').textContent = line(info);
  var usable = openable(info);
  ['history-toggle', 'export', 'rename'].forEach(function (id) { $(id).disabled = !usable; });
}
// The chosen scheme for a framed page: a view setting, never saved into the
// document or into the page's own stored preference.
function paint(node) {
  var scheme = document.documentElement.dataset.theme;
  var page = node && node.contentDocument;
  if (!page || !page.documentElement) return;
  // Studio's Theme button is the only theme control.
  page.querySelectorAll('[data-ak-theme-toggle]').forEach(function (toggle) { toggle.style.display = 'none'; });
  if (scheme) page.documentElement.setAttribute('data-theme', scheme);
}
// Loads out of sight, so what is on screen stays until the new page is accepted.
// A reload is the exception: two pages of one document would each take the
// other's stored words for another tab's.
function mount(id, path) {
  var next = document.createElement('iframe');
  next.title = t('editorFrame');
  next.src = 'page/' + encodeURIComponent(id) + '?path=' + encodeURIComponent(path) + '&lang=' + lang;
  // Which document this page is: its saves name it, whatever opens meanwhile.
  next.akDoc = { id: id, path: path };
  if (current && current.id === id) present(next);
  else next.className = 'loading';
  $('frame-host').append(next);
  next.addEventListener('load', function () { paint(next); });
  return { page: next, loaded: new Promise(function (resolve) { next.addEventListener('load', resolve, { once: true }); }) };
}
// Makes a page, or none, the one on screen.
function present(next) {
  if (next) next.className = '';
  if (frame === next) return;
  hideConflict();
  // A new frame rather than a navigation, so leaving never raises the browser's own prompt.
  if (frame) frame.remove();
  frame = next;
}
function abandon() {
  if (choice && choice.page && choice.page !== frame) choice.page.remove();
  choice = null;
}
// The path is the file the person chose; left out, it stays the open one's.
function open(id, force, path, consented) {
  if (path === undefined) path = current && current.id === id ? current.path : '';
  var leaving = current && current.id !== id && !force && dirty();
  // Anything that drops the page asks first when its words could not be stored.
  var ready = consented ? Promise.resolve(true) : unstored().then(function (lost) {
    if (lost) return ask(t(leaving ? 'leaveTitle' : 'reloadTitle'), t('lostText'), t(leaving ? 'leaveLose' : 'reloadLose'), copier());
    return leaving ? ask(t('leaveTitle'), t('leaveText'), t('leave')) : true;
  });
  var named = docs.filter(function (item) { return item.id === id; })[0];
  var mine = { id: id, page: null };
  var started = false;
  var accepted = false;
  // Nothing replaced what was on screen: it is as it was, and still watched.
  var putBack = function () {
    abandon();
    if (!current) return;
    var reloaded = frame !== null && frame === mine.page;
    if (frame && refusedPage(frame) !== null) present(null);
    if (frame) {
      frame.inert = false;
      if (reloaded && current.writable && editor()) standBy();
      else $('write').hidden = !current.writable;
    }
    refreshList().then(renderHistory);
    poll();
  };
  return ready.then(function (go) {
    if (!go) return null;
    abandon();
    choice = mine;
    started = true;
    wanted = null;
    // No more typing into a page that is being left, so its draft is final.
    if (frame) frame.inert = true;
    var flush = editor() ? Promise.resolve(editor().flushDraft()).catch(function () {}) : Promise.resolve();
    return flush.then(function () {
      unsay();
      $('write').hidden = true;
      // Closed on choosing, not on arrival: a list opened while loading stays.
      showList(false);
      moved = null;
      var slow = setTimeout(function () { toast(t('checking')); }, 800);
      return api('api/document?id=' + encodeURIComponent(id)).finally(function () { clearTimeout(slow); })
        // Another document chosen meanwhile wins.
        .then(function (info) { return choice === mine ? info : null; });
    }).then(function (info) {
      if (!info) return null;
      if (path && info.path !== path) {
        putBack();
        toast(t('errorWrong'));
        return current ? null : refreshList();
      }
      var usable = openable(info);
      var loading = usable ? mount(id, info.path) : null;
      if (loading) mine.page = loading.page;
      return (loading ? loading.loaded : Promise.resolve()).then(function () {
        // Loading records a first or outside revision, so ask again after it.
        return usable && choice === mine ? api('api/document?id=' + encodeURIComponent(id)) : info;
      }).then(function (info) {
        // Every wait lets another document be chosen; this one then writes nothing.
        if (choice !== mine) return null;
        // A page the server refused to build is not shown as its JSON.
        var page = mine.page;
        var broken = page ? refusedPage(page) : null;
        var code = broken !== null ? refusedCode(page) : '';
        var down = cloud && broken !== null && AWAY[code];
        // A page that never arrived does not push another document off the screen.
        if (current && current.id !== id && (down || (cloud && code === 'RATE_LIMITED'))) {
          throw refusal(JSON.parse(page.contentDocument.body.textContent));
        }
        if (broken !== null) {
          page.remove();
          if (frame === page) frame = null;
          page = null;
        }
        choice = null;
        accepted = true;
        // Hiding what stood for the last page is not the person moving on.
        var held = moved;
        dismiss();
        $('problem').hidden = true;
        moved = held;
        if (!page) toggleHistory(false, true);
        present(page);
        $('welcome').hidden = true;
        current = { id: id };
        current.base = info.revision && info.revision.id;
        current.path = info.path;
        current.status = info.status;
        current.blocked = info.blocked;
        current.reason = info.reason;
        current.stamp = info.stamp;
        current.broken = down ? null : broken;
        setHead(info);
        document.body.classList.add('doc-open');
        history.replaceState(null, '', '#' + encodeURIComponent(info.id));
        report(info);
        if (down) { away(broken); return refreshList(); }
        // A history damaged meanwhile has its own banner and way out.
        if (broken !== null && openable(info)) showPanel(info.path, t('requestFailed'), t('nextRetry'), broken);
        // A document opens ready to write in, with nothing taking keystrokes yet.
        current.writable = Boolean(editor()) && info.status === 'clean';
        var ready = current.writable ? standBy() : Promise.resolve();
        return ready.then(refreshList).then(renderHistory);
      });
    });
  }).catch(function (error) {
    if (accepted) { fail(error); return; }
    // A later choice has taken over; this one's failure is no longer news.
    if (started && choice !== mine) return;
    if (started) putBack();
    if (!current) {
      var later = cloud && (AWAY[error.code] || error.code === 'RATE_LIMITED');
      if (later) wanted = { id: id, path: path };
      else refreshList();
    }
    if (cloud) openFailed(error, (named && named.title) || id);
    else fail(error);
  });
}
// Said of the document asked for, never of the one that stays open.
function openFailed(error, name) {
  // With nothing on screen, how Cloud stands is the whole story, and it is asked again.
  if (!current) {
    if (AWAY[error.code]) { away(error.detail); return; }
    if (error.code === 'RATE_LIMITED') { busy(error); return; }
  }
  var why = error.code === 'DOC_NOT_FOUND' || error.code === 'DOCUMENT_NOT_FOUND'
    ? t('openGone')
    : error.name === 'Error' ? error.message : t('requestFailed');
  say(t('openFailed', name, why), error.detail || String(error), 'open');
}

// Edit mode puts the caret at the start of the title, so it is taken back: the
// Write button holds focus until the person asks to type.
function standBy() {
  var view = frame.contentWindow;
  editor().setMode('edit');
  // The editor focuses its text on the next frame; let that happen first.
  return new Promise(function (resolve) {
    view.requestAnimationFrame(function () {
      view.requestAnimationFrame(function () {
        var held = view.document.activeElement;
        if (held) held.blur();
        $('write').hidden = false;
        // A control the person moved to while the page was loading keeps focus.
        var kept = moved && moved.isConnected && moved.getClientRects().length ? moved : $('write');
        kept.focus();
        resolve();
      });
    });
  });
}
function write() {
  if (!editor()) return;
  editor().setMode('edit');
  // The editor's own focus waits a frame, which would swallow the first keys.
  var text = frame.contentDocument.querySelector('.ProseMirror');
  frame.contentWindow.focus();
  if (text) text.focus();
}
function problemSentence(problem) {
  var type = /unknown block type "([^"]*)"/.exec(problem.message);
  if (type) return t('problemType', type[1]);
  return problem.path === '$.meta' ? t('problemTitle') : t('problemRule', problem.path);
}
// What is wrong with a file, in the person's language.
function explain(info) {
  var problems = info.problems || [];
  var total = info.total || problems.length;
  var parse = problems.filter(function (item) { return item.code === 'SPEC_PARSE_ERROR'; })[0];
  if (problems.length && !parse) {
    return {
      text: problems.slice(0, 3).map(problemSentence).join(' ') + (total > 3 ? ' ' + t('problemTotal', total) : ''),
      next: t('nextFix'),
      detail: problems.map(function (item) { return item.path + ' ' + item.message; })
        .concat(total > problems.length ? [t('problemMore', total - problems.length)] : []).join('\\n')
    };
  }
  var raw = parse ? parse.message : info.reason || '';
  var line = /\\(line (\\d+)/.exec(raw);
  var key = /multiple documents/.test(raw) ? 'problemMany'
    : /^invalid (YAML|JSON)/.test(raw) ? (line ? 'problemLine' : 'problemSyntax')
    : /too large/.test(raw) ? 'problemLarge' : 'problemRead';
  return { text: t(key, line ? line[1] : ''), next: t(key === 'problemRead' ? 'nextAccess' : 'nextFix'), detail: raw };
}
function showProblem(info) {
  var found = explain(info);
  showPanel(info.path, found.text, found.next, found.detail);
}
function showPanel(path, text, next, detail) {
  $('welcome').hidden = true;
  $('problem-title').textContent = t('cannotOpen', path);
  $('problem-text').textContent = text;
  $('problem-next').textContent = next;
  $('problem-detail').textContent = detail;
  $('problem-more').hidden = !detail;
  var shown = !$('problem').hidden;
  $('problem').hidden = false;
  var at = document.activeElement;
  // Someone typing or reading elsewhere is not pulled to the panel.
  if (!shown && (!at || at === document.body || at.classList.contains('doc') || at.id === 'problem-reload')) $('problem-title').focus();
}
// What is wrong with the open file, if anything: a panel when there is no page
// to show, a banner above the page otherwise.
function report(info) {
  if (info.unopened || info.status === 'unreadable') showProblem(info);
  else if (info.status !== 'clean' || current.renamed) showBanner(info);
}
// Why the store did not take the likely file for this document, in the person's words.
function noteReason(note) {
  if (/is still being checked/.test(note)) return 'noteChecking';
  if (/history of .* cannot be read/.test(note)) return 'noteHistory';
  return /cannot be read/.test(note) ? 'noteUnreadable' : 'noteSeveral';
}
// What stands where a file was, in the reader's language.
function standing(blocked) {
  return t({ 'a symbolic link': 'blockedLink', 'a folder': 'blockedFolder' }[blocked] || 'blockedOther');
}
function showBanner(info) {
  current.status = info.status;
  current.blocked = info.blocked;
  var key = { invalid: 'bannerInvalid', missing: 'bannerMissing', damaged: 'bannerDamaged' }[info.status] || 'bannerChanged';
  var found = info.problems || info.reason ? explain(info) : null;
  var renamed = current.renamed && info.status === 'clean' && info.revision && info.revision.id === current.base;
  // A file that may be this one under another name is offered before writing
  // over. Of several, all are named and none is singled out.
  var others = info.status === 'missing' && !info.blocked && info.noteFiles || [];
  var likely = others.length === 1 && others[0];
  var names = others.slice(0, 3).join(', ') + (others.length > 3 ? ' ' + t('andMore', others.length - 3) : '');
  var text = info.blocked ? t('bannerBlocked', info.path, standing(info.blocked))
    : renamed ? t('bannerRenamed', current.renamed, info.path)
    : others.length ? t(likely ? 'bannerMoved' : 'bannerSeveral', info.path, names) + ' ' + t(noteReason(info.note))
    : t(key, info.path) + (found ? ' ' + found.text : '');
  var other = $('open-likely');
  other.hidden = !likely;
  other.textContent = likely ? t('openFile', likely) : '';
  other.dataset.path = likely || '';
  // Untouched while unchanged, so polling neither re-announces it nor folds the detail.
  if ($('banner-text').textContent !== text) $('banner-text').textContent = text;
  var detail = others.length ? info.note : found ? found.detail : '';
  if ($('banner-detail').textContent !== detail) $('banner-detail').textContent = detail;
  $('banner-more').hidden = !detail;
  // Nothing can be written while something else stands in the file's place.
  $('replace').hidden = info.blocked !== undefined || (info.status !== 'invalid' && info.status !== 'missing');
  $('recover').hidden = info.status !== 'damaged';
  $('reload').hidden = renamed || info.status === 'damaged';
  $('keep-text').hidden = true;
  $('retry').hidden = true;
  $('banner').hidden = false;
}
function replaceFile() {
  if (!current || !editor()) return;
  ask(t('replaceTitle'), t('replaceText', current.path), t('replace')).then(function (yes) {
    if (!yes) return null;
    return api('api/save', { id: current.id, opened: current.path, spec: editor().spec(), base: current.base, overwrite: true }).then(function (reply) {
      if (reply.status !== 'saved') { refused(reply); return null; }
      toast(t('replaced'));
      return open(current.id, true, undefined, true);
    });
  }).catch(fail);
}
function recoverHistory() {
  ask(t('recoverTitle'), t('recoverText'), t('recover')).then(function (yes) {
    if (!yes) return null;
    return api('api/recover', { id: current.id, opened: current.path }).then(function (reply) {
      if (reply.status !== 'saved') { refused(reply); return null; }
      toast(t('recovered'));
      return open(current.id, true);
    });
  }).catch(fail);
}
// The open document can lose its id while it is open: once a copy of its folder
// claims the same one, neither answers to it. The path still names the one that
// was clicked.
function follow() {
  var path = current.path;
  return api('api/document?id=' + encodeURIComponent(path)).then(function (info) {
    if (!current || current.path !== path) return null;
    current.id = info.id;
    if (frame && frame.akDoc.path === path) frame.akDoc.id = info.id;
    history.replaceState(null, '', '#' + encodeURIComponent(info.id));
    return refreshList().then(renderHistory);
  });
}
function poll() {
  if (Date.now() < busyUntil) return;
  if (cloud && (listDown || wanted || (current && !frame)) && document.visibilityState === 'visible') { retry(); return; }
  // A page that could not be shown is tried again once its file changes.
  if (!choice && current && current.stamp && !frame && !$('problem').hidden && document.visibilityState === 'visible') {
    var waiting = current;
    api('api/stamp?path=' + encodeURIComponent(waiting.path)).then(function (value) {
      if (current === waiting && value.stamp !== waiting.stamp) open(waiting.id, true);
    }).catch(function () {});
    return;
  }
  if (!current || !current.base || !frame || document.visibilityState !== 'visible') return;
  var id = current.id;
  api('api/document?id=' + encodeURIComponent(id)).then(function (info) {
    if (!current || current.id !== id) return;
    current.status = info.status;
    // A promised check only runs when the list is asked for.
    if (info.note && noteReason(info.note) === 'noteChecking') refreshList();
    if (info.path !== current.path) {
      current.renamed = current.path;
      current.path = info.path;
      frame.akDoc.path = info.path;
      setHead(info);
      refreshList();
    }
    // The conflict panel already says that there is a newer revision.
    var changed = $('conflict').hidden && (info.status !== 'clean' || current.renamed || (info.revision && info.revision.id !== current.base));
    if (changed) showBanner(info);
    else dismiss();
    if (historyDown) renderHistory();
  }).catch(function (error) {
    if (!current || current.id !== id) return;
    if (cloud && AWAY[error.code]) { showOffline(); return; }
    if (cloud && error.code === 'DOC_NOT_FOUND') { gone(); return; }
    if (cloud && error.code === 'UNAUTHENTICATED') { signedOut(error.detail); return; }
    if (error.code !== 'DOCUMENT_NOT_FOUND') return;
    follow().catch(function () {
      if (!current || current.id !== id) return;
      notice(t('bannerGone', current.path));
      refreshList();
    });
  });
}
// How the open document or Cloud stands, with at most one button that answers
// it. The next good answer clears it.
function notice(text, detail, action) {
  if ($('banner-text').textContent !== text) $('banner-text').textContent = text;
  $('retry').disabled = Date.now() < busyUntil;
  ['reload', 'replace', 'recover', 'open-likely', 'keep-text', 'retry'].forEach(function (name) { $(name).hidden = name !== action; });
  show('banner', detail);
}
// What an action could not do. It has its own place, so a look at Cloud neither
// clears it nor is silenced by it: it stays until closed or another action
// replaces it. \`kind\` names the action, so that it working takes the words away.
function say(text, detail, kind) {
  $('said').akKind = kind || '';
  if ($('said-text').textContent !== text) $('said-text').textContent = text;
  show('said', detail);
}
function show(box, detail) {
  if ($(box + '-detail').textContent !== (detail || '')) $(box + '-detail').textContent = detail || '';
  $(box + '-more').hidden = !detail;
  $(box).hidden = false;
  clearTimeout(toastTimer);
  $('toast').hidden = true;
}
// The document is no longer there for this person. What is open in the editor
// can still be taken away as a file.
function gone() {
  if (editor()) notice(t('bannerGone', commandSuffix), '', 'keep-text');
  else notice(t('errorGone'));
}
function signedOut(detail) {
  if (editor()) notice(t('signedOut'), detail, 'keep-text');
  else notice(t('errorSignIn'), detail);
}
// Focus on a button that goes with its banner would fall to the top of the page.
function hide(box) {
  var held = $(box).contains(document.activeElement);
  $(box).hidden = true;
  if (held) ($('write').getClientRects().length ? $('write') : $('q').getClientRects().length ? $('q') : $('list-toggle')).focus();
}
function dismiss() { hide('banner'); }
function unsay() { hide('said'); }
// The thing that had failed has now worked.
function done(kind) {
  if ($('said').akKind === kind) unsay();
}
// A draft is only promised once it has been read back from storage.
function showOffline() {
  var id = current && current.id;
  unstored().then(function (lost) {
    if ((current && current.id) === id) notice(t(lost ? 'offlineNoDraft' : 'offline'));
  });
}

// Both sets of changes made to the revision this edit started from.
function hideConflict() {
  $('conflict').hidden = true;
  $('conflict').akShown = null;
}
function renderConflict() {
  var shown = $('conflict').akShown;
  if (!shown) return;
  $('conflict-title').textContent = t('conflictTitle', shown.head, shown.base);
  $('conflict-theirs').replaceChildren(changesList(shown.theirs));
  $('conflict-mine').replaceChildren(changesList(shown.mine));
}
// Saves that wrote, or met a newer revision: each settles the question before it.
var answeredSaves = 0;
function showConflict(id, base, head, spec) {
  var answered = answeredSaves;
  var page = frame;
  var from = current.base;
  // A slow comparison is of no use once what it compared has moved on.
  var late = function () {
    return !current || current.id !== id || answeredSaves !== answered || frame !== page || current.base !== from;
  };
  api('api/conflict', { id: id, base: base, head: head, spec: spec }).then(function (both) {
    if (late()) return;
    $('conflict').akShown = both;
    // Open where there is room; on a narrow screen it would hide the editor's question.
    $('conflict-details').open = matchMedia('(min-width: 801px)').matches;
    renderConflict();
    dismiss();
    unsay();
    $('conflict').hidden = false;
  }).catch(function (error) {
    if (!late()) fail(error);
  });
}

window.addEventListener('message', function (event) {
  if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin) return;
  var data = event.data || {};
  var route = { 'ak-render:save': 'api/save', 'ak-render:save-copy': 'api/copy' }[data.type];
  if (!route || !current) return;
  var page = frame;
  var target = page.contentWindow;
  var doc = page.akDoc;
  var id = doc.id;
  var send = function () {
    var body = { id: id, opened: doc.path, spec: data.spec, base: data.base, overwrite: data.overwrite === true };
    if (!cloud || route !== 'api/copy') return api(route, body);
    // A new document in a list of names needs its own: the person chooses it.
    return askCopyTitle((data.spec && data.spec.meta && data.spec.meta.title) || (current.info && current.info.title) || '').then(function (title) {
      if (title === null) return { status: 'refused', message: t('copyCancelled') };
      body.title = title;
      return api(route, body);
    });
  };
  send()
    .then(function (reply) {
      if (reply.code !== 'DOCUMENT_NOT_FOUND' || !current || current.id !== id) return reply;
      return follow().then(function () {
        id = current.id;
        doc.id = id;
        return send();
      });
    })
    // No answer at all: the page leads this with "Not saved".
    .catch(function (error) {
      fail(error, 'save');
      return { status: 'failed', message: error.message };
    })
    .then(function (reply) {
      // The page shows one sentence; the server's words stay in the shell.
      if (reply.status !== 'saved' && reply.code) {
        var detail = reply.message;
        reply.message = reason(reply);
        if (cloud && AWAY[reply.code]) showOffline();
        else if (cloud && reply.code === 'DOC_NOT_FOUND') gone();
        else if (cloud && reply.code === 'UNAUTHENTICATED') signedOut(detail);
        else if (reply.status === 'error' || (cloud && reply.status === 'failed')) complain(reply.message, detail, 'save');
      }
      // Not the page failing to build: nothing was written, and this says why.
      if (['saved', 'conflict', 'failed'].indexOf(reply.status) < 0) reply.status = 'refused';
      reply.type = 'ak-render:saved';
      reply.request = data.request;
      target.postMessage(reply, location.origin);
      if (reply.status === 'saved' || reply.status === 'conflict') answeredSaves += 1;
      if (cloud && reply.status === 'conflict' && current && current.id === id) {
        showConflict(id, data.base, reply.head, data.spec);
      }
      if (reply.status !== 'saved' || !current || current.id !== id) return;
      hideConflict();
      done('save');
      if (route === 'api/copy') {
        toast(t('copySaved', reply.name), button(t('open'), function () { open(reply.id); }));
      } else {
        current.base = reply.revision;
        current.renamed = '';
        dismiss();
        unsay();
        if (reply.preserved === false) toast(t('savedRewritten', reply.backup));
      }
      refreshList().then(function () {
        var info = docs.filter(function (item) { return item.id === id; })[0];
        if (info && current && current.id === id && route !== 'api/copy') setHead(info);
        renderHistory();
      });
    });
});

// Plain words for what a revision was; internal ids and actor names stay out.
function revisionName(revision, index, total) {
  var message = revision.message || '';
  if (/^restored (r-|\\d+$)/.test(message)) return t('vRestored');
  if (message === 'edited outside AK Render') return t('vOutside');
  if (/^copy of /.test(message)) return t('vCopy', message.slice(8));
  if (message === 'history recovered from the file') return t('vRecovered');
  if (message === 'imported page') return t('vImported');
  return message || t(index === total - 1 ? 'vFirst' : 'vSaved');
}
function authorName(actor) {
  if (actor.kind === 'system') return t('otherProgram');
  if (actor.kind === 'agent') return actor.name || t('agent');
  return actor.name || t('you');
}
function changesList(diff) {
  var list = el('ul', 'changes');
  if (diff.same) list.append(el('li', '', t('same')));
  diff.blocks.forEach(function (change) {
    var item = el('li');
    item.append(el('b', '', t(change.kind)));
    if (change.excerpt) item.append(document.createTextNode(' \u201c' + change.excerpt + '\u201d'));
    list.append(item);
  });
  if (diff.document.length) list.append(el('li', '', t('pageSettings')));
  return list;
}
function restore(revision) {
  var overwrite = current.status === 'invalid' || current.status === 'missing';
  var text = t('restoreText', when(revision.at));
  if (overwrite) text += t('restoreOverwrite');
  unstored().then(function (lost) {
    if (dirty()) text += t(lost ? 'restoreLost' : 'restoreDirty');
    return ask(t('restoreTitle'), text, t(lost ? 'restoreLose' : 'restore'), lost ? copier() : null);
  }).then(function (yes) {
    if (!yes) return null;
    return api('api/restore', { id: current.id, opened: current.path, revision: revision.id, base: current.base, overwrite: overwrite })
      .then(function (reply) {
        if (reply.status === 'conflict') {
          // Said even when the newer revision was already announced; the banner
          // that follows a look at it offers Reload.
          if (cloud) { say(t('restoreConflict'), '', 'restore'); poll(); }
          else toast(t('restoreConflict'));
          return null;
        }
        if (reply.status !== 'saved') { refused(reply); return null; }
        toast(reply.preserved === false ? t('savedRewritten', reply.backup) : t('restored', when(revision.at)));
        return open(current.id, true, undefined, true);
      });
  }).catch(fail);
}
function preview(revision) {
  $('preview-title').textContent = t('versionFrom', when(revision.at));
  $('preview-problem').hidden = true;
  $('preview').hidden = false;
  $('preview').src = 'api/view?id=' + encodeURIComponent(current.id) + '&revision=' + encodeURIComponent(revision.id);
  $('preview-dialog').showModal();
}
function loadHistory() {
  return api('api/history?id=' + encodeURIComponent(current.id));
}
// The history list could not be fetched; it is asked for again on recovery.
var historyDown = false;
function renderHistory() {
  if ($('history').hidden || !current) return;
  var id = current.id;
  loadHistory().then(function (value) {
    if (!current || current.id !== id) return;
    historyDown = false;
    done('history');
    var list = $('revisions');
    list.replaceChildren();
    value.revisions.forEach(function (revision, index) {
      var item = el('li', 'rev' + (index === 0 ? ' head' : ''));
      var who = authorName(revision.actor);
      item.append(el('b', '', revisionName(revision, index, value.revisions.length)),
        el('p', 'eyebrow', when(revision.at) + ' · ' + who));
      var actions = el('div', 'actions');
      var changes = button(t('changes'), function () {
        var shown = item.querySelector('.changes');
        if (shown) { shown.remove(); changes.setAttribute('aria-expanded', 'false'); return; }
        api('api/diff?id=' + encodeURIComponent(id) + '&revision=' + encodeURIComponent(revision.id)).then(function (diff) {
          item.append(changesList(diff));
          changes.setAttribute('aria-expanded', 'true');
        }).catch(fail);
      });
      changes.setAttribute('aria-expanded', 'false');
      actions.append(button(t('preview'), function () { preview(revision); }), changes);
      if (index > 0 && !current.blocked) actions.append(button(t('restore'), function () { restore(revision); }));
      item.append(actions);
      list.append(item);
    });
  }).catch(function (error) {
    if (cloud && current && current.id === id) {
      historyDown = true;
      $('revisions').replaceChildren(el('li', 'rev', t('historyDown')));
    }
    fail(error, 'history');
  });
}
function toggleHistory(show, quiet) {
  $('history').hidden = !show;
  document.body.classList.toggle('with-history', show);
  $('history-toggle').setAttribute('aria-expanded', String(show));
  if (quiet) return;
  if (show) { renderHistory(); $('history-close').focus(); } else $('history-toggle').focus();
}

var naming = null;
function nameError(text, detail) {
  $('name-error').textContent = text;
  $('name-more').hidden = !detail;
  $('name-detail').textContent = detail || '';
}
function nameDialog(mode) {
  naming = mode;
  var form = $('name-form');
  var renaming = mode === 'rename';
  var copying = mode === 'copy';
  $('name-title').textContent = t(copying ? 'copyHeading' : renaming ? 'renameTitle' : 'newDocument');
  $('name-submit').textContent = t(copying ? 'copyCreate' : renaming ? 'rename' : 'create');
  $('title-field').hidden = renaming;
  $('path-field').hidden = copying;
  form.elements.path.required = !copying;
  nameError('');
  form.reset();
  if (renaming) form.elements.path.value = current.path;
  $('name-dialog').showModal();
  (renaming ? form.elements.path : form.elements.title).focus();
}
// The title for a copy, or null when the person makes none.
var copyDone = null;
function askCopyTitle(title) {
  var suggested = t('copyTitle', title).slice(0, 200);
  return new Promise(function (resolve) {
    if (copyDone) copyDone(null);
    copyDone = resolve;
    if ($('name-dialog').open) $('name-dialog').close();
    nameDialog('copy');
    var input = $('name-form').elements.title;
    input.value = suggested;
    input.select();
  });
}
function answerCopy(title) {
  var done = copyDone;
  copyDone = null;
  if (done) done(title);
}
// Closing reports later than a submit, which has already answered by then.
$('name-dialog').addEventListener('close', function () {
  if (!$('name-dialog').open) answerCopy(null);
});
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
  if (naming === 'copy') {
    var title = form.elements.title.value.trim() || t('copyTitle', (current.info && current.info.title) || '');
    answerCopy(title);
    $('name-dialog').close();
    return;
  }
  var path = form.elements.path.value.trim();
  if (!/\\.(ya?ml|json)$/i.test(path)) path += '.yaml';
  var renaming = naming === 'rename';
  var send = renaming
    ? api('api/rename', { id: current.id, opened: current.path, path: path })
    : api('api/create', { path: path, title: form.elements.title.value, lang: lang });
  send.then(function (reply) {
    if (reply.status !== 'saved') { nameError(reason(reply), reply.message); return null; }
    $('name-dialog').close();
    return open(reply.id, renaming, '');
  }).catch(function (error) { nameError(error.message, error.detail); });
});

function syncExport() {
  var form = $('export-form');
  $('history-choice').disabled = form.elements.kind.value !== 'editable';
  $('export-revisions').hidden = form.elements.history.value !== 'some';
}
$('export-form').addEventListener('change', syncExport);
// The file cannot be exported: say why and let a saved version be chosen
// instead, the last good one first.
function chooseVersion() {
  var path = current.path;
  return loadHistory().then(function (value) {
    var reasonText = current.blocked ? t('exportBlocked', path, standing(current.blocked))
      : t(current.status === 'missing' ? 'exportMissing' : 'exportInvalid', path);
    $('export-refused').textContent = reasonText;
    var list = $('export-saved');
    list.replaceChildren();
    value.revisions.forEach(function (revision, index) {
      var label = el('label', 'choice');
      var pick = el('input');
      pick.type = 'radio';
      pick.name = 'revision';
      pick.value = revision.id;
      pick.checked = index === 0;
      var name = revisionName(revision, index, value.revisions.length) + ' · ' + when(revision.at);
      label.append(pick, el('span', '', index === 0 ? t('lastGood', name) : name));
      var item = el('li');
      item.append(label);
      list.append(item);
    });
    $('export-from').hidden = false;
    var first = list.querySelector('input');
    if (first) first.focus();
  });
}
$('export').addEventListener('click', function () {
  $('export-form').reset();
  $('export-from').hidden = true;
  $('export-saved').replaceChildren();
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
    if (current.status === 'invalid' || current.status === 'missing') return chooseVersion();
    return null;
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
  var picked = !$('export-from').hidden && form.querySelector('input[name="revision"]:checked');
  download('api/export?id=' + encodeURIComponent(current.id) + '&path=' + encodeURIComponent(current.path) + '&kind=' + kind + '&history=' + encodeURIComponent(history_)
    + (picked ? '&revision=' + encodeURIComponent(picked.value) : ''))
    .then(function (leftOut) {
      done('export');
      $('export-dialog').close();
      if (leftOut) toast(t('exportedPartly', leftOut));
      else toast(t(picked ? 'exportedVersion' : dirty() ? 'exportedSaved' : 'exported'));
    })
    .catch(function (error) {
      // The file changed under the open dialog: offer the saved versions.
      if (!picked && (error.code === 'DOC_FILE_INVALID' || error.code === 'DOC_FILE_MISSING')) {
        current.status = error.code === 'DOC_FILE_MISSING' ? 'missing' : 'invalid';
        return chooseVersion().catch(fail);
      }
      $('export-dialog').close();
      fail(error, 'export');
      return null;
    });
});
// Fetched first, so a refusal is explained instead of being saved as a file.
function download(path) {
  return fetch(path).then(function (response) {
    if (!response.ok) return response.json().then(function (value) { throw refusal(value); });
    var name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') || '');
    return response.blob().then(function (blob) {
      var link = el('a');
      link.href = URL.createObjectURL(blob);
      link.download = name ? name[1] : 'page.html';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
      return response.headers.get('x-ak-left-out');
    });
  }, function () { throw new Error(t('notRunning')); });
}

document.querySelectorAll('[data-close]').forEach(function (node) {
  node.addEventListener('click', function () { node.closest('dialog').close(); });
});
$('new').addEventListener('click', function () { nameDialog('new'); });
function importAs(html, stem, n) {
  return api('api/import', { html: html, path: stem + (n > 1 ? '-' + n : '') + '.yaml' }).catch(function (error) {
    if (n < 20 && (error.code === 'ALREADY_EXISTS' || error.code === 'NAME_HELD')) return importAs(html, stem, n + 1);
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
    if (reply.status !== 'saved') { refused(reply); return null; }
    toast(reply.rejected ? t('importedPartly', reply.rejected) : t('imported'));
    return open(reply.id);
  }).catch(function (error) {
    if (/^SPEC_/.test(error.code)) toast(t('errorImport'), null, error.detail);
    else fail(error);
  });
});
$('rename').addEventListener('click', function () {
  if (dirty()) { toast(t('saveBeforeRename')); return; }
  nameDialog('rename');
});
$('reload').addEventListener('click', function () { if (current) open(current.id, true); });
$('replace').addEventListener('click', replaceFile);
$('open-likely').addEventListener('click', function () {
  api('api/document?id=' + encodeURIComponent(this.dataset.path)).then(function (info) {
    return open(info.id, false, info.path);
  }).catch(fail);
});
$('recover').addEventListener('click', recoverHistory);
$('write').addEventListener('click', write);
$('problem-reload').addEventListener('click', function () { if (current) open(current.id, true); });
$('conflict-hide').addEventListener('click', function () {
  hideConflict();
  // The button that held focus is gone with the panel.
  if (!$('write').hidden) $('write').focus();
  else if (frame) frame.focus();
});
$('keep-text').addEventListener('click', function () { if (editor()) copier()(); });
$('retry').addEventListener('click', retry);
$('said-close').addEventListener('click', unsay);
// Reloading shows theirs; the text typed here stays a draft the editor offers back.
$('conflict-show').addEventListener('click', function () { if (current) open(current.id, true); });
function showList(shown) {
  document.body.classList.toggle('list-open', shown);
  $('list-toggle').setAttribute('aria-expanded', String(shown));
}
$('list-toggle').addEventListener('click', function () {
  var shown = !document.body.classList.contains('list-open');
  showList(shown);
  if (shown) $('q').focus();
});
// On a narrow screen the open list pushes the page down, so it closes once the
// keyboard leaves it. A pointer is left alone: closing under it would move the
// control being pressed.
var pressing = false;
var moved = null;
document.addEventListener('pointerdown', function () { pressing = true; });
document.addEventListener('pointerup', function () { setTimeout(function () { pressing = false; }); });
document.addEventListener('pointercancel', function () { pressing = false; });
document.addEventListener('focusin', function (event) {
  if (event.target !== frame) moved = event.target;
  // The frame is skipped: the editor focuses itself while a document loads.
  if (pressing || event.target === frame || event.target === $('list-toggle') || $('sidebar').contains(event.target)) return;
  if (document.body.classList.contains('list-open') && !event.target.closest('dialog')) showList(false);
});
function translate() {
  document.documentElement.lang = lang;
  [['data-t', function (node, text) { node.textContent = text; }],
   ['data-t-label', function (node, text) { node.setAttribute('aria-label', text); }],
   ['data-t-ph', function (node, text) { node.placeholder = text; }],
   ['data-t-title', function (node, text) { node.title = text; }]].forEach(function (rule) {
    document.querySelectorAll('[' + rule[0] + ']').forEach(function (node) {
      rule[1](node, t(node.getAttribute(rule[0])));
    });
  });
  if (frame) frame.title = t('editorFrame');
  // The title was just overwritten by the placeholder; put the document back.
  if (current && current.info) setHead(current.info);
}
$('language').addEventListener('click', function () {
  lang = lang === 'vi' ? 'en' : 'vi';
  try { localStorage.setItem('ak-docs-lang', lang); } catch (error) {}
  translate();
  renderList();
  renderConflict();
  // Said in the language just left.
  unsay();
  if (cloud) refreshList();
  if (!current || choice) return;
  var marker = frame && frame.contentDocument.getElementById('ak-edit-host');
  if (marker && !dirty() && JSON.parse(marker.textContent).follows) {
    // Unchanged and without a locale of its own: show the editor in this language.
    open(current.id, true).then(function () { $('language').focus(); });
    return;
  }
  dismiss();
  api('api/document?id=' + encodeURIComponent(current.id)).then(function (info) {
    setHead(info);
    report(info);
    if (current.broken && openable(info)) showPanel(info.path, t('requestFailed'), t('nextRetry'), current.broken);
    refreshList().then(renderHistory);
  }).catch(fail);
});
$('history-toggle').addEventListener('click', function () { toggleHistory($('history').hidden); });
$('history-close').addEventListener('click', function () { toggleHistory(false); });
$('theme').addEventListener('click', function () {
  var root = document.documentElement;
  var dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  paint(frame);
  paint($('preview'));
});
// Every Cloud draft this browser keeps, for whichever account typed it.
var CLOUD_DB = 'ak-render-cloud-';
function namedDrafts() {
  try { return JSON.parse(localStorage.getItem('ak-render:cloud-dbs')) || []; } catch (error) { return []; }
}
// Remembered for a browser that cannot list its databases.
function knowDrafts(scope) {
  var names = namedDrafts();
  if (!scope || names.indexOf(CLOUD_DB + scope) >= 0) return;
  try { localStorage.setItem('ak-render:cloud-dbs', JSON.stringify(names.concat(CLOUD_DB + scope))); } catch (error) {}
}
// Resolves 'all', 'held' when another tab keeps one open, or 'unknown' when
// there is no way to tell what there is to delete.
function deleteCloudDrafts() {
  var names = window.indexedDB.databases
    ? indexedDB.databases().then(function (found) {
        return found.map(function (item) { return item.name; })
          .filter(function (name) { return name.indexOf(CLOUD_DB) === 0; });
      })
    : Promise.resolve(namedDrafts());
  return names.then(function (found) {
    if (!found.length && !window.indexedDB.databases) return 'unknown';
    return Promise.all(found.map(function (name) {
      return new Promise(function (resolve) {
        var request = indexedDB.deleteDatabase(name);
        request.onsuccess = function () { resolve(true); };
        // Another Studio tab holds it open.
        request.onerror = request.onblocked = function () { resolve(false); };
      });
    })).then(function (deleted) {
      Object.keys(localStorage).forEach(function (key) {
        if (key.indexOf('ak-render:cloud-journal:') === 0 || (key.indexOf('ak-render:draft-held:') === 0 && key.indexOf('|/drafts/cloud/') >= 0)) localStorage.removeItem(key);
      });
      return deleted.every(Boolean) ? 'all' : 'held';
    });
  });
}
function discardDrafts() {
  ask(t('discardTitle'), t('discardText'), t('discardYes')).then(function (yes) {
    if (!yes) return null;
    // The page goes first, so it cannot write its draft back afterwards.
    var open_ = frame && current;
    // A page still loading would keep a database open.
    abandon();
    if (frame) { frame.remove(); frame = null; }
    return deleteCloudDrafts().then(function (outcome) {
      var reopened = open_ ? open(current.id, true, undefined, true) : Promise.resolve();
      return reopened.then(function () {
        if (outcome === 'all') { done('discard'); toast(t('discardedDrafts')); }
        else say(t(outcome === 'held' ? 'discardBlocked' : 'discardUnknown'), '', 'discard');
      });
    });
  }).catch(fail);
}
$('discard-drafts').hidden = !cloud;
$('discard-drafts').addEventListener('click', discardDrafts);
function refusedCode(node) {
  try { return JSON.parse(node.contentDocument.body.textContent).code; } catch (error) { return ''; }
}
// A route that refuses answers in JSON; say it properly instead of framing it.
function refusedPage(node) {
  var page = node.contentDocument;
  if (!page || page.contentType !== 'application/json') return null;
  try { return JSON.parse(page.body.textContent).message || page.body.textContent; } catch (error) { return page.body.textContent; }
}
$('preview').addEventListener('load', function () {
  var detail = refusedPage($('preview'));
  var box = $('preview-problem');
  box.replaceChildren();
  if (detail !== null) box.append(el('p', '', t('requestFailed')), technical(detail));
  box.hidden = detail === null;
  $('preview').hidden = detail !== null;
  paint($('preview'));
});
var searchTimer = 0;
$('q').addEventListener('input', function () {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshList, cloud ? 500 : 150);
});
document.addEventListener('keydown', function (event) {
  var typing = /INPUT|TEXTAREA/.test(event.target.tagName);
  if (event.key === '/' && !typing && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    $('q').focus();
  } else if (event.key === 'Escape' && !$('history').hidden && !document.querySelector('dialog[open]')) {
    toggleHistory(false);
  } else if (event.key === 'Escape' && document.body.classList.contains('list-open') && !document.querySelector('dialog[open]')) {
    showList(false);
    $('list-toggle').focus();
  } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && (event.target === $('q') || event.target.classList.contains('doc'))) {
    var items = Array.prototype.slice.call(document.querySelectorAll('.doc'));
    var at = items.indexOf(event.target);
    var next = items[event.key === 'ArrowDown' ? at + 1 : at - 1] || (at === 0 ? $('q') : null);
    if (next) { event.preventDefault(); next.focus(); }
  }
});
window.addEventListener('beforeunload', function (event) {
  var page = editor();
  if (page && page.unstored()) event.preventDefault();
});
// Each look at a Cloud document is a request against the caller's limit.
setInterval(poll, cloud ? 30000 : 3000);
if (cloud) {
  window.addEventListener('focus', poll);
  window.addEventListener('online', poll);
}
translate();
refreshList().then(function () { if (!listDown) openFirst(); });
})();
`;
