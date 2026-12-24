/**
 * The in-page document editor, bundled with a pinned Tiptap into
 * `editor-runtime.generated.ts` by `scripts/generate-editor-runtime.mjs`.
 * Only a page compiled with `editable: true` carries it.
 *
 * The compiled page stays what a reader sees: with JavaScript off, in print
 * and in Read mode before any edit, the static `<main>` shows the saved
 * content. The editor opens on a projection of the embedded Page Spec
 * (`#ak-edit-source`), and every change is written back over that spec with
 * `mergeProjection`, so ids, locked blocks and every field the editor does not
 * show survive. Nothing here reaches the network.
 */

import { Editor, Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { documentIdFrom } from '../../document/document-identity.ts';
import { mergeProjection, projectBlocks } from '../../document/projection-core.ts';
import { missingTargets, referencedFromOutside } from '../../spec/block-references.ts';
import { referencedAssetIds } from '../../spec/embedded-assets.ts';
import { specHash } from '../../spec/spec-hash.ts';
import { aimAt, blockTargetExtension, namedBlock } from './block-target.js';
import { checkBlocks } from './check.js';
import { blockIndex, fromDoc, toDoc } from './convert.js';
import { createHistory } from './history.js';
import { connectHost, markLanguage, uiLanguage } from './host.js';
import { InsertMenu } from './insert-menu.js';
import { findBlock, Inspector } from './inspector.js';
import { humanize, MEDIA_TYPES, readManifest } from './manifest.js';
import { admitAsset, assetEntry, assetTotals, pickFile, readAsset } from './media.js';
import {
  blockCommands,
  blockIdExtension,
  placeholderExtension,
  reviewExtension,
  reviewKey,
} from './plugins.js';
import { createSave } from './save.js';
import { createSaveMenu } from './save-menu.js';
import { allowedHref, editorExtensions } from './schema.js';
import { pageSnapshot } from './snapshot.js';
import { stringsFor } from './strings.js';
import { widgetNode } from './widget.js';

const SVG = 'http://www.w3.org/2000/svg';
/** How long changes are gathered before the spec is rebuilt while typing. */
const REFRESH_MS = 150;
const ICONS = {
  read: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  edit: 'M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  review: 'M9 11l3 3L22 4 M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
  bold: 'M6 4h8a4 4 0 0 1 0 8H6Z M6 12h9a4 4 0 0 1 0 8H6Z',
  italic: 'M19 4h-9 M14 20H5 M15 4 9 20',
  code: 'm16 18 6-6-6-6 M8 6l-6 6 6 6',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7 M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  undo: 'M3 7v6h6 M21 17a9 9 0 0 0-15-6.7L3 13',
  redo: 'M21 7v6h-6 M3 17a9 9 0 0 1 15-6.7L21 13',
  insert: 'M12 5v14 M5 12h14',
  up: 'm18 15-6-6-6 6',
  down: 'm6 9 6 6 6-6',
  duplicate: 'M8 8h12v12H8Z M4 16V4h12',
  remove: 'M3 6h18 M8 6V4h8v2 M19 6l-1 14H6L5 6',
  download: 'M12 3v12 m-5-5 5 5 5-5 M5 21h14',
};

function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ak-ed-icon');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

let tipCount = 0;

/** A button with a tooltip that shows on hover and on keyboard focus. */
function button({ name, label, tip, shortcut, text = false, onClick }) {
  const wrap = document.createElement('span');
  wrap.className = 'ak-ed-tool';
  const control = document.createElement('button');
  control.type = 'button';
  control.className = `ak-ed-btn${text ? ' ak-ed-btn--text' : ''}`;
  control.dataset.action = name;
  if (ICONS[name] !== undefined) control.append(icon(name));
  const caption = document.createElement('span');
  caption.className = text ? 'ak-ed-btn-label' : 'ak-sr';
  caption.textContent = label;
  control.append(caption);
  const tooltip = document.createElement('span');
  tooltip.className = 'ak-ed-tip';
  tooltip.setAttribute('role', 'tooltip');
  tipCount += 1;
  tooltip.id = `ak-ed-tip-${tipCount}`;
  tooltip.textContent = shortcut === undefined ? (tip ?? label) : `${tip ?? label} · ${shortcut}`;
  control.setAttribute('aria-describedby', tooltip.id);
  control.addEventListener('mousedown', (event) => event.preventDefault());
  control.addEventListener('click', onClick);
  wrap.append(control, tooltip);
  return { wrap, control };
}

function collectIds(value, into = new Set()) {
  if (Array.isArray(value)) for (const item of value) collectIds(item, into);
  else if (value !== null && typeof value === 'object') {
    if (typeof value.id === 'string') into.add(value.id);
    for (const child of Object.values(value)) collectIds(child, into);
  }
  return into;
}

/** The block object with this id, at any depth of the spec's blocks. */
function findSpecBlock(spec, id) {
  let found = null;
  const walk = (value) => {
    if (found !== null) return;
    if (Array.isArray(value)) for (const item of value) walk(item);
    else if (value !== null && typeof value === 'object') {
      if (value.id === id && typeof value.type === 'string') {
        found = value;
        return;
      }
      for (const [key, child] of Object.entries(value)) if (key !== 'on') walk(child);
    }
  };
  walk(spec?.blocks);
  return found;
}

/** Every block of a spec by id, with a section's children left out of its own entry. */
function blocksById(spec) {
  const out = new Map();
  const walk = (list) => {
    for (const block of list ?? []) {
      if (block === null || typeof block !== 'object') continue;
      if (typeof block.id === 'string') {
        const { blocks, ...own } = block;
        out.set(block.id, JSON.stringify(block.type === 'section' ? own : block));
      }
      if (block.type === 'section') walk(block.blocks);
    }
  };
  walk(spec?.blocks);
  return out;
}

function slug(title) {
  const base = String(title ?? 'page')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/giu, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '');
  return base === '' ? 'page' : base.slice(0, 60);
}

/** A code block with an editable language field above its text. */
function codeBlockView(strings) {
  return (node, view, getPos) => {
    const dom = document.createElement('div');
    dom.className = 'ak-code ak-ed-code';
    const head = document.createElement('div');
    head.className = 'ak-code-head ak-ed-code-head';
    head.contentEditable = 'false';
    const language = document.createElement('input');
    language.className = 'ak-ed-code-lang';
    language.setAttribute('aria-label', strings.language);
    language.placeholder = 'text';
    language.spellcheck = false;
    language.maxLength = 32;
    head.append(language);
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    pre.append(code);
    dom.append(head, pre);
    const sync = (current) => {
      if (document.activeElement !== language) language.value = current.attrs.language ?? '';
      language.disabled = !view.editable;
      dom.dataset.blockId = current.attrs.blockId ?? '';
    };
    language.addEventListener('change', () => {
      const pos = getPos();
      if (typeof pos !== 'number') return;
      const value = language.value.trim().toLowerCase();
      view.dispatch(view.state.tr.setNodeAttribute(pos, 'language', value === '' ? null : value));
    });
    sync(node);
    return {
      dom,
      contentDOM: code,
      update(next) {
        if (next.type !== node.type) return false;
        sync(next);
        return true;
      },
      stopEvent: (event) => event.target === language,
      ignoreMutation: (mutation) => head.contains(mutation.target),
    };
  };
}

function boot() {
  const source = document.getElementById('ak-edit-source');
  const main = document.getElementById('ak-main-content');
  if (source === null || main === null) return;
  // `origin` is the file's spec: dirty state and review compare against it.
  // `base` is what the editor projects and merges over; it differs from the
  // origin only after a draft or a snapshot was restored.
  let origin = JSON.parse(source.textContent ?? 'null');
  let baseJson = JSON.stringify(origin);
  let baseById = blocksById(origin);
  // What the compiled `<main>` shows. Saving moves `origin`, not `<main>`.
  const compiledJson = baseJson;
  const manifest = readManifest();
  let base = origin;
  let baseBlocks = projectBlocks(base, { inspector: manifest.inspector });
  let baseIndex = blockIndex(baseBlocks);
  const { id: identity, theme, themes } = readIdentity(origin);
  const strings = stringsFor(uiLanguage());
  const root = document.documentElement;
  // The page as saved, before any reader interaction (filters, tabs, bound controls).
  const snapshot = pageSnapshot(main);
  // The files `base` carries, and those its blocks use; a restore replaces both.
  let baseAssets = base?.assets ?? {};
  let baseUsedAssets = referencedAssetIds(base?.blocks);
  // Files embedded during this session, by asset id.
  const added = {};
  /** Files admitted since the last refresh; they count toward the caps until it runs. */
  let pending = {};
  const label = (type) => strings.types[type] ?? strings.blocks[type] ?? humanize(type);

  let editor = null;
  let menu = null;
  let inspector = null;
  // Listeners the editor adds outside its own elements, removed together.
  const lifetime = new AbortController();
  let mode = 'read';
  /** True while a restore runs: nothing may change what it is replacing. */
  let locked = false;
  let current = origin;
  let dirty = false;
  let problems = [];
  /** The timer of a refresh that still has to run; 0 when `current` is up to date. */
  let refreshTimer = 0;
  // A one-off message (a refused file, a file added) stays until the content
  // changes or another message replaces it, for the same reason as the outcome
  // below: a draft write or history notice re-renders the status at any time.
  let notice = '';
  // Empty until the next status render binds the notice to the content then:
  // a notice set right after an edit must outlive that edit, unlike the outcome.
  let noticeFor = '';
  // The outcome of the last save or export stays on screen until the content
  // changes or another save starts: a later draft write re-renders the status
  // and must not wipe "the file was downloaded instead" before it is read.
  let outcome = '';
  let outcomeFor = '';

  // --- toolbar -------------------------------------------------------------
  const bar = document.createElement('div');
  bar.className = 'ak-ed-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', strings.toolbar);

  const modes = document.createElement('div');
  modes.className = 'ak-ed-modes';
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', strings.modes);
  const modeButtons = {};
  for (const [name, label, tip] of [
    ['read', strings.read, strings.readTip],
    ['edit', strings.edit, strings.editTip],
    ['review', strings.review, strings.reviewTip],
  ]) {
    const { wrap, control } = button({
      name,
      label,
      tip,
      text: true,
      onClick: () => setMode(name),
    });
    modeButtons[name] = control;
    modes.append(wrap);
  }

  const format = document.createElement('div');
  format.className = 'ak-ed-format';
  format.hidden = true;
  const run = (fn) => () => {
    if (editor === null) return;
    settle();
    fn(editor.chain().focus()).run();
  };
  /** The last refusal shown; a command that runs takes it off the screen. */
  let refusal = '';
  function settle() {
    if (notice === '' || notice !== refusal) return;
    notice = '';
    renderStatus();
  }
  const mac = /Mac|iPhone|iPad/u.test(navigator.platform);
  const mod = mac ? '⌘' : 'Ctrl';
  /** A button that acts on the block it names when it is pressed. */
  function blockButton(name, text, shortcut, command) {
    let pressed = null;
    const made = button({
      name,
      label: text,
      shortcut,
      onClick: () => {
        const id = pressed || made.control.dataset.target || null;
        pressed = null;
        if (editor !== null && aim(id)) command(editor.chain().focus()).run();
      },
    });
    const press = () => {
      pressed = made.control.dataset.target ?? null;
    };
    made.control.addEventListener('pointerdown', press);
    made.control.addEventListener('keydown', press);
    made.target = (id, blockName) => {
      made.control.dataset.target = id ?? '';
      // Not `disabled`: the button keeps the focus and its place in tab order.
      made.control.setAttribute('aria-disabled', String(id === null));
      const tip = made.wrap.querySelector('[role="tooltip"]');
      const next = [text, blockName, shortcut].filter(Boolean).join(' · ');
      if (tip.textContent !== next) tip.textContent = next;
    };
    return made;
  }

  /** True when the selection is in the named block; says why when it is not. */
  function aim(id) {
    if (editor === null) return false;
    const named = namedBlock(editor.state, id ?? undefined);
    // Nothing is named (the whole page is selected): nothing to act on.
    if (named.id === null) return false;
    const result = aimAt(editor.view, named.id);
    if (result === 'ready') {
      settle();
      return true;
    }
    const type = named.node?.attrs.specType ?? named.node?.type.name;
    refusal = result === 'gone' ? strings.targetGone : strings.targetMoved(label(type));
    say(refusal);
    return false;
  }

  /** Show on the block buttons which block they would act on. */
  function syncTarget() {
    if (editor === null) return;
    const { id, node } = namedBlock(editor.state);
    // The settings panel is for one block: once another one is named, it goes.
    if (inspector?.open && inspector.blockId !== id) inspector.close();
    const type = node?.attrs.specType ?? node?.type.name;
    for (const item of blockTools.slice(1)) item.target(id, type === undefined ? '' : label(type));
  }

  const markButtons = {
    bold: button({
      name: 'bold',
      label: strings.bold,
      shortcut: `${mod}+B`,
      onClick: run((c) => c.toggleBold()),
    }),
    italic: button({
      name: 'italic',
      label: strings.italic,
      shortcut: `${mod}+I`,
      onClick: run((c) => c.toggleItalic()),
    }),
    code: button({
      name: 'code',
      label: strings.code,
      shortcut: `${mod}+E`,
      onClick: run((c) => c.toggleMark('code')),
    }),
    link: button({
      name: 'link',
      label: strings.link,
      shortcut: `${mod}+K`,
      onClick: () => toggleLinkForm(),
    }),
  };
  const history = [
    button({
      name: 'undo',
      label: strings.undo,
      shortcut: `${mod}+Z`,
      onClick: run((c) => c.undo()),
    }),
    button({
      name: 'redo',
      label: strings.redo,
      shortcut: `${mod}+Shift+Z`,
      onClick: run((c) => c.redo()),
    }),
  ];
  const blockTools = [
    button({
      name: 'insert',
      label: strings.insert,
      tip: strings.insertTip,
      shortcut: '/',
      onClick: () => openInsert(),
    }),
    blockButton('up', strings.moveUp, 'Alt+↑', (c) => c.moveBlock('up')),
    blockButton('down', strings.moveDown, 'Alt+↓', (c) => c.moveBlock('down')),
    blockButton('duplicate', strings.duplicate, `${mod}+Shift+D`, (c) => c.duplicateBlock()),
    blockButton('remove', strings.remove, `${mod}+Shift+⌫`, (c) => c.deleteBlock()),
  ];
  const group = (items) => {
    const element = document.createElement('div');
    element.className = 'ak-ed-group';
    element.append(...items.map((item) => item.wrap));
    return element;
  };
  format.append(group(Object.values(markButtons)), group(history), group(blockTools));

  const linkForm = document.createElement('form');
  linkForm.className = 'ak-ed-link';
  linkForm.hidden = true;
  const linkInput = document.createElement('input');
  linkInput.className = 'ak-ed-link-input';
  linkInput.setAttribute('aria-label', strings.linkPrompt);
  linkInput.placeholder = 'https://';
  const linkApply = document.createElement('button');
  linkApply.type = 'submit';
  linkApply.className = 'ak-ed-btn ak-ed-btn--text';
  linkApply.textContent = strings.linkApply;
  const linkRemove = document.createElement('button');
  linkRemove.type = 'button';
  linkRemove.className = 'ak-ed-btn ak-ed-btn--text';
  linkRemove.textContent = strings.linkRemove;
  linkForm.append(linkInput, linkApply, linkRemove);
  linkForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const href = linkInput.value.trim();
    if (!allowedHref(href)) {
      linkInput.setCustomValidity(strings.linkInvalid);
      linkInput.reportValidity();
      return;
    }
    linkInput.setCustomValidity('');
    editor?.chain().focus().extendMarkRange('link').setLink({ href }).run();
    linkForm.hidden = true;
  });
  linkInput.addEventListener('input', () => linkInput.setCustomValidity(''));
  linkRemove.addEventListener('click', () => {
    editor?.chain().focus().extendMarkRange('link').unsetLink().run();
    linkForm.hidden = true;
  });
  linkForm.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      linkForm.hidden = true;
      editor?.commands.focus();
    }
  });

  const status = document.createElement('p');
  status.className = 'ak-ed-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  function downloadSpec(spec) {
    const blob = new Blob([`${JSON.stringify(spec, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slug(spec?.meta?.title)}.page.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  const download = button({
    name: 'download',
    label: strings.download,
    tip: strings.downloadTip,
    text: true,
    onClick: () => {
      flush();
      if (problems.length > 0) return;
      downloadSpec(current);
    },
  });
  download.control.classList.add('ak-ed-download');

  // A host that owns saves owns the history too; showing both would confuse.
  const host = connectHost();

  const docHistory = createHistory({
    documentId: identity,
    origin,
    current: () => {
      flush();
      return current;
    },
    valid: () => {
      flush();
      return problems.length === 0;
    },
    load: loadSpec,
    lock: lockEditing,
    onStatus: () => renderStatus(),
    onOpen: () => inspector?.close(),
    editorStrings: strings,
    hosted: host !== null,
    remote: host?.remote === true,
    scope: host?.scope,
    owner: host,
    fileMissing: host?.missing === true,
    saveAsNew: host === null ? null : (spec) => host.saveCopy(spec),
    download: downloadSpec,
  });

  const saver = createSave({
    documentId: identity,
    theme,
    themes,
    current: () => {
      flush();
      return current;
    },
    origin: () => origin,
    valid: () => {
      flush();
      return problems.length === 0;
    },
    onSaved: markSaved,
    history: docHistory,
    adapter: host,
  });
  const saveMenu = saver.available
    ? createSaveMenu(saver, {
        notify: (text) => {
          outcome = text;
          outcomeFor = JSON.stringify(current);
          renderStatus();
        },
        history: docHistory,
      })
    : null;
  if (saveMenu !== null) download.control.classList.remove('ak-ed-download');
  // On a narrow screen the toolbar is one row; this shows the rest of it.
  const more = button({
    name: 'tools',
    label: strings.more,
    text: true,
    onClick: () => showMore(bar.dataset.more !== 'open'),
  });
  more.wrap.classList.add('ak-ed-tools');
  more.control.setAttribute('aria-expanded', 'false');
  if (saveMenu !== null) download.wrap.classList.add('ak-ed-overflow');
  if (host === null) docHistory.button.classList.add('ak-ed-overflow');

  bar.append(
    modes,
    format,
    linkForm,
    status,
    ...(host === null ? [docHistory.button] : []),
    ...(saveMenu === null ? [] : [saveMenu.wrap]),
    download.wrap,
    more.wrap,
  );
  function showMore(open) {
    if (open) bar.dataset.more = 'open';
    else delete bar.dataset.more;
    more.control.setAttribute('aria-expanded', String(open));
  }
  // The keyboard goes on to the first action shown; a tap or click stays put.
  more.control.addEventListener('keydown', (event) => {
    if ((event.key !== 'Enter' && event.key !== ' ') || bar.dataset.more === 'open') return;
    event.preventDefault();
    showMore(true);
    const shown = [...bar.querySelectorAll('.ak-ed-format button, button.ak-ed-overflow')];
    shown.find((control) => !control.disabled && control.offsetParent !== null)?.focus();
  });
  docHistory.button.addEventListener('click', () => showMore(false));
  bar.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    bar.dataset.tips = 'off';
    if (bar.dataset.more === 'open') {
      showMore(false);
      more.control.focus();
    }
  });
  const aboveBar = {
    top: 0,
    left: 0,
    right: 0,
    get bottom() {
      return bar.offsetHeight + 24;
    },
  };
  /** A bar that grew by `grown` pixels must not now lie over the caret. */
  function uncoverCaret(grown) {
    if (editor === null || mode !== 'edit') return;
    const caret = editor.view.coordsAtPos(editor.state.selection.head).bottom;
    const top = bar.getBoundingClientRect().top;
    // Only what the growth covered: a caret the reader scrolled away stays.
    if (caret > top && caret <= top + grown + 8)
      window.scrollBy({ top: caret - top + 8, behavior: 'instant' });
  }
  // Panels and sheets sit above the toolbar, whatever its height is now.
  let barHeight = 0;
  const barSize = new ResizeObserver(() => {
    const grown = barHeight === 0 ? 0 : bar.offsetHeight - barHeight;
    barHeight = bar.offsetHeight;
    root.style.setProperty('--ak-ed-bar-height', `${barHeight}px`);
    if (grown > 0) uncoverCaret(grown);
  });
  barSize.observe(bar);
  bar.addEventListener('pointermove', () => delete bar.dataset.tips);
  document.body.append(
    docHistory.banner,
    bar,
    docHistory.panel,
    ...(saveMenu === null ? [] : [saveMenu.menu]),
  );
  for (const chrome of [docHistory.banner, bar, docHistory.panel, saveMenu?.menu])
    if (chrome) markLanguage(chrome);
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 's') {
      if (saveMenu === null) return;
      event.preventDefault();
      flush();
      if (dirty && problems.length === 0) void saveMenu.save();
    }
  });
  root.classList.add('ak-ed-ready');

  // --- editor --------------------------------------------------------------
  function mount() {
    if (editor !== null) return;
    const host = document.createElement('div');
    host.className = 'ak-ed-host';
    main.after(host);
    editor = new Editor({
      element: host,
      injectCSS: false,
      content: toDoc(baseBlocks),
      extensions: [
        ...editorExtensions(strings, snapshot),
        blockIdExtension({
          reserved: collectIds([origin, base]),
          onRefused: () => {
            notice = strings.lockedCopy;
            noticeFor = '';
          },
        }),
        blockCommands.configure({ canRemove, aim: () => aim() }),
        blockTargetExtension(),
        Extension.create({
          name: 'akRestoreLock',
          addProseMirrorPlugins: () => [
            new Plugin({ filterTransaction: (tr) => !(locked && tr.docChanged) }),
          ],
        }),
        widgetNode({
          strings,
          label,
          saved: (id) => {
            const entry = baseIndex.get(id);
            return entry?.kind === 'widget' ? JSON.stringify(entry.fields) : undefined;
          },
          snapshot,
          assets: currentAssets,
          inspect: (id) => inspector?.show(id),
        }),
        placeholderExtension(strings),
        reviewExtension(strings),
        // A plugin, not `editorProps.nodeViews`: that prop would replace the
        // node views the schema's own nodes declare (locked, checklist).
        Extension.create({
          name: 'akCodeBlockView',
          addProseMirrorPlugins: () => [
            new Plugin({ props: { nodeViews: { codeBlock: codeBlockView(strings) } } }),
          ],
        }),
      ],
      editorProps: {
        // Typing scrolls the caret above the toolbar, however tall it is.
        scrollThreshold: aboveBar,
        scrollMargin: aboveBar,
        attributes: {
          class: 'ak-ed-doc',
          'aria-label': document.title,
          'aria-multiline': 'true',
          role: 'textbox',
          spellcheck: 'true',
          lang: root.lang,
        },
        handleKeyDown: (_view, event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
            toggleLinkForm();
            return true;
          }
          // Enter on a selected inspector block opens its settings.
          const selected = editor.state.selection.node;
          if (event.key === 'Enter' && selected?.type.name === 'widget' && !menu?.open) {
            if (!aim()) return true;
            return inspector?.show(selected.attrs.blockId) ?? false;
          }
          return menu?.handleKey(event) ?? false;
        },
      },
      onUpdate: () => update(),
      onTransaction: () => syncTarget(),
      onSelectionUpdate: () => {
        menu?.sync();
        syncFormat();
      },
      onBlur: () =>
        setTimeout(() => {
          if (!bar.contains(document.activeElement)) menu?.hide();
        }, 0),
    });
    menu = new InsertMenu(editor, strings, {
      manifest,
      media: MEDIA_TYPES,
      onMedia: insertMedia,
      // The Insert button's tooltip would sit on top of the open menu.
      onToggle: (open) => blockTools[0].control.setAttribute('aria-expanded', String(open)),
    });
    blockTools[0].control.setAttribute('aria-haspopup', 'listbox');
    blockTools[0].control.setAttribute('aria-controls', 'ak-ed-menu');
    blockTools[0].control.setAttribute('aria-expanded', 'false');
    inspector = new Inspector({
      editor,
      strings,
      manifest,
      label,
      replaceFile,
      onOpen: () => {
        docHistory.close();
        showMore(false);
      },
      // A click on a disabled Save would not leave the field and store it.
      onInput: () => saveMenu?.setEnabled(problems.length === 0),
    });
    // Give every block an id before the first edit.
    editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
  }

  /**
   * The files the saved copy would carry now: those of the last refresh plus
   * any admitted since, before their block reached the document.
   */
  function liveAssets() {
    flush();
    return { ...(current?.assets ?? {}), ...pending };
  }

  /** The spec's assets: the saved ones and those added in this session. */
  function currentAssets() {
    return { ...baseAssets, ...added };
  }

  /**
   * `spec` with its assets: every file a block refers to, plus saved files no
   * saved block used (left as the author wrote them). A file whose last block
   * was removed does not travel on.
   */
  function withAssets(spec) {
    const used = referencedAssetIds(spec?.blocks);
    const assets = {};
    for (const [id, entry] of Object.entries(currentAssets())) {
      if (used.has(id) || (Object.hasOwn(baseAssets, id) && !baseUsedAssets.has(id))) {
        assets[id] = entry;
      }
    }
    const { assets: _old, ...rest } = spec;
    if (Object.keys(assets).length === 0) return rest;
    // Keep the key where the saved spec had it.
    return Object.hasOwn(spec, 'assets') ? { ...spec, assets } : { ...rest, assets };
  }

  /**
   * The editor changed. Rebuilding the spec walks the whole document, which
   * would be felt on every keystroke of a large one, so once the copy is
   * already unsaved the rebuild runs at most every `REFRESH_MS`. Whatever
   * reads the spec calls `flush` first.
   */
  function update() {
    if (!dirty) {
      refresh();
      return;
    }
    inspector?.sync();
    menu?.sync();
    syncFormat();
    if (refreshTimer === 0) refreshTimer = setTimeout(refresh, REFRESH_MS);
  }

  /** Bring `current` up to date with everything typed so far. */
  function flush() {
    inspector?.commitPending();
    if (refreshTimer !== 0) refresh();
  }

  function refresh() {
    clearTimeout(refreshTimer);
    refreshTimer = 0;
    if (editor === null) return;
    const blocks = fromDoc(editor.getJSON(), baseIndex);
    const merged = mergeProjection(base, blocks);
    if (merged.spec !== undefined) {
      current = withAssets(merged.spec);
      pending = {};
    }
    problems = [
      ...merged.diagnostics.map((entry) =>
        entry.details?.reason === 'missing-block' ? strings.pastedBlockLost : entry.message,
      ),
      ...checkBlocks(blocks, strings, {
        manifest,
        label,
        assets: currentAssets,
        isNew: (id) => !baseIndex.has(id),
      }),
      ...(merged.spec === undefined
        ? []
        : missingTargets(current).map(({ target }) => strings.brokenTarget(target))),
    ];
    dirty = JSON.stringify(current) !== baseJson;
    inspector?.sync();
    // Kept even while something needs a fix, so a crash never loses the work;
    // the draft is marked and nothing saves or downloads it until it is fixed.
    docHistory.change(current, { invalid: problems.length > 0 });
    menu?.sync();
    syncFormat();
    if (mode === 'review') markReview();
    renderStatus();
  }

  function changes() {
    const marks = new Map();
    for (const [id, json] of blocksById(current)) {
      const before = baseById.get(id);
      if (before === undefined) marks.set(id, 'new');
      else if (before !== json) marks.set(id, 'changed');
    }
    return marks;
  }

  function markReview() {
    if (editor === null) return;
    const marks = mode === 'review' ? changes() : null;
    editor.view.dispatch(editor.state.tr.setMeta(reviewKey, marks).setMeta('addToHistory', false));
  }

  function renderStatus() {
    let text = strings.statusClean;
    let state = 'clean';
    if (problems.length > 0) {
      text = `${strings.statusInvalid}: ${problems[0]}`;
      state = 'invalid';
    } else if (dirty) {
      text =
        mode === 'review'
          ? `${strings.statusChanged(changes().size)} · ${strings.statusDirty}`
          : strings.statusDirty;
      state = 'dirty';
    }
    const draft = docHistory.status();
    if (draft !== null && state === 'invalid' && draft.state !== 'clean') {
      text = `${text} · ${draft.text}`;
    } else if (
      draft !== null &&
      state !== 'invalid' &&
      // With nothing unsaved, a draft write still due is only the old one going.
      (dirty || draft.state === 'failed' || draft.state === 'unavailable')
    ) {
      text =
        mode === 'review' && dirty
          ? `${strings.statusChanged(changes().size)} · ${draft.text}`
          : draft.text;
      if (draft.state === 'failed' || draft.state === 'unavailable') state = 'warning';
    }
    if (outcome !== '' && JSON.stringify(current) !== outcomeFor) outcome = '';
    const snapshot = JSON.stringify(current);
    if (notice !== '' && noticeFor === '' && refreshTimer === 0) noticeFor = snapshot;
    else if (notice !== '' && noticeFor !== '' && snapshot !== noticeFor) notice = '';
    const extra = [outcome, notice, docHistory.takeNotice()].filter((part) => part !== '');
    if (extra.length > 0) text = `${extra.join(' · ')} · ${text}`;
    status.dataset.draft = draft?.state ?? 'none';
    // The states of ordinary typing keep two lines, so the bar does not jump.
    // A warning, a failure or a problem is read in full.
    status.toggleAttribute(
      'data-full',
      extra.length > 0 || state === 'warning' || state === 'invalid',
    );
    // Writing the same text again would have a screen reader say it again.
    const said = locked ? strings.restoring : text;
    if (status.textContent !== said) status.textContent = said;
    status.dataset.state = state;
    root.dataset.akEditStatus = state;
    download.control.disabled = !dirty || problems.length > 0;
    saveMenu?.setEnabled(dirty && problems.length === 0);
  }

  function syncFormat() {
    if (editor === null) return;
    for (const [name, { control }] of Object.entries(markButtons)) {
      control.setAttribute('aria-pressed', String(editor.isActive(name)));
    }
    history[0].control.disabled = !editor.can().undo();
    history[1].control.disabled = !editor.can().redo();
  }

  function toggleLinkForm() {
    if (editor === null || mode !== 'edit') return;
    linkForm.hidden = !linkForm.hidden;
    if (!linkForm.hidden) {
      linkInput.value = editor.getAttributes('link').href ?? '';
      linkInput.focus();
    }
  }

  /** Refuse to delete a block that a control elsewhere on the page targets. */
  function canRemove(node) {
    flush();
    const id = node.attrs.blockId;
    const block = id ? findSpecBlock(current, id) : null;
    if (block === null) return true;
    const targets = referencedFromOutside(current, block);
    if (targets.length === 0) return true;
    notice = strings.removeReferenced(targets);
    noticeFor = '';
    renderStatus();
    return false;
  }

  function say(text) {
    flush();
    notice = text;
    noticeFor = '';
    renderStatus();
  }

  /** Ask for a local file and check it; resolves to the asset or null. */
  async function chooseAsset(type) {
    const media = MEDIA_TYPES[type];
    const file = await pickFile(media.accept, lifetime.signal);
    if (file === null) return null;
    say(strings.fileReading);
    const result = await readAsset(file, media.kinds, assetTotals(liveAssets()));
    const problem = result.problem ?? admitAsset(result.asset, liveAssets());
    if (problem !== undefined) {
      say(strings.assetProblem(problem));
      return null;
    }
    added[result.asset.id] = assetEntry(result.asset);
    pending[result.asset.id] = added[result.asset.id];
    return result.asset;
  }

  /** Insert a media block for a local file, then open its settings. */
  async function insertMedia(type, place) {
    const asset = await chooseAsset(type);
    if (asset === null || editor === null) return;
    const fields = { src: `asset:${asset.id}` };
    const stem = (asset.name ?? '').replace(/\.[^.]+$/u, '');
    if (type === 'video' || type === 'audio') fields.title = stem || label(type);
    place({ type: 'widget', attrs: { specType: type, fields } });
    notice = strings.fileAdded(asset.name ?? label(type));
    noticeFor = '';
    const id = editor.state.selection.node?.attrs.blockId;
    if (id) inspector?.show(id);
    refresh();
  }

  /** Swap the file of a media block for another local file. */
  async function replaceFile(blockId) {
    const found = editor === null ? null : findBlock(editor.state.doc, blockId);
    if (found === null) return say(strings.targetGone);
    const asset = await chooseAsset(found.node.attrs.specType);
    const again = asset === null || editor === null ? null : findBlock(editor.state.doc, blockId);
    if (again === null) {
      if (asset !== null) say(strings.targetGone);
      return;
    }
    const fields = { ...(again.node.attrs.fields ?? {}), src: `asset:${asset.id}` };
    notice = strings.fileAdded(asset.name ?? label(again.node.attrs.specType));
    noticeFor = '';
    editor.view.dispatch(editor.state.tr.setNodeAttribute(again.pos, 'fields', fields));
  }

  function openInsert() {
    if (editor === null) return;
    const anchor = blockTools[0].control.getBoundingClientRect();
    menu.show({ left: anchor.left, top: anchor.top, bottom: anchor.bottom }, '', null);
    editor.commands.focus();
  }

  function setMode(next) {
    flush();
    mode = next;
    for (const [name, control] of Object.entries(modeButtons))
      control.setAttribute('aria-pressed', String(name === next));
    if (next !== 'read' || outdated()) mount();
    showMore(false);
    root.dataset.akEditMode = next;
    syncView();
    format.hidden = next !== 'edit';
    linkForm.hidden = true;
    if (editor !== null) {
      editor.setEditable(next === 'edit' && !locked, false);
      menu?.hide();
      if (next !== 'edit') inspector?.close();
      markReview();
      if (next === 'edit') editor.commands.focus();
    }
    renderStatus();
  }

  /** Pause editing, or resume it. */
  function lockEditing(on) {
    if (locked === on) return;
    if (on) {
      flush();
      inspector?.close();
      menu?.hide();
      linkForm.hidden = true;
    }
    locked = on;
    format.inert = on;
    editor?.setEditable(mode === 'edit' && !on, false);
    renderStatus();
  }

  /** True when the compiled `<main>` no longer shows the open content. */
  function outdated() {
    return JSON.stringify(current) !== compiledJson;
  }

  /**
   * Read mode shows `<main>` only while it is current; otherwise the editor,
   * read-only. Print shows `<main>` too, except once a save has left it behind
   * the file, where printing it would give the content from before the save.
   */
  function syncView() {
    root.classList.toggle('ak-ed-on', editor !== null && (mode !== 'read' || outdated()));
    root.classList.toggle('ak-ed-stale', editor !== null && baseJson !== compiledJson);
  }

  /**
   * Replace the editor content with `spec` (a recovered draft or a restored
   * snapshot). The editor is rebuilt on it, so its undo history starts again;
   * what was open before is already kept as a draft or a snapshot.
   */
  function loadSpec(spec) {
    flush();
    if (editor !== null) {
      menu?.hide();
      menu?.element.remove();
      inspector?.destroy();
      const host = editor.options.element;
      editor.destroy();
      host?.remove();
      editor = null;
      menu = null;
      inspector = null;
    }
    base = spec;
    baseBlocks = projectBlocks(base, { inspector: manifest.inspector });
    baseIndex = blockIndex(baseBlocks);
    baseAssets = base?.assets ?? {};
    baseUsedAssets = referencedAssetIds(base?.blocks);
    pending = {};
    current = spec;
    dirty = JSON.stringify(current) !== baseJson;
    mount();
    setMode(mode);
    refresh();
  }

  /** The file now holds `spec`: it becomes the baseline for dirty state, review and drafts. */
  function markSaved(spec) {
    origin = structuredClone(spec);
    baseJson = JSON.stringify(origin);
    baseById = blocksById(origin);
    docHistory.rebase(origin);
    if (editor === null) current = origin;
    dirty = JSON.stringify(current) !== baseJson;
    refresh();
    syncView();
    renderStatus();
  }

  /** Words that neither the file nor a stored draft holds: leaving now could lose them. */
  function unstored() {
    flush();
    return dirty && !docHistory.held();
  }

  window.addEventListener(
    'beforeunload',
    (event) => {
      if (unstored()) event.preventDefault();
    },
    { signal: lifetime.signal },
  );
  // Added before the history's own listeners, so the draft it writes on the
  // way out holds the last keystrokes.
  window.addEventListener('pagehide', flush, { signal: lifetime.signal });
  document.addEventListener('visibilitychange', flush, { signal: lifetime.signal });

  Object.defineProperty(window, 'akEditor', {
    value: Object.freeze({
      spec: () => {
        flush();
        return JSON.parse(JSON.stringify(current));
      },
      unstored,
      status: () => {
        flush();
        return { mode, dirty, problems: [...problems] };
      },
      setMode,
      inspect: (id) => inspector?.show(id) ?? false,
      history: () => docHistory.debug(),
      snapshotHeads: () => docHistory.snapshotHeads(),
      flushDraft: () => {
        flush();
        return docHistory.flush();
      },
      keepDraft: () => {
        flush();
        return docHistory.keep();
      },
      media: () => docHistory.media(),
    }),
  });
  setMode('read');
  void docHistory.start();
}

function readIdentity(origin) {
  const node = document.getElementById('ak-edit-document');
  try {
    const value = JSON.parse(node?.textContent ?? 'null');
    if (
      value !== null &&
      typeof value.id === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,63}$/u.test(value.id)
    ) {
      return { id: value.id, theme: value.theme, themes: value.themes };
    }
  } catch {
    // A page without an identity falls back to its content.
  }
  return { id: documentIdFrom(specHash(origin ?? null)), theme: undefined, themes: undefined };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
