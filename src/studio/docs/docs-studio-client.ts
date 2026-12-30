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
var ERRORS = { REVISION_CONFLICT: 'errorConflict', PERMISSION_DENIED: 'errorDenied', READ_DENIED: 'errorUnreadable', ALREADY_EXISTS: 'errorExists', NAME_HELD: 'errorHeld', LOCKED: 'errorLocked', PATH_NOT_ALLOWED: 'errorPath', WRONG_DOCUMENT: 'errorWrong', TOO_DEEP: 'errorDeep', FILE_BLOCKED: 'errorBlocked', INVALID_DOCUMENT: 'errorInvalid', SPEC_VALIDATION_ERROR: 'errorInvalid', DOCUMENT_NOT_FOUND: 'errorGone', IO_ERROR: 'errorIo', TOO_LARGE: 'problemLarge', TOO_MANY_COPIES: 'errorCopies', DECK_DOCUMENT: 'deckOnly', NETWORK: 'errorOffline', REDIRECT: 'errorOffline', DOC_UNAVAILABLE: 'errorUnavailable', RATE_LIMITED: 'errorBusy', UNAUTHENTICATED: 'errorSignIn', DOC_FORBIDDEN: 'errorNotAllowed', DOC_QUOTA: 'errorQuota', BAD_RESPONSE: 'errorAnswer', DOC_NOT_FOUND: 'errorGone', DOC_REJECTED: 'errorInvalid', DOC_CONFLICT: 'errorConflict' };
// Cloud did not answer usefully; asking again later may work.
var AWAY = { NETWORK: true, REDIRECT: true, DOC_UNAVAILABLE: true, BAD_RESPONSE: true };
// A refusal in the person's language. The server's own English is never part of
// the sentence; it travels as the technical detail.
function reason(value) {
  // Deleting a block a drawing links to is the one invalid document that a
  // person can make by editing, so it is named.
  if (String(value.message).indexOf('or delete this drawing') >= 0) return t('errorDrawingLink');
  if (value.code === 'EXPORT_REFUSED') return t('errorExportRefused', value.message);
  var file = { lost: 'errorBlockedLost', sealed: 'errorBlockedSealed' }[value.file];
  return t((value.heldDeck && 'errorHeldDeck') || file || ERRORS[value.code] || 'requestFailed', value.held);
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
// Counts what the person asked to see: a late answer opens nothing once it moved.
var picks = 0;
// What the person asked to see that is not on screen yet: from the press,
// through any question it raises, until it is accepted, fails or is withdrawn.
var intent = null;
var discarding = false;
function pending() { return Boolean(intent) || Boolean(choice); }
var DIALOGS = ['confirm-dialog', 'name-dialog', 'export-dialog', 'preview-dialog'];
function asked() { return DIALOGS.some(function (name) { return $(name).open; }); }
var docs = [];
var toastTimer = 0;
var toastUntil = 0;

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
// Counts what this page has asked Studio to change, when asked and when
// answered: what a look at the file found before either is out of date.
var changes = 0;
function api(path, body, signal) {
  var init = body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ak-docs': session },
    body: JSON.stringify(body)
  };
  if (signal) init.signal = signal;
  var change = body === undefined ? 0 : 1;
  changes += change;
  return fetch(path, init).then(function (response) {
    changes += change;
    return response.json().then(function (value) {
      if (!response.ok) throw refusal(value);
      return value;
    });
  }, function () {
    changes += change;
    var error = new Error(t('notRunning'));
    // Nothing answered at all.
    error.stopped = true;
    throw error;
  });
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
  var time = action || detail ? 12000 : 5000;
  toastUntil = Date.now() + time;
  toastTimer = setTimeout(hide, time);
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
// One question at a time: an open one is never rewritten, and its answer is its
// own. Only something the person just did may ask.
function ask(title, text, yes, copy, owner) {
  if (asked()) return Promise.resolve(false);
  belong('confirm-dialog', owner || null);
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
  var key = { untracked: 'statusUntracked', changed: 'statusChanged', invalid: 'statusInvalid', missing: 'statusMissing', damaged: 'statusDamaged', unreadable: 'statusUnreadable', unrecorded: 'statusUnrecorded' }[status];
  return key && t(key);
}
// The document an action was pressed on. Its request and its answer use this
// and nothing that is on screen later.
function handle() {
  var info = current.info || {};
  return { id: current.id, path: current.path, base: current.base, status: current.status, blocked: current.blocked, title: info.title || current.path || current.id, page: frame };
}
function onScreen(h) { return Boolean(current) && current.id === h.id; }
// Still the document in front of the person, with no other one asked for.
function live(h) { return onScreen(h) && !pending(); }
// What became of an action whose document is no longer in front: said by name.
function outcome(h, text, failed, detail) {
  var said = t('aboutDoc', h.title, text);
  if (failed) say(said, detail, 'outcome');
  else toast(said);
}
function failFor(h, error, kind) {
  if (live(h)) fail(error, kind);
  else outcome(h, error.name === 'Error' ? error.message : t('requestFailed'), true, error.detail || String(error));
}
function refusedFor(h, reply) {
  if (live(h)) refused(reply);
  else outcome(h, reason(reply), true, reply.message);
}
// The open page's words, to tell whether they changed since the person agreed
// to leave them behind.
function words() {
  try { return JSON.stringify(editor().spec()); } catch (error) { return ''; }
}
// Shows what an action wrote. \`agreed\` is the words the person was asked about,
// and \`revision\` the one the action made.
function reopen(h, agreed, revision) {
  if (!onScreen(h)) return null;
  current.own = { revision: revision || current.base };
  current.due = true;
  current.agreed = agreed;
  takeDue();
}
function reloadable() {
  return !dirty() || (Boolean(current.agreed) && words() === current.agreed);
}
// A reload the shown document is owed is settled in one place, a look at the
// file, which first takes in how the file now stands. So a reload that fails is
// tried again no sooner than the next look.
function takeDue() {
  if (current && current.due) poll();
}
// Behind an open question or a choice on its way, the reload goes on waiting.
function takeOwed() {
  if (!pending() && !asked()) open(current.id, true, '', true, true);
}
// Nothing stands in the file's place, so its page can be loaded again.
function sound(info) {
  return !info.blocked && ['invalid', 'missing', 'damaged', 'unreadable'].indexOf(info.status) < 0;
}
// What an action has just said stays up beside the offer, for no longer than it
// would have. A way out already offered for the file is left standing.
function offerReload() {
  var text = current.own ? t('bannerDone', (current.info && current.info.title) || current.path) : t('bannerChanged', current.path);
  if (!$('banner').hidden && (!$('replace').hidden || !$('recover').hidden)) return;
  if (!$('banner').hidden && !$('reload').hidden && $('banner-text').textContent === text) return;
  var node = $('toast');
  var up = !node.hidden;
  notice(text, '', 'reload');
  if (!up) return;
  node.hidden = false;
  toastTimer = setTimeout(function () { node.hidden = true; }, Math.max(0, toastUntil - Date.now()));
}
// A dialog belongs to the document it was opened on.
function belong(dialog, id) {
  $(dialog).akDoc = id;
  $(dialog).akBusy = false;
}
// Closes what was open for another document; true when a question went unanswered.
function closeStale(id) {
  var unanswered = false;
  DIALOGS.forEach(function (name) {
    var dialog = $(name);
    if (!dialog.open || !dialog.akDoc || dialog.akDoc === id) return;
    if (!dialog.akBusy && name !== 'preview-dialog') unanswered = true;
    dialog.akDoc = null;
    dialog.close();
  });
  return unanswered;
}
// The line under a title: the file, or in Cloud the revision.
function line(info) {
  var role = { manager: 'roleManager', editor: 'roleEditor', reviewer: 'roleReviewer', viewer: 'roleViewer' }[info.role];
  return cloud && info.revision ? t('cloudRevision', info.revision.id) + (role ? ' · ' + t(role) : '') : info.path;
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
    var label = statusLabel(info.status === 'untracked' && info.unwritable ? 'unrecorded' : info.status);
    if (label) {
      var pill = el('span', 'pill', label);
      // A file that cannot be written stays a warning, whatever its status.
      pill.dataset.status = info.unwritable ? 'unrecorded' : info.status;
      node.append(pill);
    }
    if (info.unversioned) node.append(el('span', 'eyebrow', t('unversioned')));
    node.addEventListener('click', function () { open(info.id, false, info.path); });
    item.append(node);
    list.append(item);
    if (focused === info.id) node.focus();
  });
  markOpening();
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
  var made = picks;
  return refreshList().then(function () {
    if (listDown) return;
    dismiss();
    if (pending() || made !== picks) return;
    if (!frame) {
      var again = current || wanted;
      if (again) open(again.id, true, again.path, true);
      else openFirst();
    } else poll();
    if (historyDown) renderHistory();
  });
}

function openable(info) {
  // A deck opens where Studio could draw it and save it back.
  return (!info.deck || info.editable === true || (cloud && info.readOnly)) && !info.unopened && info.status !== 'unreadable' && info.status !== 'damaged';
}
// A sound deck that cannot be drawn has no page, but its history, name and
// copies still work: a restore is how it gets its page back.
function kept(info) {
  return openable(info) || Boolean(info.deck && info.commands && !info.unwritable && !info.unopened && !info.blocked
    && ['clean', 'changed', 'untracked'].indexOf(info.status) >= 0);
}
function setHead(info) {
  // The list does not judge whether a deck opens; what its document said holds.
  if (info.deck && info.editable === undefined && frame && current && current.id === info.id) {
    info = Object.assign({}, info, { editable: true });
  }
  if (current && current.id === info.id) current.info = info;
  $('title').textContent = info.title;
  $('path').textContent = line(info);
  var usable = kept(info);
  ['history-toggle', 'rename', 'duplicate'].forEach(function (id) { $(id).disabled = !usable; });
  $('export').disabled = !openable(info) || info.canExport === false;
  $('review-toggle').hidden = !(cloud && info.deck && frame);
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
  next.akLang = lang;
  if (current && current.id === id) {
    next.akUnready = true;
    present(next);
  } else next.className = 'loading';
  $('frame-host').append(next);
  next.addEventListener('load', function () {
    paint(next);
    // A refusal is never shown as its JSON, whenever it arrives.
    if (refusedPage(next) !== null) next.className = 'loading';
  });
  return { page: next, loaded: new Promise(function (resolve) { next.addEventListener('load', resolve, { once: true }); }) };
}
// Makes a page, or none, the one on screen.
function present(next) {
  if (next) {
    next.className = '';
    next.title = t('editorFrame');
    paint(next);
  }
  if (frame === next) return;
  hideConflict();
  // A new frame rather than a navigation, so leaving never raises the browser's own prompt.
  if (frame) frame.remove();
  frame = next;
}
// Whether this page takes its language from Studio and was built in another.
function outdated(page) {
  if (!page || page.akLang === lang) return false;
  var marker = page.contentDocument && page.contentDocument.getElementById('ak-edit-host');
  return Boolean(marker) && JSON.parse(marker.textContent).follows;
}
// What is loading, said once it takes long enough to be noticed.
var openingTimer = 0;
var openingShown = false;
var openingSince = 0;
var passingTimer = 0;
function markOpening() {
  document.querySelectorAll('.doc').forEach(function (node) {
    var busy = openingShown && choice && node.dataset.id === choice.id;
    if (busy) node.setAttribute('aria-busy', 'true');
    else node.removeAttribute('aria-busy');
  });
}
function renderOpening() {
  if (!openingShown || !choice) return;
  clearTimeout(passingTimer);
  $('opening').classList.remove('passing');
  $('opening-text').textContent = t('opening', choice.name);
  $('stay').textContent = current ? t('stayHere') : t('cancel');
  // A reload of the open document has nothing else to stay on.
  $('stay').hidden = Boolean(current) && current.id === choice.id;
  $('opening').hidden = false;
  markOpening();
}
function announceOpening() {
  clearTimeout(openingTimer);
  openingTimer = setTimeout(function () {
    openingShown = true;
    openingSince = Date.now();
    renderOpening();
  }, 300);
}
function closeOpening() {
  clearTimeout(passingTimer);
  $('opening').hidden = true;
  $('opening-text').textContent = '';
}
// A bar that was up when the document arrived stays long enough to be read,
// over the page and in nobody's way. Otherwise it goes at once.
function endOpening(arrived) {
  clearTimeout(openingTimer);
  var shown = openingShown;
  openingShown = false;
  markOpening();
  // Its button goes, so focus moves to the page; a document to write in then
  // takes it on to Write.
  if ($('opening').contains(document.activeElement)) {
    $('stage').focus();
    moved = null;
  }
  if (!arrived) { closeOpening(); return; }
  if (!shown) return;
  $('stay').hidden = true;
  $('opening').classList.add('passing');
  clearTimeout(passingTimer);
  passingTimer = setTimeout(closeOpening, Math.max(0, 500 - (Date.now() - openingSince)));
}
// Focus on something that was hidden or made inert would fall to the page.
function keepFocus() {
  var at = document.activeElement;
  if (at && at !== document.body && !(at === frame && frame.inert) && at.getClientRects().length) return;
  $('stage').focus();
  moved = null;
}
function abandon() {
  if (!choice) return;
  if (choice.page && choice.page !== frame) choice.page.remove();
  choice = null;
  endOpening();
}
// Nothing replaced what was on screen: it is as it was, and still watched.
// \`failed\` names the document whose loading just failed.
function putBack(failed) {
  if (!current) { keepFocus(); return; }
  if (frame && refusedPage(frame) !== null) present(null);
  if (frame) frame.inert = false;
  // A reload this interrupted, or a language changed meanwhile, is finished now.
  var owed = failed !== current.id;
  if (owed && !current.due && outdated(frame) && !dirty() && !asked()) {
    open(current.id, true, undefined, true, true);
    return;
  }
  if (frame) {
    if (frame.akUnready && current.writable && editor()) { frame.akUnready = false; standBy(); }
    else $('write').hidden = !current.writable;
  }
  keepFocus();
  refreshList().then(renderHistory);
  // Not after its own reload failed: that waits for the next look.
  if (owed) poll();
}
// Leaves the choice in flight for the document that is on screen.
function stay() {
  picks += 1;
  intent = null;
  abandon();
  putBack();
  if (!$('write').hidden) $('write').focus();
}
// The path is the file the person chose; left out, it stays the open one's.
// \`quiet\` is a reload Studio owes: it is not the person asking for something,
// it never asks anything, and it leaves what was said standing.
function open(id, force, path, consented, quiet) {
  if (quiet && (pending() || asked())) return null;
  // A reload follows the file wherever it now is.
  if (quiet) path = '';
  else if (path === undefined) path = current && current.id === id ? current.path : '';
  var pick = quiet ? picks : ++picks;
  // An earlier choice must not arrive behind the question about this one.
  var dropped = Boolean(choice);
  abandon();
  var mine = { id: id, path: path, name: '', page: null };
  if (!quiet) intent = mine;
  var from = current;
  var leaving = current && current.id !== id && !force && dirty();
  var owner = current && current.id;
  // Anything that drops the page asks first when its words could not be stored.
  var ready = consented ? Promise.resolve(true) : unstored().then(function (lost) {
    if (lost) return ask(t(leaving ? 'leaveTitle' : 'reloadTitle'), t('lostText'), t(leaving ? 'leaveLose' : 'reloadLose'), copier(), owner);
    return leaving ? ask(t('leaveTitle'), t('leaveText'), t('leave'), null, owner) : true;
  });
  var named = docs.filter(function (item) { return item.id === id; })[0];
  var name = (named && named.title) || (from && from.id === id && from.info && from.info.title) || id;
  mine.name = name;
  var started = false;
  var accepted = false;
  return ready.then(function (go) {
    if (pick !== picks) return null;
    if (!go) {
      if (intent === mine) intent = null;
      if (dropped) putBack();
      else takeDue();
      return null;
    }
    abandon();
    choice = mine;
    started = true;
    wanted = null;
    // A reload is owed until it is accepted, however it is interrupted.
    if (current && current.id === id) {
      current.due = true;
      if (!quiet) current.agreed = words();
    }
    // No more typing into a page that is being left, so its draft is final.
    if (frame) frame.inert = true;
    var flush = editor() ? Promise.resolve(editor().flushDraft()).catch(function () {}) : Promise.resolve();
    return flush.then(function () {
      if (choice !== mine) return null;
      if (!quiet) unsay();
      $('write').hidden = true;
      // Closed on choosing, not on arrival: a list opened while loading stays.
      // A reload Studio owes was not chosen, so it leaves the list alone.
      if (!quiet) showList(false);
      keepFocus();
      moved = null;
      announceOpening();
      return api('api/document?id=' + encodeURIComponent(id))
        // Another document chosen meanwhile wins.
        .then(function (info) { return choice === mine ? info : null; });
    }).then(function load(info) {
      if (!info) return null;
      if (path && info.path !== path) {
        intent = null;
        abandon();
        putBack(id);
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
        var page = mine.page;
        var broken = page ? refusedPage(page) : null;
        var code = broken !== null ? refusedCode(page) : '';
        var down = cloud && broken !== null && AWAY[code];
        // A page that never arrived does not push another document off the screen.
        if (current && current.id !== id && (down || (cloud && code === 'RATE_LIMITED'))) {
          throw refusal(JSON.parse(page.contentDocument.body.textContent));
        }
        // A role changed during loading. The page must have exactly the
        // capabilities of the grant Studio just confirmed for this document.
        var marker = cloud && info.deck && page && page.contentDocument.getElementById('ak-edit-host');
        if (broken === null && (outdated(page) || (marker && JSON.parse(marker.textContent).role !== info.role))) {
          page.remove();
          if (frame === page) frame = null;
          mine.page = null;
          return load(info);
        }
        if (broken !== null) {
          page.remove();
          if (frame === page) frame = null;
          page = null;
        }
        accepted = true;
        accept(info, page, broken, down);
        choice = null;
        if (intent === mine) intent = null;
        endOpening(true);
        if (down) { away(broken); keepFocus(); return refreshList(); }
        // A history damaged meanwhile has its own banner and way out.
        if (broken !== null && openable(info)) showPanel(info.path, t('requestFailed'), t('nextRetry'), broken);
        // A document opens ready to write in, with nothing taking keystrokes yet.
        // What cannot be saved can still be typed: it stays as a draft.
        current.writable = !info.deck && Boolean(editor()) && (info.status === 'clean' || Boolean(info.unrecorded));
        if (page) page.akUnready = false;
        var ready = current.writable ? standBy() : Promise.resolve(keepFocus());
        return ready.then(refreshList).then(renderHistory);
      });
    });
  }).catch(function (error) {
    if (accepted) { fail(error); return; }
    // A later choice has taken over; this one's failure is no longer news.
    if (pick !== picks) return;
    if (intent === mine) intent = null;
    if (started) {
      // A reload that failed was not agreed to for later.
      if (current && current.id === id) current.agreed = '';
      abandon();
      putBack(id);
    }
    if (!current) {
      var later = cloud && (AWAY[error.code] || error.code === 'RATE_LIMITED');
      if (later) wanted = { id: id, path: path };
      else refreshList();
    }
    // A reload Studio owed is retried by the next look, without a word.
    if (quiet && current) return;
    if (cloud) openFailed(error, name);
    else fail(error);
  }).finally(sendQueued);
}
// The one moment the document on screen changes, with all that belonged to it.
function accept(info, page, broken, down) {
  var changed = Boolean(current) && current.id !== info.id;
  // Hiding what stood for the last page is not the person moving on.
  var held = moved;
  var unanswered = closeStale(info.id);
  if (changed) {
    $('revisions').replaceChildren();
    historyDown = false;
  }
  dismiss();
  $('problem').hidden = true;
  moved = held;
  if (!page && !kept(info)) toggleHistory(false, true);
  present(page);
  $('welcome').hidden = true;
  current = { id: info.id };
  current.base = info.revision && info.revision.id;
  // An edit while the iframe was loading does not move its base revision.
  var marker = cloud && info.deck && page && page.contentDocument.getElementById('ak-edit-host');
  if (marker) current.base = JSON.parse(marker.textContent).base;
  if (changed || !info.deck) showReviews(false);
  current.path = info.path;
  current.status = info.status;
  current.blocked = info.blocked;
  current.reason = info.reason;
  current.stamp = info.stamp;
  current.content = info.content;
  current.unrecorded = Boolean(info.unrecorded);
  current.broken = down ? null : broken;
  setHead(info);
  document.body.classList.add('doc-open');
  history.replaceState(null, '', '#' + encodeURIComponent(info.id));
  report(info);
  if (unanswered) toast(t('nothingDone'));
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
// A deck does not open here. What is wrong with it, if anything, and the
// commands that run as written.
function showDeck(info) {
  var commands = (info.commands || []).join('\\n\\n');
  var first = (info.problems || [])[0];
  var sound = info.status === 'clean' || info.status === 'untracked' || info.status === 'changed';
  if (sound && !first && !info.blocked) {
    var about = info.unwritable ? 'nextDeckSealed' : info.undrawable ? 'nextDeckCheck' : 'nextDeck';
    return showPanel(info.path, t('deckOnly'), t(about) + '\\n\\n' + commands, '');
  }
  var found = info.problems || info.reason ? explain(info) : null;
  var text = info.blocked ? t('bannerBlocked', info.path, standing(info.blocked))
    : first && first.code !== 'SPEC_PARSE_ERROR' ? t('deckProblem', first.path + ': ' + first.message)
    : found ? found.text
    : t(info.status === 'missing' ? 'deckMissing' : info.status === 'damaged' ? 'bannerDamaged' : 'deckInvalid', info.path);
  var how = info.status === 'missing' || info.status === 'damaged' ? 'nextDeckRun' : 'nextDeckFix';
  // A damaged history waits for the file to be there and to validate.
  if (info.status === 'damaged' && info.file) how = info.file === 'missing' ? 'nextDeckRecreate' : 'nextDeckFixFirst';
  var next = info.blocked ? t('nextFix') : t(how, info.path) + '\\n\\n' + commands;
  // Recovering and restoring write, so a sealed folder comes before them.
  if (info.unwritable && (info.status === 'missing' || info.status === 'damaged')) {
    // A deck has no editor here, so no text of the person's to download.
    text = t(info.status === 'missing' ? 'deckMissingSealed' : 'bannerDamagedSealed', info.path);
    next = commands;
  }
  showPanel(info.path, text, next, found ? found.detail : '');
}
// What is wrong with the open file, if anything: a panel when there is no page
// to show, a banner above the page otherwise.
function report(info) {
  // A deck with an editor on screen is spoken of above it, as a page is.
  if (info.deck && !frame) showDeck(info);
  else if (info.unopened || info.status === 'unreadable') showProblem(info);
  else if (info.status !== 'clean' || current.renamed || info.unwritable) showBanner(info);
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
  var made = current.own ? current.own.revision : current.base;
  var renamed = current.renamed && info.status === 'clean' && info.revision && info.revision.id === made;
  // Shown as it is, and nothing has happened to the file since.
  var unwritable = info.unrecorded && !current.renamed && info.revision.id === made;
  // Nothing has happened to the file, and nothing can be saved to it.
  var sealed = unwritable || Boolean(info.unwritable && info.status === 'clean' && !current.renamed && info.revision && info.revision.id === made);
  // What would be written over the file, or its history, cannot be.
  var stuck = info.unwritable && { invalid: 'bannerInvalidSealed', missing: 'bannerMissingSealed', damaged: 'bannerDamagedSealed' }[info.status];
  // A file that may be this one under another name is offered before writing
  // over. Of several, all are named and none is singled out.
  var others = info.status === 'missing' && !info.blocked && info.noteFiles || [];
  var likely = others.length === 1 && others[0];
  var names = others.slice(0, 3).join(', ') + (others.length > 3 ? ' ' + t('andMore', others.length - 3) : '');
  var text = info.blocked ? t(info.unwritable ? 'bannerBlockedSealed' : 'bannerBlocked', info.path, standing(info.blocked))
    : renamed ? t('bannerRenamed', current.renamed, info.path)
    : others.length ? t(likely ? 'bannerMoved' : 'bannerSeveral', info.path, names) + ' ' + t(noteReason(info.note))
    : sealed ? t(current.draftLost ? 'bannerUnrecordedNoDraft' : 'bannerUnrecorded', info.path)
    : t(stuck || key, info.path) + (found ? ' ' + found.text : '');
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
  $('replace').hidden = info.blocked !== undefined || Boolean(info.unwritable) || (info.status !== 'invalid' && info.status !== 'missing');
  $('recover').hidden = Boolean(info.unwritable) || info.status !== 'damaged' || info.blocked !== undefined;
  // A rename needs no reload of its own; one already owed is still offered.
  $('reload').hidden = (renamed && !current.due) || (sealed && !current.due) || info.status === 'damaged' || Boolean(stuck && info.status === 'missing');
  $('keep-text').hidden = !((sealed || (stuck && !info.blocked)) && editor());
  $('retry').hidden = true;
  $('banner').hidden = false;
  if (sealed) checkDraft(info);
}
// The banner promises a draft only while one can be read back, and says so
// before anything is typed where the browser keeps drafts for this tab only.
function checkDraft(info) {
  var doc = current;
  var page = editor();
  unstored().then(function (lost) {
    var kept = page && page.history && page.history();
    lost = lost || Boolean(kept && kept.ready && kept.backend !== 'indexeddb');
    if (current !== doc || doc.draftLost === lost) return;
    doc.draftLost = lost;
    showBanner(info);
  });
}
function replaceFile() {
  if (!current || !editor()) return;
  var h = handle();
  var stored = h.page.contentWindow.akEditor;
  ask(t('replaceTitle'), t('replaceText', h.path), t('replace'), null, h.id).then(function (yes) {
    if (!yes || !onScreen(h) || frame !== h.page) return null;
    var spec = stored.spec();
    return api('api/save', { id: h.id, opened: h.path, spec: spec, base: h.base, overwrite: true }).then(function (reply) {
      if (reply.status !== 'saved') { refusedFor(h, reply); return null; }
      if (live(h)) toast(t('replaced'));
      else outcome(h, t('replaced'));
      return reopen(h, JSON.stringify(spec), reply.revision);
    });
  }).catch(function (error) { failFor(h, error); });
}
function recoverHistory() {
  if (!current) return;
  var h = handle();
  ask(t('recoverTitle'), t('recoverText'), t('recover'), null, h.id).then(function (yes) {
    if (!yes || !onScreen(h)) return null;
    return api('api/recover', { id: h.id, opened: h.path }).then(function (reply) {
      if (reply.status !== 'saved') { refusedFor(h, reply); return null; }
      if (live(h)) toast(t('recovered'));
      else outcome(h, t('recovered'));
      return reopen(h, '', reply.revision);
    });
  }).catch(function (error) { failFor(h, error); });
}
// The open document can lose its id while it is open: once a copy of its folder
// claims the same one, neither answers to it. The path still names the one that
// was clicked. Resolves the id it answers to now.
function follow(id, path) {
  return api('api/document?id=' + encodeURIComponent(path)).then(function (info) {
    if (!current || current.id !== id || current.path !== path) return info.id;
    current.id = info.id;
    if (frame && frame.akDoc.path === path) frame.akDoc.id = info.id;
    history.replaceState(null, '', '#' + encodeURIComponent(info.id));
    refreshList().then(renderHistory);
    return info.id;
  });
}
// One look at the open file is out at a time, and what asks for another
// meanwhile gets it when that one is back. One silent for half a minute no
// longer holds the next back; its answer still counts if it arrives first. One
// sent before a change can count no more, so it is given up at once.
var looking = null;
var lookAgain = false;
var looks = 0;
var heeded = 0;
function poll() {
  if (Date.now() < busyUntil || discarding) return;
  if (cloud && (listDown || wanted || (current && !frame)) && document.visibilityState === 'visible') { retry(); return; }
  // A page that could not be shown is tried again once its file changes.
  if (!pending() && current && current.stamp && !frame && !$('problem').hidden && document.visibilityState === 'visible') {
    var waiting = current;
    var made = picks;
    api('api/stamp?path=' + encodeURIComponent(waiting.path)).then(function (value) {
      if (current === waiting && made === picks && !pending() && value.stamp !== waiting.stamp) open(waiting.id, true, undefined, true, true);
    }).catch(function () {});
    return;
  }
  // A reload owed by a document with no page to follow is simply taken.
  if (current && current.due && (!frame || !current.base)) { takeOwed(); return; }
  // One owed by the person's own action is not left waiting for a hidden tab.
  if (!current || !current.base || !frame || (document.visibilityState !== 'visible' && !current.due)) return;
  if (looking && looking.doc === current) {
    if (looking.before !== changes) looking.stop.abort();
    else if (Date.now() - looking.at < 30000) { lookAgain = true; return; }
  }
  var doc = current;
  var id = current.id;
  var stop = new AbortController();
  var timer = setTimeout(function () { stop.abort(); }, 120000);
  var mine = looking = { doc: doc, at: Date.now(), before: changes, stop: stop };
  lookAgain = false;
  var look = ++looks;
  // Out of date once a later look was acted on, another page was accepted, or
  // something was changed since it was sent; after a change it is asked again.
  var overtaken = function () {
    if (stop.signal.aborted || look < heeded || current !== doc || current.id !== id) return true;
    // A change, or a choice on its way, holds the answer off: it is asked again.
    if (pending() || changes !== mine.before) { lookAgain = true; return true; }
    heeded = look;
    return false;
  };
  api('api/document?id=' + encodeURIComponent(id) + (doc.unrecorded ? '&content=1' : ''), undefined, stop.signal).then(function (info) {
    if (overtaken()) return;
    // A file never recorded is named after its time: with the same bytes it is
    // the revision and the file already open.
    if (current.unrecorded && current.content && info.content === current.content) {
      info.stamp = current.stamp;
      if (info.unrecorded && info.revision) info.revision.id = current.base;
    }
    if (cloud && info.deck && (current.revoked || current.info.role !== info.role || current.info.canExport !== info.canExport)) {
      var switchEditor = current.info.readOnly !== info.readOnly;
      current.revoked = false;
      setHead(info);
      if (switchEditor && !dirty()) { current.due = true; takeOwed(); return; }
      renderHistory();
    }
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
    // The folder can be written again and the file is as it was: the page is
    // loaded afresh, which records it. Unsaved words are asked about first.
    if (current.unrecorded && !info.unrecorded && info.status === 'clean' && info.stamp === current.stamp) {
      if (!dirty()) { current.due = true; takeOwed(); return; }
      notice(t(current.draftLost ? 'bannerWritableNoDraft' : 'bannerWritable', info.path), '', current.draftLost ? 'keep-text' : 'reload');
      return;
    }
    // Taken once nothing stands in the way. While unsaved words or the state of
    // the file hold it back, what that state is gets said instead.
    if (current.due && sound(info) && reloadable()) { takeOwed(); return; }
    // The conflict panel already says that there is a newer revision.
    var made = current.own ? current.own.revision : current.base;
    var newer = info.revision && info.revision.id !== made;
    var changed = $('conflict').hidden && (info.status !== 'clean' || current.renamed || newer || info.unwritable);
    if (current.due && $('conflict').hidden && info.status === 'clean' && !current.renamed && !newer) {
      hide('replace');
      hide('recover');
      offerReload();
    } else if (changed) showBanner(info);
    else dismiss();
    if (historyDown) renderHistory();
  }).catch(function (error) {
    if (overtaken()) return;
    if (cloud && AWAY[error.code]) { showOffline(); return; }
    if (cloud && error.code === 'DOC_NOT_FOUND') { gone(); return; }
    if (cloud && error.code === 'UNAUTHENTICATED') { signedOut(error.detail); return; }
    if (error.code !== 'DOCUMENT_NOT_FOUND') return;
    follow(id, current.path).catch(function () {
      if (!current || current.id !== id) return;
      notice(t('bannerGone', current.path));
      refreshList();
    });
  }).finally(function () {
    clearTimeout(timer);
    if (looking !== mine) return;
    looking = null;
    sendQueued();
  });
}
// A look asked for while nothing could be done with it goes out once that ends.
function sendQueued() {
  if (!lookAgain || pending()) return;
  lookAgain = false;
  poll();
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
  if (cloud && current && current.info && current.info.deck) {
    current.revoked = true;
    toggleHistory(false, true);
    $('review-list').replaceChildren();
    $('revisions').replaceChildren();
    $('review-toggle').hidden = true;
    $('export').disabled = $('history-toggle').disabled = true;
  }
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
// Why a save behind another document wrote nothing, and what to do about it.
function notSaved(title, reply, cause, stopped) {
  // The file itself is what stands in the way, not a newer revision of it.
  var wrong = { invalid: ['fileInvalid', 'notSavedFix'], missing: ['fileMissing', 'notSavedReplace'], blocked: ['fileBlocked', 'notSavedClear'] }[reply.file];
  if (wrong) return t('notSavedDoc', title, t(wrong[0])) + ' ' + t(wrong[1], title);
  if (reply.status === 'conflict' || cause === 'REVISION_CONFLICT' || cause === 'DOC_CONFLICT') return t('notSavedConflict', title);
  var why = cause || stopped || reply.message === t('copyCancelled') ? reply.message : t('requestFailed');
  var said = t('notSavedDoc', title, why.replace(/\\.$/, ''));
  // A next step is given only where taking it can work. A document that is gone
  // cannot be opened again, and most refusals would only be met again.
  var step = stopped ? 'notSavedStopped'
    : cause === 'DOC_QUOTA' ? 'notSavedRoom'
    : AWAY[cause] || cause === 'RATE_LIMITED' || cause === 'LOCKED' || cause === 'IO_ERROR' ? 'notSavedRetry'
    : '';
  return step ? said + ' ' + t(step, title) : said;
}
// Saves that wrote, or met a newer revision: each settles the question before it.
var answeredSaves = 0;
function showConflict(id, base, head, spec) {
  var answered = answeredSaves;
  var page = frame;
  var from = current.base;
  // A slow comparison is of no use once what it compared has moved on.
  var late = function () {
    return !current || current.id !== id || pending() || answeredSaves !== answered || frame !== page || current.base !== from;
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
  // Said by a deck editor ahead of a save: the locks its person took off.
  if (data.type === 'ak-render:unlocked') { frame.akUnlocked = data.unlocked; return; }
  var route = { 'ak-render:save': 'api/save', 'ak-render:save-copy': 'api/copy' }[data.type];
  if (!route || !current) return;
  var page = frame;
  var target = page.contentWindow;
  var doc = page.akDoc;
  var id = doc.id;
  // The page that asked names its own document, whatever is shown by the answer.
  var h = handle();
  h.id = id;
  h.path = doc.path;
  // Answers about this very page, still in front with nothing else asked for.
  var inFront = function () { return live(h) && page === frame; };
  var copyName = null;
  var send = function () {
    var body = { id: id, opened: doc.path, spec: data.spec, base: data.base, overwrite: data.overwrite === true };
    if (page.akUnlocked) body.unlocked = page.akUnlocked;
    if (!cloud || route !== 'api/copy') return api(route, body);
    // A new document in a list of names needs its own: the person chooses it.
    var named = copyName !== null ? Promise.resolve(copyName)
      : askCopyTitle((data.spec && data.spec.meta && data.spec.meta.title) || h.title, h.id);
    return named.then(function (title) {
      if (title === null) return { status: 'refused', message: t('copyCancelled') };
      body.title = copyName = title;
      return api(route, body);
    });
  };
  send()
    .then(function (reply) {
      if (reply.code !== 'DOCUMENT_NOT_FOUND' || !onScreen(h)) return reply;
      return follow(h.id, h.path).then(function (now) {
        id = h.id = now;
        doc.id = now;
        return send();
      });
    })
    // No answer at all: the page leads this with "Not saved".
    .catch(function (error) {
      if (inFront()) fail(error, 'save');
      return { status: 'failed', message: error.message, lost: error.detail || String(error), cause: error.code, stopped: error.stopped };
    })
    .then(function (reply) {
      var shown = inFront();
      var raw = reply.lost || reply.message;
      // A refusal that came back as an error keeps what caused it.
      var stopped = Boolean(reply.stopped);
      var cause = reply.cause || reply.code;
      delete reply.lost;
      delete reply.cause;
      delete reply.stopped;
      // The page shows one sentence; the server's words stay in the shell.
      if (reply.status !== 'saved' && reply.code) {
        var detail = reply.message;
        reply.message = reason(reply);
        if (shown) {
          if (cloud && AWAY[reply.code]) showOffline();
          else if (cloud && reply.code === 'DOC_NOT_FOUND') gone();
          else if (cloud && reply.code === 'UNAUTHENTICATED') signedOut(detail);
          else if (reply.status === 'error' || (cloud && reply.status === 'failed')) complain(reply.message, detail, 'save');
        }
      }
      // Whoever has moved on still learns that nothing was written, and where.
      if (reply.status !== 'saved' && !shown) say(notSaved(h.title, reply, cause, stopped), raw, 'outcome');
      // Not the page failing to build: nothing was written, and this says why.
      if (['saved', 'conflict', 'failed'].indexOf(reply.status) < 0) reply.status = 'refused';
      reply.type = 'ak-render:saved';
      reply.request = data.request;
      target.postMessage(reply, location.origin);
      if (reply.status === 'saved' || reply.status === 'conflict') answeredSaves += 1;
      if (reply.status === 'conflict' && shown && cloud) showConflict(id, data.base, reply.head, data.spec);
      if (reply.status !== 'saved') return;
      if (route === 'api/copy') {
        done('save');
        var copied = shown ? t('copySaved', reply.name) : t('aboutDoc', h.title, t('copySaved', reply.name));
        toast(copied, button(t('open'), function () { open(reply.id); }));
      } else {
        if (!shown) outcome(h, t('savedDoc'));
        if (!onScreen(h)) return;
        // Another page of this document is up, loaded without what was written.
        if (page !== frame) {
          done('save');
          current.own = { revision: reply.revision };
          current.due = true;
          takeDue();
          refreshList().then(renderHistory);
          return;
        }
        // What the shell knows of the document, which may yet stay on screen.
        hideConflict();
        done('save');
        current.base = reply.revision;
        // A grant can open a Personal deck which only its owner sees listed.
        // The save itself names the revision, independent of any list filter.
        if (cloud && current.info.deck) setHead(Object.assign({}, current.info, {
          revision: { id: reply.revision }, title: data.spec.meta.title
        }));
        current.unrecorded = false;
        current.renamed = '';
        // The page on screen is what was written: nothing is left to reload.
        current.due = false;
        current.own = null;
        dismiss();
        if (shown) unsay();
        if (reply.preserved === false) toast(t('savedRewritten', reply.backup));
      }
      refreshList().then(function () {
        var info = docs.filter(function (item) { return item.id === id; })[0];
        if (info && onScreen(h) && route !== 'api/copy' && !(cloud && current.info.deck)) setHead(info);
        renderHistory();
      });
    });
});

// Plain words for what a revision was; internal ids and actor names stay out.
function revisionName(revision, index, total) {
  var message = revision.message || '';
  if (/^restored (r-|\\d+$)/.test(message)) return t('vRestored');
  if (revision.unrecorded) return t(/^edited outside AK Render/.test(message) ? 'vOutsideUnrecorded' : 'vUnrecorded');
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
// Which locks, by the object that holds them; the first ten, then a count.
function lockNames(locks) {
  var named = locks.slice(0, 10).map(function (item) {
    return '\\u201c' + item.object + '\\u201d (' + item.locks.map(function (lock) {
      return t('lock' + lock.charAt(0).toUpperCase() + lock.slice(1));
    }).join(', ') + ')';
  }).join(', ');
  return locks.length > 10 ? named + ' ' + t('andMore', locks.length - 10) : named;
}
// The files that version of a deck draws and the folder no longer holds. A
// check that cannot be made does not stand in the way of the restore.
function undrawn(h, revision) {
  if (cloud || !current.info || !current.info.deck) return Promise.resolve([]);
  return api('api/restore-check?id=' + encodeURIComponent(h.id) + '&revision=' + encodeURIComponent(revision.id))
    .then(function (reply) { return reply.missing || []; }, function () { return []; });
}
function restore(h, revision) {
  var overwrite = h.status === 'invalid' || h.status === 'missing';
  var text = t('restoreText', when(revision.at));
  if (overwrite) text += t('restoreOverwrite');
  unstored().then(function (lost) {
    if (!onScreen(h)) { toast(t('nothingDone')); return false; }
    if (dirty()) text += t(lost ? 'restoreLost' : 'restoreDirty');
    return undrawn(h, revision).then(function (missing) {
      if (!onScreen(h)) { toast(t('nothingDone')); return false; }
      if (missing.length) text += ' ' + t('restoreMissing', missing.join(', '));
      return ask(t('restoreTitle'), text, t(lost ? 'restoreLose' : 'restore'), lost ? copier() : null, h.id);
    });
  }).then(function (yes) {
    if (!yes || !onScreen(h)) return null;
    var agreed = dirty() ? words() : '';
    var send = function (locks) {
      return api('api/restore', { id: h.id, opened: h.path, revision: revision.id, base: h.base, overwrite: overwrite, locks: locks });
    };
    return send(false)
      .then(function (reply) {
        if (reply.status !== 'locked') return reply;
        // A deck lock is overridden only once the person has read which ones.
        return ask(t('restoreTitle'), t('restoreLocks', lockNames(reply.locks)), t('restoreLocksYes'), null, h.id)
          .then(function (yes) { return yes && onScreen(h) ? send(true) : null; });
      })
      .then(function (reply) {
        if (!reply) return null;
        if (reply.status === 'conflict') {
          // Said even when the newer revision was already announced; the banner
          // that follows a look at it offers Reload.
          if (!live(h)) outcome(h, t('restoreConflict'), true);
          else if (cloud) { say(t('restoreConflict'), '', 'restore'); poll(); }
          else toast(t('restoreConflict'));
          return null;
        }
        if (reply.status !== 'saved') { refusedFor(h, reply); return null; }
        var told = reply.preserved === false ? t('savedRewritten', reply.backup) : t('restored', when(revision.at));
        if (live(h)) toast(told);
        else outcome(h, told);
        return reopen(h, agreed, reply.revision);
      });
  }).catch(function (error) { failFor(h, error); });
}
function preview(id, revision) {
  $('preview-title').textContent = t('versionFrom', when(revision.at));
  $('preview-problem').hidden = true;
  $('preview').hidden = false;
  $('preview').src = 'api/view?id=' + encodeURIComponent(id) + '&revision=' + encodeURIComponent(revision.id);
  belong('preview-dialog', id);
  $('preview-dialog').showModal();
}
function loadHistory(id) {
  return api('api/history?id=' + encodeURIComponent(id));
}
// The history list could not be fetched; it is asked for again on recovery.
var historyDown = false;
function renderHistory() {
  if ($('history').hidden || !current) return;
  if (!$('review-panel').hidden) { refreshReviews(); return; }
  var id = current.id;
  loadHistory(id).then(function (value) {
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
        }).catch(function (error) { if (current && current.id === id) fail(error); });
      });
      changes.setAttribute('aria-expanded', 'false');
      // A row acts on the document it was listed for, or not at all.
      actions.append(button(t('preview'), function () { if (current && current.id === id) preview(id, revision); }), changes);
      if (index > 0 && !current.blocked && !current.info.readOnly) actions.append(button(t('restore'), function () { if (current && current.id === id) restore(handle(), revision); }));
      item.append(actions);
      list.append(item);
    });
  }).catch(function (error) {
    if (!current || current.id !== id) return;
    if (cloud) {
      historyDown = true;
      $('revisions').replaceChildren(el('li', 'rev', t('historyDown')));
    }
    fail(error, 'history');
  });
}
// The open slide is the anchor. Unsent comments stay with that slide when
// the person navigates, including on a failed post or a stale revision.
var reviewDrafts = new Map();
var reviewKey = '';
var reviews = [];
var reviewRequest = 0;
var reviewTimer = 0;
function reviewSlide() {
  var view = frame && frame.contentWindow;
  var deck = view && (view.akDeckEditor || view.akDeck);
  return deck && deck.state().slideId;
}
function drawReviews(force) {
  if ($('review-panel').hidden || !current) return;
  var slide = reviewSlide();
  if (!slide) return;
  var key = JSON.stringify([current.id, slide]);
  if (!force && key === reviewKey) return;
  reviewKey = key;
  $('review-text').value = reviewDrafts.get(key) || '';
  $('review-form').hidden = current.info.role === 'viewer';
  $('review-slide').textContent = t('reviewSlide', slide, current.base);
  var list = $('review-list');
  list.replaceChildren();
  reviews.forEach(function (entry) {
    if (entry.slideId !== slide) return;
    var row = el('li');
    row.append(el('span', 'eyebrow', entry.author + ' · ' + t('cloudRevision', entry.revision) + ' · ' + when(entry.at)), entry.text);
    list.append(row);
  });
}
function refreshReviews() {
  var h = handle();
  var request = ++reviewRequest;
  drawReviews(true);
  api('api/reviews?id=' + encodeURIComponent(h.id)).then(function (value) {
    if (request !== reviewRequest || !live(h)) return;
    reviews = value.reviews;
    drawReviews(true);
    done('reviews');
  }).catch(function (error) { if (request === reviewRequest) failFor(h, error, 'reviews'); });
}
function showReviews(show) {
  clearInterval(reviewTimer);
  reviewRequest += 1;
  reviewKey = '';
  reviews = [];
  $('review-list').replaceChildren();
  $('review-text').value = '';
  $('review-panel').hidden = !show;
  $('revisions').hidden = show;
  $('review-toggle').setAttribute('aria-expanded', String(show));
  $('history-title').textContent = t(show ? 'review' : 'history');
  if (show) reviewTimer = setInterval(function () { drawReviews(false); }, 300);
}
$('review-text').addEventListener('input', function () { reviewDrafts.set(reviewKey, this.value); });
$('review-refresh').addEventListener('click', refreshReviews);
$('review-form').addEventListener('submit', function (event) {
  event.preventDefault();
  var h = handle();
  var text = $('review-text').value;
  var key = reviewKey;
  var slide = reviewSlide();
  if (!text.trim() || !slide || key !== JSON.stringify([h.id, slide])) return;
  var button = this.querySelector('button');
  button.disabled = true;
  api('api/review', { id: h.id, base: h.base, slideId: slide, text: text }).then(function () {
    if (reviewDrafts.get(key) === text) reviewDrafts.delete(key);
    if (live(h) && !$('review-panel').hidden) refreshReviews();
  }).catch(function (error) { failFor(h, error, 'reviews'); }).finally(function () { button.disabled = false; });
});
function toggleHistory(show, quiet, reviewing) {
  var wasReviewing = !$('review-panel').hidden;
  showReviews(show && Boolean(reviewing));
  $('history').hidden = !show;
  document.body.classList.toggle('with-history', show);
  $('history-toggle').setAttribute('aria-expanded', String(show && !reviewing));
  if (quiet) return;
  if (show) { renderHistory(); $('history-close').focus(); } else $(wasReviewing ? 'review-toggle' : 'history-toggle').focus();
}

var naming = null;
function nameError(text, detail) {
  $('name-error').textContent = text;
  $('name-more').hidden = !detail;
  $('name-detail').textContent = detail || '';
}
function nameDialog(mode, h) {
  naming = { mode: mode, h: h };
  belong('name-dialog', h ? h.id : null);
  var form = $('name-form');
  var renaming = mode === 'rename';
  var copying = mode === 'copy';
  var duplicating = mode === 'duplicate';
  $('name-title').textContent = t(copying ? 'copyHeading' : renaming ? 'renameTitle' : duplicating ? 'duplicateTitle' : 'newDocument');
  $('name-submit').textContent = t(copying ? 'copyCreate' : renaming ? 'rename' : duplicating ? 'duplicate' : 'create');
  $('title-field').hidden = renaming || duplicating;
  $('kind-field').hidden = mode !== 'new';
  $('path-field').hidden = copying;
  form.elements.path.required = !copying;
  nameError('');
  form.reset();
  if (renaming) form.elements.path.value = h.path;
  if (duplicating) form.elements.path.value = h.path.replace(/(.[^./]+)$/, '-copy$1');
  $('name-dialog').showModal();
  (renaming || duplicating ? form.elements.path : form.elements.title).focus();
}
// The title for a copy, or null when the person makes none.
var copyDone = null;
function askCopyTitle(title, owner) {
  var suggested = t('copyTitle', title).slice(0, 200);
  return new Promise(function (resolve) {
    // Never over a dialog that is already up.
    if (asked()) { resolve(null); return; }
    if (copyDone) copyDone(null);
    copyDone = resolve;
    nameDialog('copy');
    belong('name-dialog', owner);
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
  if (naming.mode === 'new' && event.target === form.elements.title) {
    form.elements.path.value = slug(form.elements.title.value) ? slug(form.elements.title.value) + '.yaml' : '';
  }
});
$('name-form').addEventListener('submit', function (event) {
  event.preventDefault();
  var form = $('name-form');
  // One submit until it is answered: a second Enter is not a second request.
  if ($('name-dialog').akBusy) return;
  if (naming.mode === 'copy') {
    var title = form.elements.title.value.trim() || t('copyTitle', (naming.h && naming.h.title) || '');
    answerCopy(title);
    $('name-dialog').close();
    return;
  }
  var path = form.elements.path.value.trim();
  if (!/\\.(ya?ml|json)$/i.test(path)) path += '.yaml';
  var renaming = naming.mode === 'rename';
  var duplicating = naming.mode === 'duplicate';
  var mine = naming;
  var h = mine.h;
  var made = picks;
  // Whether this answer still has its own dialog to speak in.
  var asking = function () { return naming === mine && $('name-dialog').open; };
  $('name-dialog').akBusy = true;
  var send = renaming
    ? api('api/rename', { id: h.id, opened: h.path, path: path })
    : duplicating
      ? api('api/duplicate', { id: h.id, opened: h.path, path: path })
      : api('api/create', { path: path, title: form.elements.title.value, lang: lang, kind: form.elements.kind.value });
  send.then(function (reply) {
    if (reply.status !== 'saved') {
      if (asking()) { $('name-dialog').akBusy = false; nameError(reason(reply), reply.message); }
      else if (h) refusedFor(h, reply);
      else refused(reply);
      return null;
    }
    if (asking()) $('name-dialog').close();
    // Said beside the outcome: files the deck draws went with it.
    var carried = reply.files ? ' ' + t('filesCopied', reply.files) : '';
    var gone = reply.missing ? ' ' + t('filesMissing', reply.missing.join(', ')) : '';
    if (!renaming) {
      return openMade(reply.id, made, t('aboutDoc', path, t('savedDoc')) + carried + gone).then(function () {
        if (gone) toast(t('aboutDoc', path, gone.trim()));
      });
    }
    if (carried || gone) toast(t('aboutDoc', path, (carried + gone).trim()));
    if (!live(h)) outcome(h, t('renamedDoc', path));
    if (!onScreen(h)) return refreshList();
    current.id = reply.id;
    current.path = path;
    // The head line names the file as it is now, whether or not it is reloaded yet.
    if (current.info) setHead(Object.assign({}, current.info, { id: reply.id, path: path }));
    current.own = { revision: current.base };
    current.due = true;
    current.agreed = '';
    // Words typed meanwhile are saved to the name the file has now.
    if (frame) frame.akDoc = { id: reply.id, path: path };
    takeDue();
    return refreshList();
  }).catch(function (error) {
    if (asking()) { $('name-dialog').akBusy = false; nameError(error.message, error.detail); }
    else if (h) failFor(h, error);
    else fail(error);
  });
});
// Opens what a reply names, unless the person has since asked for something else
// or leaving would have to be asked: then it is offered.
function openMade(id, made, said, path) {
  // A reload Studio owes is on its way for itself, not because the person chose.
  if (made === picks && !intent && !asked() && !dirty()) return open(id, false, path || '');
  toast(said, button(t('open'), function () { open(id); }));
  return refreshList();
}

function syncExport() {
  var form = $('export-form');
  $('history-choice').disabled = form.elements.kind.value !== 'editable';
  $('export-revisions').hidden = form.elements.history.value !== 'some';
}
$('export-form').addEventListener('change', syncExport);
// The file cannot be exported: say why and let a saved version be chosen
// instead, the last good one first.
function chooseVersion(h) {
  return loadHistory(h.id).then(function (value) {
    if (exporting !== h || !$('export-dialog').open) return;
    var reasonText = h.blocked ? t('exportBlocked', h.path, standing(h.blocked))
      : t(h.status === 'missing' ? 'exportMissing' : 'exportInvalid', h.path);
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
// What the export dialog was opened for.
var exporting = null;
$('export').addEventListener('click', function () {
  var h = exporting = handle();
  $('export-form').reset();
  var deck = Boolean(current.info && current.info.deck);
  Array.prototype.forEach.call($('export-form').querySelectorAll('[data-deck]'), function (node) { node.hidden = !deck || cloud; });
  $('export-form').querySelector('[value="editable"]').closest('label').hidden = Boolean(current.info.readOnly);
  $('history-choice').hidden = deck;
  $('export-from').hidden = true;
  $('export-saved').replaceChildren();
  syncExport();
  loadHistory(h.id).then(function (value) {
    if (exporting !== h) return null;
    if (!onScreen(h)) { toast(t('nothingDone')); return null; }
    // Never over another dialog, this one included.
    if (asked()) return null;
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
    belong('export-dialog', h.id);
    $('export-dialog').showModal();
    if (h.status === 'invalid' || h.status === 'missing') return chooseVersion(h);
    return null;
  }).catch(function (error) { failFor(h, error); });
});
$('export-form').addEventListener('submit', function (event) {
  event.preventDefault();
  if ($('export-dialog').akBusy) return;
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
  var h = exporting;
  var close = function () { if (exporting === h && $('export-dialog').open) $('export-dialog').close(); };
  $('export-dialog').akBusy = true;
  download('api/export?id=' + encodeURIComponent(h.id) + '&path=' + encodeURIComponent(h.path) + '&kind=' + kind + '&history=' + encodeURIComponent(history_)
    + (picked ? '&revision=' + encodeURIComponent(picked.value) : ''))
    .then(function (leftOut) {
      done('export');
      close();
      var said = leftOut ? t('exportedPartly', leftOut)
        : t(picked ? 'exportedVersion' : live(h) && dirty() ? 'exportedSaved' : 'exported');
      if (live(h)) toast(said);
      else outcome(h, said);
    })
    .catch(function (error) {
      if (exporting === h) $('export-dialog').akBusy = false;
      // The file changed under the open dialog: offer the saved versions.
      if (live(h) && !picked && (error.code === 'DOC_FILE_INVALID' || error.code === 'DOC_FILE_MISSING')) {
        h.status = current.status = error.code === 'DOC_FILE_MISSING' ? 'missing' : 'invalid';
        return chooseVersion(h).catch(function (failed) { failFor(h, failed); });
      }
      close();
      failFor(h, error, 'export');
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
var importing = false;
function setImporting(on) {
  importing = on;
  $('import').disabled = $('welcome-import').disabled = on;
}
function importEnded() {
  setImporting(false);
}
$('import').addEventListener('click', function () { $('import-file').click(); });
$('welcome-new').addEventListener('click', function () { nameDialog('new'); });
$('welcome-import').addEventListener('click', function () { $('import-file').click(); });
$('import-file').addEventListener('change', function () {
  var file = $('import-file').files[0];
  $('import-file').value = '';
  if (!file || importing) return;
  setImporting(true);
  var stem = slug(file.name.replace(/\\.[^.]+$/, '')) || 'page';
  var made = picks;
  file.text().then(function (html) { return importAs(html, stem, 1); }).then(function (reply) {
    if (reply.status !== 'saved') { refused(reply); return null; }
    var said = reply.rejected ? t('importedPartly', reply.rejected) : t('imported');
    if (made === picks) toast(said);
    return openMade(reply.id, made, said);
  }).catch(function (error) {
    if (/^SPEC_/.test(error.code)) toast(t('errorImport'), null, error.detail);
    else fail(error);
  }).then(importEnded);
});
$('duplicate').addEventListener('click', function () {
  if (!current) return;
  if (dirty()) { toast(t('saveBeforeDuplicate')); return; }
  nameDialog('duplicate', handle());
});
$('rename').addEventListener('click', function () {
  if (dirty()) { toast(t('saveBeforeRename')); return; }
  nameDialog('rename', handle());
});
$('reload').addEventListener('click', function () { if (current) open(current.id, true, ''); });
$('replace').addEventListener('click', replaceFile);
$('open-likely').addEventListener('click', function () {
  var made = picks;
  api('api/document?id=' + encodeURIComponent(this.dataset.path)).then(function (info) {
    if (made !== picks) return null;
    return openMade(info.id, made, info.path, info.path);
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
$('stay').addEventListener('click', stay);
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
  renderOpening();
  if (cloud) refreshList();
  if (!current || pending()) return;
  var marker = frame && frame.contentDocument.getElementById('ak-edit-host');
  if (marker && !dirty() && JSON.parse(marker.textContent).follows) {
    // Unchanged and without a locale of its own: show the editor in this language.
    open(current.id, true).then(function () { $('language').focus(); });
    return;
  }
  dismiss();
  var id = current.id;
  api('api/document?id=' + encodeURIComponent(id)).then(function (info) {
    if (!current || current.id !== id) return;
    setHead(info);
    report(info);
    if (current.broken && openable(info)) showPanel(info.path, t('requestFailed'), t('nextRetry'), current.broken);
    refreshList().then(renderHistory);
  }).catch(fail);
});
$('history-toggle').addEventListener('click', function () { toggleHistory($('history').hidden || !$('review-panel').hidden); });
$('review-toggle').addEventListener('click', function () { toggleHistory($('review-panel').hidden, false, true); });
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
    // Chosen and not here yet: it is still opened afterwards.
    var want = intent;
    var made = picks;
    reviewDrafts.clear();
    var open_ = Boolean(frame && current);
    // A page still loading would keep a database open.
    intent = null;
    abandon();
    // The page goes first, so it cannot write its draft back afterwards.
    if (frame) { frame.remove(); frame = null; }
    // Owed again, also if what was chosen then fails.
    if (open_) current.due = true;
    discarding = true;
    var ended = function () { discarding = false; };
    return deleteCloudDrafts().then(function (result) {
      ended();
      var reopened = made !== picks ? null
        : want ? open(want.id, true, want.path, true)
        : open_ ? open(current.id, true, undefined, true) : null;
      return Promise.resolve(reopened).then(function () {
        if (result === 'all') { done('discard'); toast(t('discardedDrafts')); }
        else say(t(result === 'held' ? 'discardBlocked' : 'discardUnknown'), '', 'discard');
      });
    }, function (error) { ended(); throw error; });
  }).catch(fail);
}
// Whoever asked acts first; then a reload that waited behind the dialog is taken.
DIALOGS.forEach(function (name) {
  $(name).addEventListener('close', function () { setTimeout(takeDue); });
});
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
