/**
 * Drafts and history inside an editable page: autosave status, draft
 * recovery after a reload, named snapshots, a block diff and safe restore.
 *
 * The logic lives in `src/document/` (draft records, snapshots, diff) and is
 * unit-tested there; this module is the page glue and the interface. It never
 * touches the file on disk and never says it did.
 */

import { diffSpecs } from '../../document/block-diff.ts';
import { createDraftController } from '../../document/draft-controller.ts';
import {
  createMemoryBackend,
  createSnapshot,
  exportHistory,
  importHistory,
  keepOpenContent,
  listSnapshots,
  loadSnapshot,
  restoreSnapshot,
  scanDrafts,
} from '../../document/local-history.ts';
import { mediaUsage, reclaimMedia, reclaimMediaIfDue } from '../../document/media-reclaim.ts';
import { specHash } from '../../spec/spec-hash.ts';
import { createDraftJournal } from './draft-journal.js';
import { historyStringsFor } from './history-strings.js';
import { uiLanguage } from './host.js';
import { openIndexedDbBackend } from './idb-backend.js';

const ACTOR = Object.freeze({ kind: 'person' });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function textButton(label, onClick, extra = '') {
  const control = el(
    'button',
    `ak-ed-btn ak-ed-btn--text${extra === '' ? '' : ` ${extra}`}`,
    label,
  );
  control.type = 'button';
  control.addEventListener('click', onClick);
  return control;
}

function sessionId() {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  }
}

function formatBytes(bytes, lang) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = value >= 100 || unit === 0 ? 0 : 1;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(value)} ${units[unit]}`;
}

function channelFor(documentId) {
  if (typeof BroadcastChannel !== 'function') return null;
  let bc;
  try {
    bc = new BroadcastChannel(`ak-render-document:${documentId}`);
  } catch {
    return null;
  }
  return {
    post: (message) => {
      try {
        bc.postMessage(message);
      } catch {
        // A closed channel: nothing to tell.
      }
    },
    listen: (handler) => {
      bc.onmessage = (event) => {
        const data = event.data;
        if (data !== null && typeof data === 'object' && typeof data.session === 'string')
          handler(data);
      };
    },
    close: () => bc.close(),
  };
}

/**
 * @param {object} host
 * @param {string} host.documentId
 * @param {object} host.origin The file's spec.
 * @param {() => object} host.current The spec open in the editor now.
 * @param {() => boolean} host.valid
 * @param {(spec: object) => void} host.load Replace the editor content.
 * @param {() => void} host.onStatus
 * @param {() => void} host.onOpen The panel is opening.
 * @param {object} host.editorStrings
 * @param {boolean} [host.hosted] Another program owns the file and its history.
 */
export function createHistory(host) {
  const lang = uiLanguage();
  const t = historyStringsFor(lang);
  let origin = host.origin;
  let baseHash = specHash(origin);
  const location = window.location.pathname || '/';
  const session = sessionId();
  const timeFormat = new Intl.DateTimeFormat(lang || undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const clockFormat = new Intl.DateTimeFormat(lang || undefined, { timeStyle: 'short' });
  const when = (iso) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : timeFormat.format(date);
  };
  const kinds = host.editorStrings.kinds ?? {};
  const kindLabel = (type) =>
    kinds[type] ?? (type === 'text' || type === 'rich-text' ? kinds.paragraph : undefined) ?? type;

  let backend = null;
  let drafts = null;
  let pending = null;
  /** The newest content handed to the drafts, for the journal. */
  let latest = null;
  const journal = createDraftJournal({
    documentId: host.documentId,
    location,
    session,
    origin: () => origin,
  });
  let notice = '';
  let ready = false;
  let reclaiming = Promise.resolve(null);

  // --- toolbar button and panel --------------------------------------------
  const panel = el('div', 'ak-ed-panel');
  panel.hidden = true;
  panel.id = 'ak-ed-history';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.setAttribute('aria-labelledby', 'ak-ed-history-title');
  panel.tabIndex = -1;
  const head = el('div', 'ak-ed-panel-head');
  const title = el('h2', 'ak-ed-panel-title', t.history);
  title.id = 'ak-ed-history-title';
  const close = textButton(t.close, () => toggle(false), 'ak-ed-panel-close');
  head.append(title, close);

  const draftSection = el('section', 'ak-ed-panel-section');
  const draftHeading = el('h3', 'ak-ed-panel-heading', t.draftHeading);
  const draftState = el('p', 'ak-ed-panel-state');
  const draftHelp = el('p', 'ak-ed-panel-help', t.draftHelp);
  const storage = el('p', 'ak-ed-panel-help ak-ed-storage');
  const meter = el('div', 'ak-ed-meter');
  meter.setAttribute('aria-hidden', 'true');
  const meterFill = el('span', 'ak-ed-meter-fill');
  meter.append(meterFill);
  draftSection.append(draftHeading, draftState, draftHelp, meter, storage);

  // Media that drafts and snapshots keep, and the manual cleanup.
  const mediaSection = el('section', 'ak-ed-panel-section ak-ed-media');
  mediaSection.hidden = true;
  const mediaHeading = el('h3', 'ak-ed-panel-heading', t.mediaHeading);
  const mediaLine = el('p', 'ak-ed-panel-state ak-ed-media-usage');
  const mediaHelp = el('p', 'ak-ed-panel-help', t.freeSpaceHelp);
  const freeButton = el('button', 'ak-ed-btn ak-ed-btn--text ak-ed-free', t.freeSpace);
  freeButton.type = 'button';
  freeButton.addEventListener('click', () => void attempt(freeSpace));
  const mediaMessage = el('p', 'ak-ed-media-message');
  mediaMessage.setAttribute('role', 'status');
  mediaMessage.setAttribute('aria-live', 'polite');
  mediaSection.append(mediaHeading, mediaLine, mediaHelp, freeButton, mediaMessage);

  const snapSection = el('section', 'ak-ed-panel-section');
  const snapHeading = el('h3', 'ak-ed-panel-heading', t.snapshotsHeading);
  const snapHelp = el('p', 'ak-ed-panel-help', t.snapshotsHelp);
  const form = el('form', 'ak-ed-snap-form');
  const nameInput = el('input', 'ak-ed-snap-name');
  nameInput.type = 'text';
  nameInput.maxLength = 120;
  nameInput.placeholder = t.snapshotPlaceholder;
  nameInput.setAttribute('aria-label', t.snapshotName);
  const saveButton = el('button', 'ak-ed-btn ak-ed-btn--text ak-ed-btn--primary', t.snapshotSave);
  saveButton.type = 'submit';
  form.append(nameInput, saveButton);
  const message = el('p', 'ak-ed-panel-message');
  message.setAttribute('role', 'status');
  message.setAttribute('aria-live', 'polite');
  const list = el('ol', 'ak-ed-snaps');
  snapSection.append(snapHeading, snapHelp, form, message, list);

  const body = el('div', 'ak-ed-panel-body');
  // Shown when storage itself fails, whichever action found out.
  const problem = el('p', 'ak-ed-panel-problem');
  problem.setAttribute('role', 'alert');
  problem.hidden = true;
  body.append(problem, draftSection, snapSection, mediaSection);
  panel.append(head, body);

  // --- recovery banner ------------------------------------------------------
  const banner = el('section', 'ak-ed-recover');
  banner.hidden = true;
  // Under a host the card sits at the bottom, clear of the title, and a draft
  // answered with "not now" is not offered again.
  if (host.hosted) banner.classList.add('ak-ed-recover--docked');
  const PUT_OFF = 'ak-render:drafts-put-off';
  const mark = (draft) => `${draft.key}|${draft.savedAt}`;
  const putOff = () => {
    try {
      return host.hosted ? JSON.parse(localStorage.getItem(PUT_OFF) ?? '[]') : [];
    } catch {
      return [];
    }
  };
  banner.setAttribute('role', 'region');
  banner.setAttribute('aria-labelledby', 'ak-ed-recover-title');

  function toggle(open) {
    // The panel and the block settings share one corner; only one shows.
    if (open) host.onOpen();
    panel.hidden = !open;
    document.documentElement.classList.toggle('ak-ed-panel-open', open);
    button.setAttribute('aria-expanded', String(open));
    if (open) {
      void renderPanel();
      panel.focus();
    } else button.focus();
  }

  const button = el('button', 'ak-ed-btn ak-ed-btn--text ak-ed-history-btn');
  button.type = 'button';
  button.dataset.action = 'history';
  button.setAttribute('aria-controls', panel.id);
  button.setAttribute('aria-expanded', 'false');
  button.append(el('span', 'ak-ed-btn-label', t.history));
  button.title = t.historyTip;
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', () => toggle(panel.hidden));
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      toggle(false);
    }
  });

  // --- snapshots ------------------------------------------------------------
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void attempt(saveSnapshot);
  });

  function say(text) {
    message.textContent = text;
  }

  /** Report that nothing was stored, and take back any earlier success. */
  function storageFailed() {
    say('');
    mediaMessage.textContent = '';
    problem.textContent = t.storageFailed;
    problem.hidden = false;
  }

  /** One action on stored history: no older message outlives it, no error is lost. */
  async function attempt(task) {
    say('');
    mediaMessage.textContent = '';
    problem.hidden = true;
    try {
      await task();
    } catch {
      storageFailed();
    }
  }

  /** False once the browser closed or cleared the storage under this tab. */
  async function storageAnswers() {
    try {
      await backend.keys('drafts', '');
      return true;
    } catch {
      return false;
    }
  }

  /** Say why a snapshot action was refused. */
  async function refused(result) {
    if (result.code === 'CORRUPT') say(t.snapshotCorrupt);
    else if (result.reason !== 'quota' && !(await storageAnswers())) storageFailed();
    else say(t.snapshotFailed[result.reason ?? 'error'] ?? t.snapshotFailed.error);
  }

  async function saveSnapshot() {
    if (!host.valid()) {
      say(t.snapshotInvalid);
      return;
    }
    const name = nameInput.value.trim() || when(new Date().toISOString());
    let current = await listSnapshots(backend, host.documentId);
    let retried = false;
    for (;;) {
      const result = await createSnapshot(backend, {
        documentId: host.documentId,
        baseRevision: current.head?.id ?? null,
        spec: host.current(),
        name,
        actor: ACTOR,
        at: new Date().toISOString(),
      });
      if (result.ok) {
        nameInput.value = '';
        say(
          result.unchanged
            ? t.snapshotUnchanged
            : retried
              ? t.snapshotRetry
              : t.snapshotSaved(name),
        );
        break;
      }
      if (result.code === 'REVISION_CONFLICT' && !retried) {
        retried = true;
        current = await listSnapshots(backend, host.documentId);
        continue;
      }
      await refused(result);
      break;
    }
    await renderPanel();
  }

  /** The block-by-block changes of `diff` as a list. */
  function diffBox(diff) {
    const box = el('div', 'ak-ed-diff');
    const rows = el('ul', 'ak-ed-diff-list');
    for (const change of diff.blocks) {
      const row = el('li', 'ak-ed-diff-row');
      row.dataset.kind = change.kind;
      row.append(
        el('span', 'ak-ed-diff-kind', t.kinds[change.kind]),
        el('span', 'ak-ed-diff-what', kindLabel(change.type)),
        el('code', 'ak-ed-diff-id', change.id),
      );
      if (change.fields !== undefined && change.fields.length > 0) {
        row.append(el('span', 'ak-ed-diff-fields', change.fields.join(', ')));
      }
      rows.append(row);
    }
    if (diff.blocks.length > 0) box.append(rows);
    if (diff.document.length > 0)
      box.append(el('p', 'ak-ed-panel-help', t.diffDocument(diff.document)));
    return box;
  }

  function diffView(from, name) {
    const box = el('div', 'ak-ed-diff');
    box.append(el('p', 'ak-ed-diff-title', t.diffHeading(name)));
    const diff = diffSpecs(from, host.current());
    if (diff.same) {
      box.append(el('p', 'ak-ed-panel-help', t.diffSame));
      return box;
    }
    box.append(...diffBox(diff).childNodes);
    return box;
  }

  function entry({ name, detail, hash, onCompare, onRestore, kind, badge }) {
    const item = el('li', 'ak-ed-snap');
    if (kind) item.dataset.kind = kind;
    const text = el('div', 'ak-ed-snap-text');
    const label = el('span', 'ak-ed-snap-name-label', name);
    text.append(label);
    if (badge !== undefined) text.append(el('span', 'ak-ed-snap-badge', badge));
    text.append(el('span', 'ak-ed-snap-meta', detail));
    if (hash !== undefined) {
      const code = el('code', 'ak-ed-snap-hash', hash);
      code.title = t.contentHash;
      text.append(code);
    }
    const actions = el('div', 'ak-ed-snap-actions');
    const extra = el('div', 'ak-ed-snap-extra');
    let comparing = false;
    const compare = textButton(t.compare, async () => {
      comparing = !comparing;
      compare.textContent = comparing ? t.hideCompare : t.compare;
      compare.setAttribute('aria-expanded', String(comparing));
      extra.replaceChildren();
      if (comparing) {
        await attempt(async () => {
          const view = await onCompare();
          if (view !== null) extra.append(view);
        });
      }
    });
    compare.setAttribute('aria-expanded', 'false');
    const restore = textButton(t.restore, () => {
      comparing = false;
      compare.textContent = t.compare;
      compare.setAttribute('aria-expanded', 'false');
      extra.replaceChildren();
      const confirm = el('div', 'ak-ed-confirm');
      confirm.append(el('p', 'ak-ed-confirm-text', t.restoreConfirm(name)));
      const yes = textButton(
        t.restoreYes,
        async () => {
          yes.disabled = true;
          await attempt(onRestore);
          yes.disabled = false;
        },
        'ak-ed-btn--primary',
      );
      const no = textButton(t.cancel, () => {
        extra.replaceChildren();
        restore.focus();
      });
      confirm.append(yes, no);
      extra.append(confirm);
      yes.focus();
    });
    actions.append(compare, restore);
    item.append(text, actions, extra);
    return item;
  }

  async function renderPanel() {
    if (!ready) return;
    renderDraftSection();
    void renderMedia();
    let snapshots;
    try {
      snapshots = await listSnapshots(backend, host.documentId);
    } catch {
      storageFailed();
      return;
    }
    const items = [];
    const forked = snapshots.heads.length > 1;
    const heads = new Set(snapshots.heads.map((meta) => meta.id));
    for (const meta of snapshots.snapshots) {
      items.push(
        entry({
          ...(forked && heads.has(meta.id)
            ? {
                badge: meta.id === snapshots.head?.id ? t.branchLatest : t.branch,
                kind: 'branch',
              }
            : {}),
          name: meta.name,
          detail: `${when(meta.at)} · ${t.by[meta.actor?.kind] ?? t.by.person}`,
          hash: meta.hash,
          onCompare: async () => {
            const loaded = await loadSnapshot(backend, host.documentId, meta.id);
            if (!loaded.ok) {
              await refused(loaded);
              return null;
            }
            return diffView(loaded.spec, meta.name);
          },
          onRestore: () => restoreFrom(meta),
        }),
      );
    }
    items.push(
      entry({
        name: t.fileEntry,
        detail: t.fileEntryHelp,
        kind: 'file',
        onCompare: async () => diffView(origin, t.fileEntry),
        onRestore: () => restoreFile(),
      }),
    );
    list.replaceChildren(...items);
    if (forked) list.prepend(forkNotice(snapshots));
    if (snapshots.snapshots.length === 0)
      list.prepend(el('li', 'ak-ed-snaps-empty', t.snapshotsEmpty));
    if (snapshots.unreadable.length > 0) {
      list.append(el('li', 'ak-ed-snaps-empty', t.unreadable(snapshots.unreadable.length)));
    }
  }

  /** History forked: say so, and let the person compare each branch with the newest. */
  function forkNotice(snapshots) {
    const item = el('li', 'ak-ed-fork');
    item.setAttribute('role', 'note');
    item.append(el('p', 'ak-ed-fork-text', t.forked(snapshots.heads.length)));
    const newest = snapshots.head;
    const extra = el('div', 'ak-ed-snap-extra');
    for (const other of snapshots.heads.slice(1)) {
      let open = false;
      const compare = textButton(t.compareBranch(other.name), async () => {
        open = !open;
        compare.setAttribute('aria-expanded', String(open));
        extra.replaceChildren();
        if (!open) return;
        say('');
        problem.hidden = true;
        const [from, to] = await Promise.all([
          loadSnapshot(backend, host.documentId, other.id),
          loadSnapshot(backend, host.documentId, newest.id),
        ]);
        if (!from.ok || !to.ok) {
          await refused(from.ok ? to : from);
          return;
        }
        const box = el('div', 'ak-ed-diff');
        box.append(el('p', 'ak-ed-diff-title', t.branchDiff(other.name, newest.name)));
        const diff = diffSpecs(from.spec, to.spec);
        if (diff.same) box.append(el('p', 'ak-ed-panel-help', t.diffSame));
        else box.append(...diffBox(diff).childNodes);
        extra.append(box);
      });
      compare.setAttribute('aria-expanded', 'false');
      compare.classList.add('ak-ed-fork-compare');
      item.append(compare);
    }
    item.append(extra);
    return item;
  }

  async function renderDraftSection() {
    draftState.textContent = statusLine()?.text ?? host.editorStrings.statusClean;
    if (backend?.kind !== 'indexeddb') {
      storage.textContent = t.storageMemory;
      meter.hidden = true;
      return;
    }
    const estimate = (await backend.estimate?.()) ?? {};
    const parts = [];
    if (
      typeof estimate.usage === 'number' &&
      typeof estimate.quota === 'number' &&
      estimate.quota > 0
    ) {
      parts.push(
        t.storageUsage(formatBytes(estimate.usage, lang), formatBytes(estimate.quota, lang)),
      );
      meter.hidden = false;
      meterFill.style.width = `${Math.max(2, Math.min(100, (estimate.usage / estimate.quota) * 100))}%`;
    } else meter.hidden = true;
    parts.push(estimate.persisted === true ? t.storagePersisted : t.storageEvictable);
    storage.textContent = parts.join(' ');
  }

  /** What media drafts and snapshots keep. Only for storage that outlives the tab. */
  async function renderMedia() {
    if (backend?.kind !== 'indexeddb') {
      mediaSection.hidden = true;
      return;
    }
    let usage;
    try {
      usage = await mediaUsage(backend);
    } catch {
      mediaSection.hidden = true;
      return;
    }
    mediaSection.hidden = false;
    const parts = [
      usage.files === 0 ? t.mediaNone : t.mediaUsage(usage.files, formatBytes(usage.bytes, lang)),
    ];
    if (usage.unusedFiles > 0)
      parts.push(t.mediaUnused(usage.unusedFiles, formatBytes(usage.unusedBytes, lang)));
    mediaLine.textContent = parts.join(' ');
    mediaSection.dataset.unused = String(usage.unusedFiles);
  }

  // Marked busy with aria-disabled, not `disabled`: a disabled button drops
  // keyboard focus to the page, and a keyboard user would start over.
  let freeing = false;
  async function freeSpace() {
    if (freeing) return;
    freeing = true;
    freeButton.setAttribute('aria-disabled', 'true');
    mediaMessage.textContent = t.freeing;
    const result = await reclaimMedia(backend).finally(() => {
      freeing = false;
      freeButton.removeAttribute('aria-disabled');
    });
    if (!result.ok && !(await storageAnswers())) {
      storageFailed();
      return;
    }
    if (result.ok) {
      mediaMessage.textContent =
        result.removed === 0
          ? t.freedNothing
          : t.freed(result.removed, formatBytes(result.freedBytes, lang));
    } else if (result.code === 'NO_LOCK') {
      mediaMessage.textContent = t.freeNoLock;
    } else {
      mediaMessage.textContent = t.freeFailed(result.removed, formatBytes(result.freedBytes, lang));
    }
    await renderMedia();
    void renderDraftSection();
  }

  async function restoreFrom(meta) {
    await drafts?.flush();
    const result = await restoreSnapshot(backend, {
      documentId: host.documentId,
      revision: meta.id,
      current: host.current(),
      actor: ACTOR,
      at: new Date().toISOString(),
      keptName: t.keptName(meta.name),
      restoredName: t.restoredName(meta.name),
    });
    if (!result.ok) {
      await refused(result);
      return;
    }
    host.load(result.spec);
    say(t.restored(meta.name));
    await renderPanel();
  }

  async function restoreFile() {
    // The file's content as a revision: keep what is open, then record it.
    const at = new Date().toISOString();
    const step = await keepOpenContent(backend, {
      documentId: host.documentId,
      current: host.current(),
      actor: ACTOR,
      at,
      name: t.keptName(t.fileEntry),
      keptElsewhere: [baseHash],
    });
    if (!step.ok) {
      await refused(step);
      return;
    }
    const head = step.kept?.id ?? (await listSnapshots(backend, host.documentId)).head?.id ?? null;
    if (head !== null) {
      // The restore is a revision of its own; nothing earlier is rewritten.
      const recorded = await createSnapshot(backend, {
        documentId: host.documentId,
        baseRevision: head,
        spec: structuredClone(origin),
        name: t.restoredName(t.fileEntry),
        actor: ACTOR,
        at: new Date(Date.parse(at) + 1).toISOString(),
      });
      if (!recorded.ok) {
        await refused(recorded);
        return;
      }
    }
    host.load(structuredClone(origin));
    say(t.restored(t.fileEntry));
    await renderPanel();
  }

  // --- draft recovery -------------------------------------------------------
  /**
   * Keep what is open before a draft replaces it. False when it cannot be
   * kept, or when typing outran the keeping three times.
   */
  async function keepBeforeDraft(draft) {
    for (let tries = 0; tries < 3; tries += 1) {
      const current = host.current();
      const hash = specHash(current);
      const step = await keepOpenContent(backend, {
        documentId: host.documentId,
        current,
        actor: ACTOR,
        at: new Date().toISOString(),
        name: t.keptName(t.draftEntry),
        keptElsewhere: [baseHash, specHash(draft)],
      });
      if (!step.ok) return false;
      if (specHash(host.current()) === hash) return true;
    }
    return false;
  }

  async function showRecovery() {
    const scan = await scanDrafts(backend, {
      documentId: host.documentId,
      location,
      baseHash,
      session,
    });
    const skipped = new Set(putOff());
    scan.drafts = scan.drafts.filter((found) => !skipped.has(mark(found.draft)));
    if (scan.drafts.length === 0) {
      if (scan.unreadable.length > 0) notice = t.unreadable(scan.unreadable.length);
      return;
    }
    let index = 0;
    const render = () => {
      const found = scan.drafts[index];
      if (found === undefined) {
        banner.hidden = true;
        return;
      }
      const { draft, relation } = found;
      const time = when(draft.savedAt);
      const diff = diffSpecs(origin, draft.spec);
      const titleNode = el('h2', 'ak-ed-recover-title', t.recoverTitle);
      titleNode.id = 'ak-ed-recover-title';
      const description =
        relation === 'current'
          ? t.recoverCurrent(time)
          : relation === 'stale'
            ? t.recoverStale(time)
            : t.recoverCopy(time, draft.location.split('/').filter(Boolean).slice(-2).join('/'));
      const text = el('p', 'ak-ed-recover-text', description);
      const summary = el(
        'p',
        'ak-ed-recover-summary',
        diff.blocks.length > 0 ? t.recoverChanges(diff.blocks.length) : t.recoverSame,
      );
      const invalidNote = draft.invalid ? el('p', 'ak-ed-recover-text', t.recoverInvalid) : null;
      banner.dataset.relation = relation;
      const extra = el('div', 'ak-ed-recover-extra');
      const actions = el('div', 'ak-ed-recover-actions');
      const restore = textButton(
        t.restoreDraft,
        async () => {
          restore.disabled = true;
          extra.replaceChildren();
          if (!(await keepBeforeDraft(draft.spec))) {
            restore.disabled = false;
            const why = el('p', 'ak-ed-recover-text', t.restoreRefused);
            why.setAttribute('role', 'alert');
            extra.replaceChildren(why);
            return;
          }
          host.load(structuredClone(draft.spec));
          drafts?.adopt(draft.key);
          drafts?.change(host.current());
          banner.hidden = true;
          notice = t.restoredDraft;
          host.onStatus();
        },
        'ak-ed-btn--primary',
      );
      let comparing = false;
      const compare = textButton(t.compare, () => {
        comparing = !comparing;
        compare.textContent = comparing ? t.hideCompare : t.compare;
        compare.setAttribute('aria-expanded', String(comparing));
        extra.replaceChildren();
        if (comparing) extra.append(diffBox(diff));
      });
      compare.setAttribute('aria-expanded', 'false');
      let armed = false;
      const discard = textButton(t.discard, async () => {
        if (!armed) {
          armed = true;
          discard.textContent = t.discardConfirm;
          discard.classList.add('ak-ed-btn--danger');
          return;
        }
        if (drafts !== null && !(await drafts.discard(draft.key))) {
          const why = el('p', 'ak-ed-recover-text', t.storageFailed);
          why.setAttribute('role', 'alert');
          extra.replaceChildren(why);
          return;
        }
        scan.drafts.splice(index, 1);
        if (index >= scan.drafts.length) index = 0;
        notice = t.discarded;
        host.onStatus();
        render();
      });
      const later = textButton(t.later, () => {
        if (host.hosted) {
          try {
            const kept = [...putOff(), ...scan.drafts.map((item) => mark(item.draft))];
            localStorage.setItem(PUT_OFF, JSON.stringify(kept.slice(-50)));
          } catch {
            // Without storage the card returns next time; the draft is safe.
          }
        }
        banner.hidden = true;
      });
      actions.append(restore, compare, discard);
      if (scan.drafts.length > 1) {
        const next = textButton(
          `${t.next} (${t.recoverCount(index + 1, scan.drafts.length)})`,
          () => {
            index = (index + 1) % scan.drafts.length;
            render();
          },
        );
        actions.append(next);
      }
      actions.append(later);
      banner.dataset.invalid = String(draft.invalid === true);
      banner.replaceChildren(
        ...[titleNode, text, summary, invalidNote, actions, extra].filter((node) => node !== null),
      );
      banner.hidden = false;
    };
    render();
  }

  // --- portable history -------------------------------------------------------
  /** Snapshots an editable export carried: added to this browser, never replacing any. */
  async function importEmbedded() {
    const node = document.getElementById('ak-edit-history');
    if (node === null) return;
    try {
      const result = await importHistory(
        backend,
        host.documentId,
        JSON.parse(node.textContent ?? 'null'),
      );
      if (result.imported > 0) notice = t.imported(result.imported);
      if (result.rejected > 0)
        notice = [notice, t.importRejected(result.rejected)].filter(Boolean).join(' · ');
    } catch {
      notice = t.importRejected(1);
    }
  }

  // --- status ---------------------------------------------------------------
  function statusLine() {
    if (!ready || drafts === null) return null;
    const status = drafts.status();
    let text = null;
    let state = null;
    switch (status.state) {
      case 'pending':
        text = t.draftPending;
        state = 'pending';
        break;
      case 'saved': {
        const time = clockFormat.format(new Date(status.savedAt ?? Date.now()));
        text = status.invalid === true ? t.draftSavedInvalid(time) : t.draftSaved(time);
        state = 'saved';
        break;
      }
      case 'failed':
        text = t.draftFailed[status.reason ?? 'error'] ?? t.draftFailed.error;
        state = 'failed';
        break;
      case 'unavailable':
        text = t.draftUnavailable;
        state = 'unavailable';
        break;
      default:
        break;
    }
    if (status.conflict) text = text === null ? t.conflict : `${t.conflict} · ${text}`;
    else if (status.otherTabs > 0 && text !== null) text = `${text} · ${t.otherTab}`;
    return text === null ? null : { text, state: state ?? 'clean', draft: status };
  }

  async function start() {
    const opened = await openIndexedDbBackend();
    const persistent = opened.backend;
    backend = persistent ?? createMemoryBackend();
    drafts = createDraftController({
      backend: persistent,
      ...(persistent === null ? { unavailableReason: opened.reason ?? 'blocked' } : {}),
      documentId: host.documentId,
      location,
      session,
      baseHash,
      channel: channelFor(host.documentId),
      onStatus: (status) => {
        if (status.state === 'saved' || status.state === 'clean') journal.settled(latest?.spec);
        host.onStatus();
        if (!panel.hidden) void renderDraftSection();
      },
    });
    ready = true;
    // Leaving: keep what is not stored yet where the write cannot be cut off.
    const leave = () => {
      const { state } = drafts.status();
      if (latest !== null && (state === 'pending' || state === 'failed'))
        journal.keep(latest.spec, { baseHash, invalid: latest.options?.invalid === true });
      void drafts.flush();
    };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') leave();
    });
    if (persistent !== null) await journal.recover(persistent);
    if (pending !== null) drafts.change(pending.spec, pending.options);
    await importEmbedded();
    if (persistent !== null) {
      try {
        await showRecovery();
      } catch {
        // A scan that fails leaves every record where it was.
      }
    }
    host.onStatus();
    if (persistent !== null) {
      // On open, remove media no draft or snapshot uses any more, at most
      // once a day for the origin (`reclaimMediaIfDue`). It holds the
      // cross-tab media lock and refuses where none exists; a failure leaves
      // every used file in place and the next open tries again.
      reclaiming = reclaimMediaIfDue(persistent).catch(() => null);
    }
  }

  return {
    button,
    panel,
    banner,
    start,
    /** Hide the panel without moving focus (the block settings are opening). */
    close() {
      panel.hidden = true;
      document.documentElement.classList.remove('ak-ed-panel-open');
      button.setAttribute('aria-expanded', 'false');
    },
    /** The editor content changed; `options.invalid` keeps it as a draft marked to fix. */
    change(spec, options) {
      latest = { spec, options };
      if (drafts === null) pending = { spec, options };
      else drafts.change(spec, options);
    },
    status: statusLine,
    /** A one-off message for the status line, consumed once read. */
    takeNotice() {
      const text = notice;
      notice = '';
      return text;
    },
    /** For tests and agents: the draft state without the interface text. */
    debug: () => ({
      ready,
      backend: backend?.kind ?? null,
      session,
      location,
      draft: drafts?.status() ?? null,
    }),
    /** For tests and agents: the snapshot heads (more than one means history forked). */
    snapshotHeads: async () =>
      backend === null
        ? []
        : (await listSnapshots(backend, host.documentId)).heads.map((meta) => meta.name),
    flush: () => drafts?.flush(),
    /** For tests and agents: media kept for drafts and snapshots, after the cleanup on open. */
    media: async () => {
      await reclaiming;
      return backend === null ? null : mediaUsage(backend);
    },
    /** The file now holds `spec` (it was saved): drafts and "File as opened" follow it. */
    rebase(spec) {
      origin = spec;
      baseHash = specHash(spec);
      drafts?.rebase(baseHash);
      if (!panel.hidden) void renderPanel();
    },
    /** Every snapshot with its media, for an export that opted in. */
    exportHistory: () => exportHistory(backend, host.documentId),
    snapshotCount: async () =>
      backend === null ? 0 : (await listSnapshots(backend, host.documentId)).snapshots.length,
  };
}
