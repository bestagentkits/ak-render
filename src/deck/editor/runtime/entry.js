/**
 * The deck editor, carried only by a deck compiled with `editable: true`
 * (bundled into `deck-runtime.generated.ts`). The file stays what a reader
 * without scripts sees: the audience copy. The editor works on the embedded
 * source and changes it only through the deck operations of the compiler the
 * file carries, so validation and locks decide every edit. Save, Save As, the
 * exports, drafts, snapshots and restore are the page editor's own modules.
 */

import { documentIdFrom } from '../../../document/document-identity.ts';
import { button } from '../../../editor/runtime/button.js';
import { createHistory } from '../../../editor/runtime/history.js';
import { connectHost, uiLanguage } from '../../../editor/runtime/host.js';
import {
  admitAsset,
  assetEntry,
  assetTotals,
  pickFile,
  readAsset,
} from '../../../editor/runtime/media.js';
import { createSave, loadCompiler } from '../../../editor/runtime/save.js';
import { createSaveMenu } from '../../../editor/runtime/save-menu.js';
import { inlinePlainText } from '../../../inline-text.ts';
import { specHash } from '../../../spec/spec-hash.ts';
import { createCanvas } from './canvas.js';
import { el, flushField } from './dom.js';
import { createFrames } from './frames.js';
import { createInspector } from './inspector.js';
import { createMotion } from './motion.js';
import { createRail } from './rail.js';
import { deckStringsFor } from './strings.js';
import { openTextEditor } from './text-editor.js';

/** How long changes are gathered before the slides are drawn again. */
const DRAW_MS = 120;
const UNDO_LIMIT = 200;
const IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/gif,image/avif';

// Read while the script runs: a stylesheet made later must carry it.
const NONCE = document.querySelector('style[nonce]')?.nonce ?? '';

function slug(title) {
  const base = String(title ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/giu, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '');
  return base === '' ? 'deck' : base.slice(0, 60);
}

function read(id) {
  try {
    return JSON.parse(document.getElementById(id)?.textContent ?? 'null');
  } catch {
    return null;
  }
}

const isTyping = (target) =>
  target instanceof Element &&
  target.closest('input:not([type=checkbox]),textarea,select,[contenteditable="true"]') !== null;

async function boot() {
  const source = read('ak-edit-source');
  const main = document.querySelector('.ak-doc');
  if (source === null || main === null) return;
  const t = deckStringsFor(uiLanguage());
  /** The file stays the reading view, and says why there is no editor. */
  const cannotEdit = (why) => document.body.prepend(el('p', 'ak-de-missing', why));
  const compiler = await loadCompiler();
  if (compiler === null) {
    cannotEdit(t.noCompiler);
    return;
  }
  const root = document.documentElement;
  const identity = read('ak-edit-document')?.id ?? documentIdFrom(specHash(source));
  const { deck: tools } = compiler;

  let deck = source;
  let origin = source;
  let originHash = specHash(origin);
  let slideId = deck.slides[0].id;
  let selection = [];
  let resolved;
  let preview;
  try {
    resolved = tools.resolve(deck);
    preview = tools.preview(deck);
  } catch (error) {
    cannotEdit(t.cannotOpen(error instanceof Error ? error.message : String(error)));
    return;
  }
  const undoStack = [];
  const redoStack = [];
  let lastKey = null;
  let textEditor = null;
  let editing = null;
  let drawTimer = 0;
  let outcome = '';
  let afterRefusal = null;
  let outcomeDeck = null;
  let locked = false;
  let session = 0;
  let clipboard = null;

  // --- reading the deck ------------------------------------------------------
  const slideIndex = () =>
    Math.max(
      0,
      deck.slides.findIndex((slide) => slide.id === slideId),
    );
  const slide = () => deck.slides[slideIndex()];
  const objectOf = (id) => slide().objects?.find((object) => object.id === id);
  const plain = (value) => (inlinePlainText(value) ?? '').replace(/\s+/gu, ' ').trim();
  function wordsOf(object) {
    if (object.items !== undefined) {
      const first = object.items[0];
      return plain(typeof first === 'string' || Array.isArray(first) ? first : first?.text);
    }
    return plain(object.text ?? object.title ?? object.alt ?? '');
  }
  function slideName(entry) {
    const texts = (entry.objects ?? []).filter((o) => wordsOf(o) !== '');
    const named = texts.find((o) => o.slot === 'title') ?? texts[0];
    return named === undefined ? t.untitled : wordsOf(named).slice(0, 80);
  }
  function objectName(object) {
    const words = wordsOf(object).slice(0, 40);
    return words === '' ? t.types[object.type] : `${t.types[object.type]}: ${words}`;
  }

  // --- changing the deck -----------------------------------------------------
  function say(text, remaining = null) {
    afterRefusal = remaining;
    outcome = text;
    outcomeDeck = deck;
    renderStatus();
  }

  // A refusal belongs to the field or selection that caused it. Keep save
  // and draft notices when the user moves to a different part of the deck.
  function clearRefusal() {
    if (afterRefusal === null) return;
    outcome = afterRefusal;
    afterRefusal = null;
    unsaid = '';
    renderStatus();
  }

  function refuse(why) {
    say(t.refused(why), '');
  }

  /** Make `next` the open deck, one undo step per `key`. */
  function commit(next, key = null) {
    if (next === deck) return;
    unsaid = '';
    if (key === null || key !== lastKey) {
      undoStack.push(snapshot());
      if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    }
    lastKey = key;
    redoStack.length = 0;
    deck = next;
    if (outcomeDeck !== null) outcome = '';
    outcomeDeck = null;
    afterRefusal = null;
    docHistory.change(deck);
    changed();
  }

  /** An undo step: the deck with the slide and objects it was seen with. */
  function snapshot() {
    return { deck, slideId, selection };
  }

  function changed() {
    if (!deck.slides.some((entry) => entry.id === slideId)) {
      slideId = deck.slides[0].id;
    }
    selection = selection.filter((id) => objectOf(id) !== undefined);
    renderStatus();
    clearTimeout(drawTimer);
    drawTimer = setTimeout(draw, textEditor === null && lastKey === null ? 0 : DRAW_MS);
  }

  const audienceSees = (candidate) => candidate.slides.some((entry) => entry.hidden !== true);

  /**
   * Run deck operations in order as one change: all of them, or none. Returns
   * what the last one created, or null when any was refused.
   */
  function run(steps, key) {
    if (locked) return null;
    let next = deck;
    const created = [];
    for (const step of steps) {
      let result;
      try {
        result = step(tools.ops, next);
      } catch (error) {
        refuse(error instanceof Error ? error.message : String(error));
        draw();
        return null;
      }
      if (!result.ok) {
        const failure = result.diagnostics.find((d) => d.severity === 'error');
        const { lock, object } = failure?.details ?? {};
        const item = lock && objectOf(object);
        refuse(item ? t.unlockFirst(t.lockName[lock], objectName(item)) : (failure?.message ?? ''));
        draw();
        return null;
      }
      next = result.deck;
      created.push(...result.created);
    }
    if (!audienceSees(next)) {
      say(t.lastSlide, '');
      draw();
      return null;
    }
    commit(next, key);
    return created;
  }
  const apply = (step, key) => run([step], key);

  function closeText() {
    textEditor?.close();
  }

  /** A change refused while typing was handed over; what follows keeps saying it. */
  let unsaid = '';

  /** Put what is still being typed, in a field or on a slide, into the deck. */
  function settle() {
    const [said, before] = [outcome, deck];
    outcome = '';
    flushField();
    textEditor?.commit();
    if (outcome !== '' && outcomeDeck === deck) unsaid = outcome;
    else if (deck === before) outcome = said;
  }

  function stepHistory(from, to) {
    if (locked) return;
    settle();
    closeText();
    const next = from.pop();
    if (next === undefined) return;
    const onCanvas = canvas.root.contains(document.activeElement);
    to.push(snapshot());
    ({ deck, slideId, selection } = next);
    lastKey = null;
    outcome = '';
    afterRefusal = null;
    docHistory.change(deck);
    changed();
    draw();
    // The step may have taken away the object that had the focus.
    if (onCanvas && !canvas.root.contains(document.activeElement)) {
      canvas.root.focus({ preventScroll: true });
    }
  }
  const undo = () => stepHistory(undoStack, redoStack);
  const redo = () => stepHistory(redoStack, undoStack);

  // --- choosing --------------------------------------------------------------
  function showSlide(id) {
    if (id !== slideId) clearRefusal();
    flushField();
    if (id === slideId) return;
    closeText();
    slideId = id;
    selection = [];
    lastKey = null;
    draw();
  }

  function stepSlide(by) {
    const at = Math.max(0, Math.min(deck.slides.length - 1, slideIndex() + by));
    showSlide(deck.slides[at].id);
  }

  /** A group is chosen whole. */
  const groupOf = (id) =>
    slide().groups?.find((group) => group.members.includes(id))?.members ?? [id];

  function select(ids, mode = 'set') {
    clearRefusal();
    // Choosing redraws the panel, which would take a typed value with it.
    flushField();
    closeText();
    const chosen = ids.flatMap(groupOf);
    if (mode === 'toggle') {
      const off = chosen.every((id) => selection.includes(id));
      selection = off
        ? selection.filter((id) => !chosen.includes(id))
        : [...new Set([...selection, ...chosen])];
    } else selection = [...new Set(chosen)];
    lastKey = null;
    draw();
  }

  // --- slides ----------------------------------------------------------------
  function addSlide() {
    const made = apply((ops, d) =>
      ops.addSlide(
        d,
        { layout: 'title-content', objects: [{ type: 'text', slot: 'title', text: t.newSlide }] },
        slideIndex() + 1,
      ),
    );
    if (made !== null) showSlide(made[0]);
  }
  function duplicateSlide() {
    const made = apply((ops, d) => ops.duplicateSlide(d, slideId));
    if (made !== null) showSlide(made[0]);
  }
  function removeSlide() {
    const at = slideIndex();
    if (apply((ops, d) => ops.removeSlide(d, slideId)) !== null) {
      slideId = deck.slides[Math.min(at, deck.slides.length - 1)].id;
      selection = [];
      draw();
    }
  }
  function toggleSlideHidden() {
    const hidden = slide().hidden === true ? null : true;
    apply((ops, d) => ops.updateSlide(d, slideId, { hidden }));
  }
  function moveSlide(by) {
    const to = slideIndex() + by;
    if (to < 0 || to >= deck.slides.length) return;
    apply((ops, d) => ops.moveSlide(d, slideId, to));
  }
  function moveSlideTo(id, targetId) {
    const to = deck.slides.findIndex((entry) => entry.id === targetId);
    apply((ops, d) => ops.moveSlide(d, id, to));
  }

  // --- objects ---------------------------------------------------------------
  /** A free-standing box near the middle, stepped aside from one already there. */
  function place(w, h) {
    let x = (1280 - w) / 2;
    let y = (720 - h) / 2;
    const taken = () => slide().objects?.some((o) => o.frame?.x === x && o.frame.y === y);
    while (taken() && x + w < 1256) {
      x += 24;
      y += 24;
    }
    return { x, y, w, h };
  }

  function add(object) {
    const made = apply((ops, d) => ops.addObject(d, slideId, object));
    if (made !== null) {
      selection = [made[0]];
      draw();
      canvas.focus(made[0]);
    }
  }

  /** Read a picture the person chose; null when there is none to use. */
  async function pickImage() {
    const file = await pickFile(IMAGE_TYPES);
    if (file === null) return null;
    const { asset, problem } = await readAsset(file, ['image'], assetTotals(deck.assets));
    if (problem !== undefined || admitAsset(asset, deck.assets) !== undefined) {
      say(t.badImage);
      return null;
    }
    return asset;
  }
  const withAsset = (d, asset) => ({
    ...d,
    assets: { ...d.assets, [asset.id]: assetEntry(asset) },
  });

  async function addImage() {
    const to = slideId;
    const asset = await pickImage();
    if (asset === null) return;
    const made = apply((ops, d) =>
      ops.addObject(withAsset(d, asset), to, {
        type: 'image',
        src: `asset:${asset.id}`,
        alt: asset.name ?? t.types.image,
        frame: place(480, 320),
      }),
    );
    if (made !== null) select([made[0]]);
  }

  async function replaceImage(id) {
    const asset = await pickImage();
    if (asset === null) return;
    apply((ops, d) => {
      const held = d.slides.flatMap((s) => s.objects ?? []).find((o) => o.id === id);
      const result = ops.updateObject(withAsset(d, asset), id, { src: `asset:${asset.id}` });
      const old = held?.src?.replace(/^asset:/u, '');
      // The replaced picture goes when nothing else shows it; undo brings it back.
      const rest = result.ok ? JSON.stringify({ ...result.deck, assets: undefined }) : '';
      const branded = result.ok && result.deck.brand?.logos?.includes(old);
      if (result.ok && old !== undefined && !branded && !rest.includes(`"asset:${old}"`)) {
        delete result.deck.assets?.[old];
      }
      return result;
    });
  }

  function removeSelection() {
    if (selection.length === 0) return;
    if (run(selection.map((id) => (ops, d) => ops.removeObject(d, id))) !== null) {
      selection = [];
      draw();
      canvas.root.focus({ preventScroll: true });
    }
  }
  function duplicateSelection() {
    if (selection.length === 0) return;
    const made = run(selection.map((id) => (ops, d) => ops.duplicateObject(d, id)));
    if (made !== null) {
      selection = made;
      draw();
      canvas.focus(made[0]);
    }
  }
  function nudge(dx, dy) {
    if (selection.length > 0) apply((ops, d) => ops.nudgeObjects(d, selection, dx, dy));
  }
  /** Write the sides of `next` that differ from where the object is drawn. */
  function reframe(id, next) {
    const now = resolved.slides[slideIndex()].objects.find((o) => o.id === id)?.frame;
    const changes = Object.fromEntries(
      ['x', 'y', 'w', 'h'].filter((key) => next[key] !== now?.[key]).map((key) => [key, next[key]]),
    );
    if (Object.keys(changes).length > 0) {
      apply((ops, d) => ops.moveObject(d, id, { frame: changes }));
    }
  }
  const rotate = (ids, degrees) => apply((ops, d) => ops.rotateObjects(d, ids, degrees));
  function group() {
    apply((ops, d) => ops.groupObjects(d, selection));
  }
  function ungroup() {
    const groups = (slide().groups ?? []).filter((g) =>
      g.members.some((m) => selection.includes(m)),
    );
    if (groups.length > 0) run(groups.map((g) => (ops, d) => ops.ungroupObjects(d, g.id)));
  }
  function reorder(by) {
    if (selection.length !== 1) return;
    const at = slide().objects.findIndex((o) => o.id === selection[0]);
    apply((ops, d) => ops.reorderObject(d, selection[0], at + by));
  }

  function editText(id) {
    if (locked) return;
    const object = objectOf(id);
    if (object === undefined) return;
    if (object.type !== 'text' && object.type !== 'shape') {
      select([id]);
      inspector.root.querySelector('input,select,button')?.focus();
      return;
    }
    if (object.locks?.includes('content')) {
      select([id]);
      refuse(`${t.lockedBadge}: ${t.lockName.content}`);
      return;
    }
    closeText();
    selection = [id];
    const placed = resolved.slides[slideIndex()].objects.find((o) => o.id === id);
    const drawn = canvas.frame.contentDocument?.getElementById(
      `ak-o-${id.replace(/[^a-z0-9-]/giu, '-')}`,
    );
    const look = drawn ? canvas.frame.contentWindow.getComputedStyle(drawn) : null;
    const ground = canvas.frame.contentDocument?.querySelector('.ak-frame');
    editing = id;
    session += 1;
    const key = `text:${id}:${session}`;
    textEditor = openTextEditor({
      stage: canvas.stage,
      object,
      strings: t,
      onChange: (changes) => apply((ops, d) => ops.updateObject(d, id, changes), key),
      onClose: () => {
        textEditor = null;
        editing = null;
        lastKey = null;
        draw();
        canvas.focus(id);
      },
    });
    const box = textEditor.root;
    box.style.left = `${(placed.frame.x / 1280) * 100}%`;
    box.style.top = `${(placed.frame.y / 720) * 100}%`;
    box.style.width = `${(placed.frame.w / 1280) * 100}%`;
    box.style.minHeight = `${(placed.frame.h / 720) * 100}%`;
    box.dataset.below = String(placed.frame.y < 120);
    if (look !== null) {
      // Never under 12 px: words stay readable while typed on a small screen.
      box.style.setProperty(
        '--ak-de-size',
        `${Math.max(12, (placed.text?.fontSize ?? Number.parseFloat(look.fontSize)) * canvas.scale())}px`,
      );
      box.style.setProperty('--ak-de-font', look.fontFamily);
      box.style.setProperty('--ak-de-ink', look.color);
      box.style.setProperty('--ak-de-align', look.textAlign);
      box.style.setProperty('--ak-de-valign', look.justifyContent);
      box.style.setProperty('--ak-de-weight', look.fontWeight);
      const under = canvas.frame.contentWindow.getComputedStyle(ground).backgroundColor;
      box.style.setProperty('--ak-de-ground', under);
    }
    draw();
  }

  // --- clipboard -------------------------------------------------------------
  function assetsOf(items) {
    const used = JSON.stringify(items);
    return Object.fromEntries(
      Object.entries(deck.assets ?? {}).filter(([id]) => used.includes(`"asset:${id}"`)),
    );
  }

  function copySelection(target) {
    const slides = target instanceof Element && target.closest('.ak-de-rail') !== null;
    const items = slides
      ? [slide()]
      : (slide().objects ?? []).filter((o) => selection.includes(o.id));
    const list = items.length > 0 ? items : [slide()];
    return structuredClone({
      akDeck: 1,
      kind: items.length === 0 || slides ? 'slides' : 'objects',
      items: list,
      assets: assetsOf(list),
    });
  }

  function onCopy(event, cut) {
    if (isTyping(event.target) || String(window.getSelection()) !== '') return;
    const payload = copySelection(event.target);
    clipboard = payload;
    event.clipboardData.setData('text/plain', JSON.stringify(payload));
    event.preventDefault();
    say(t.copied(payload.items.length));
    if (cut) {
      if (payload.kind === 'objects') removeSelection();
      else removeSlide();
    }
  }

  function onPaste(event) {
    if (isTyping(event.target)) return;
    const text = event.clipboardData.getData('text/plain');
    let payload = text === '' ? clipboard : null;
    try {
      payload ??= JSON.parse(text);
    } catch {
      return;
    }
    if (payload?.akDeck !== 1 || !Array.isArray(payload.items)) return;
    event.preventDefault();
    if (payload.kind === 'slides') {
      const made = apply((ops, d) =>
        ops.pasteSlides(d, payload.items, slideIndex() + 1, payload.assets),
      );
      if (made !== null) {
        showSlide(made[0]);
        say(t.pasted(payload.items.length));
      }
      return;
    }
    const made = apply((ops, d) => ops.pasteObjects(d, slideId, payload.items, payload.assets));
    if (made !== null) {
      selection = made.filter((id) => objectOf(id) !== undefined);
      say(t.pasted(payload.items.length));
      draw();
      canvas.focus(selection[0]);
    }
  }

  // --- collisions ------------------------------------------------------------
  /**
   * Why objects of this slide collide with each other or the edge, as the
   * compiler found it: `list` for the inspector, `badges` for the canvas.
   */
  function collisions(current, objects) {
    const list = [];
    const badges = new Map();
    const named = (id) => `“${objectName(current.objects.find((o) => o.id === id))}”`;
    /** Whether "Reset to layout" would undo the hand placement. */
    const resettable = (id) =>
      objects.some((o) => o.id === id && o.slot !== undefined && o.source.frame !== undefined);
    const badge = (id, text) => badges.set(id, badges.get(id) ?? text);
    for (const found of preview.diagnostics ?? []) {
      const rule = found.details?.rule;
      if (rule === 'deck/overlap' && found.details.slide === current.id) {
        for (const pair of found.details.pairs) {
          const [under, over] = pair;
          const hand = [over, under].find((id) => found.details.manual.includes(id));
          list.push({
            text:
              hand === undefined
                ? t.covers(named(over), named(under))
                : t.coversByHand(named(hand), named(hand === over ? under : over)),
            reset: hand !== undefined && resettable(hand) ? hand : null,
          });
          badge(over, t.overlapBadge(named(under)));
          badge(under, t.overlapBadge(named(over)));
        }
      } else if (rule === 'deck/bounds') {
        const at = /^slides\[(\d+)\]\.objects\[(\d+)\]/u.exec(found.path ?? '');
        const id = Number(at?.[1]) === slideIndex() ? current.objects[Number(at[2])]?.id : null;
        if (id == null) continue;
        list.push({ text: t.offStage(named(id)), reset: resettable(id) ? id : null });
        badge(id, t.offStageBadge);
      }
    }
    return { list, badges };
  }

  // --- the page --------------------------------------------------------------
  const app = {
    strings: t,
    get layouts() {
      return tools.layoutsOf(deck);
    },
    limits: tools.limits,
    frames: createFrames(NONCE),
    slideName,
    objectName,
    selected: () => selection,
    select,
    editText,
    nudge,
    reframe,
    rotate,
    // The inspector keeps its listeners across draws. Read the angle at
    // the time of the edit, including any change made by Undo or a drag.
    rotateTo: (id, angle) => rotate([id], angle - (objectOf(id)?.frame?.rotation ?? 0)),
    apply,
    redraw: draw,
    replaceImage,
    badNumber: () => refuse(t.badNumber),
    showSlide,
    stepSlide,
    addSlide,
    duplicateSlide,
    removeSlide,
    toggleSlideHidden,
    moveSlide,
    moveSlideTo,
    canvasResized: () => closeText(),
    motion: (id) => tools.motion(deck, id),
  };

  const shell = el('div', 'ak-de');
  const head = el('header', 'ak-de-head');
  const name = el('h1', 'ak-de-title', deck.meta.title);
  const status = el('p', 'ak-ed-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const actions = el('div', 'ak-de-actions');
  const make = (into, action, label, onClick, extra = {}) => {
    const made = button({ name: action, label, onClick, ...extra });
    into.append(made.wrap);
    return made.control;
  };
  const undoButton = make(actions, 'undo', t.undo, undo, { shortcut: 'Ctrl+Z' });
  const redoButton = make(actions, 'redo', t.redo, redo, { shortcut: 'Ctrl+Shift+Z' });

  const rail = createRail(app);
  const canvas = createCanvas(app);
  canvas.root.tabIndex = -1;
  app.motionUi = createMotion(app, () => canvas.frame);
  const inspector = createInspector(app);
  const center = el('main', 'ak-de-center');
  const tools2 = el('div', 'ak-de-tools');
  tools2.setAttribute('role', 'toolbar');
  const addGroup = el('div', 'ak-ed-group');
  const tool = (into, action, label, onClick, extra = {}) =>
    make(into, action, label, onClick, { text: true, ...extra });
  tool(
    addGroup,
    'add-text',
    t.addText,
    () => add({ type: 'text', text: t.newText, frame: place(480, 96) }),
    {
      tip: t.addTextTip,
    },
  );
  tool(
    addGroup,
    'add-shape',
    t.addShape,
    () =>
      add({
        type: 'shape',
        shape: 'round-rect',
        fill: 'surface',
        stroke: 'accent',
        frame: place(360, 200),
      }),
    { tip: t.addShapeTip },
  );
  tool(addGroup, 'add-image', t.addImage, () => void addImage(), { tip: t.addImageTip });
  tool(
    addGroup,
    'add-table',
    t.addTable,
    () =>
      add({
        type: 'table',
        columns: [`${t.column} 1`, `${t.column} 2`],
        rows: [['', '']],
        frame: place(640, 240),
      }),
    { tip: t.addTableTip },
  );
  tool(
    addGroup,
    'add-chart',
    t.addChart,
    () =>
      add({
        type: 'chart',
        chart: 'column',
        categories: [`${t.category} 1`, `${t.category} 2`],
        series: [{ name: `${t.series} 1`, values: [3, 5] }],
        frame: place(720, 400),
      }),
    { tip: t.addChartTip },
  );
  const objectGroup = el('div', 'ak-ed-group');
  const forSelection = [
    make(objectGroup, 'duplicate', t.duplicate, duplicateSelection, { shortcut: 'Ctrl+D' }),
    make(objectGroup, 'remove', t.remove, removeSelection, { shortcut: 'Delete' }),
  ];
  const groupButton = tool(objectGroup, 'group', t.group, group, { shortcut: 'Ctrl+G' });
  const ungroupButton = tool(objectGroup, 'ungroup', t.ungroup, ungroup, {
    shortcut: 'Ctrl+Shift+G',
  });
  tools2.append(addGroup, objectGroup);

  const notes = el('textarea', 'ak-de-notes-input');
  notes.id = 'ak-de-notes';
  notes.rows = 3;
  const notesBox = el('div', 'ak-de-notes');
  const notesLabel = el('label', 'ak-ed-panel-heading', t.notes);
  notesLabel.htmlFor = notes.id;
  const notesHelp = el('p', 'ak-ed-panel-help', t.notesHelp);
  notesHelp.id = 'ak-de-notes-help';
  notes.setAttribute('aria-describedby', notesHelp.id);
  notesBox.append(notesLabel, notes, notesHelp);
  notes.addEventListener('input', () => {
    const id = slideId;
    apply(
      (ops, d) => ops.updateSlide(d, id, { notes: notes.value === '' ? null : notes.value }),
      `notes:${id}`,
    );
  });
  center.append(tools2, canvas.root, notesBox);

  function downloadSource(spec) {
    const blob = new Blob([`${JSON.stringify(spec, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = el('a');
    link.href = url;
    link.download = `${slug(spec?.meta?.title)}.deck.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  const locksIn = (spec, id) =>
    spec.slides.flatMap((s) => s.objects ?? []).find((o) => o.id === id)?.locks ?? [];

  /**
   * Why `spec` may not replace the open deck. A draft of this very file carries
   * the unlocks its author made, so for it only a lock set since counts.
   */
  function refusal(spec, { ownFile = false } = {}) {
    const overridden = tools
      .lockOverrides(deck, spec)
      .filter(
        ({ object, locks }) =>
          !ownFile || locks.some((lock) => !locksIn(origin, object).includes(lock)),
      );
    if (overridden.length === 0) return '';
    const names = overridden.map(({ object }) => {
      const held = deck.slides.flatMap((s) => s.objects ?? []).find((o) => o.id === object);
      return held === undefined ? object : `“${objectName(held)}”`;
    });
    return t.lockedRestore(names.join(', '));
  }

  /** Set when a program that owns the file, such as Docs Studio, serves it. */
  const host = connectHost();
  /** The locks taken off since the saved file, which saving has to say. */
  function unlockedSince(spec) {
    return origin.slides
      .flatMap((s) => s.objects ?? [])
      .map((object) => ({
        object: object.id,
        locks: (object.locks ?? []).filter((lock) => !locksIn(spec, object.id).includes(lock)),
      }))
      .filter((entry) => entry.locks.length > 0);
  }
  const adapter =
    host === null
      ? null
      : {
          ...host,
          save(spec, options) {
            window.parent.postMessage(
              { type: 'ak-render:unlocked', unlocked: unlockedSince(spec) },
              window.location.origin,
            );
            return host.save(spec, options);
          },
        };

  const docHistory = createHistory({
    documentId: identity,
    origin,
    current: () => {
      settle();
      return deck;
    },
    valid: () => true,
    load: (spec) => {
      closeText();
      commit(spec);
      selection = [];
      draw();
    },
    lock: (on) => {
      if (on) closeText();
      locked = on;
      center.inert = on;
      rail.root.inert = on;
      inspector.root.inert = on;
      renderStatus();
    },
    onStatus: () => renderStatus(),
    onOpen: () => {},
    editorStrings: { statusClean: t.statusClean, kinds: t.kinds },
    hosted: host !== null,
    remote: host?.remote === true,
    scope: host?.scope,
    owner: host,
    fileMissing: host?.missing === true,
    saveAsNew: host === null ? null : (spec) => host.saveCopy(spec),
    download: downloadSource,
    diff: tools.diff,
    strings: t.history,
    refusal,
  });

  const saver = createSave({
    documentId: identity,
    strings: t.save,
    current: () => {
      settle();
      return deck;
    },
    origin: () => origin,
    valid: () => true,
    onSaved: (spec) => {
      origin = spec;
      originHash = specHash(spec);
      docHistory.rebase(spec);
      renderStatus();
    },
    history: docHistory,
    adapter,
  });
  // Kept until the next change: "Saving…" must not be the only report of it.
  const notify = (text) => (unsaid === '' ? say(text) : say(`${unsaid} · ${text}`, text));
  const saveMenu = createSaveMenu(saver, { notify, history: docHistory });
  // Studio owns the history of a file it serves, and lists it itself.
  if (host === null) actions.append(docHistory.button);
  const download = make(actions, 'download', t.download, () => {
    settle();
    downloadSource(deck);
  });
  download.classList.add('ak-de-download');
  actions.append(saveMenu.wrap);
  head.append(name, status, actions);
  const body = el('div', 'ak-de-body');
  body.append(rail.root, center, inspector.root);
  shell.append(head, body);
  document.body.append(shell, docHistory.banner, docHistory.panel, saveMenu.menu);
  // A button keeps the focus where it was, so a typed value is taken first.
  shell.addEventListener(
    'click',
    (event) => {
      if (event.target.closest('button') === null) return;
      // A new action: what an earlier one could not take has been said.
      unsaid = '';
      settle();
    },
    true,
  );
  // The first thing typed can already be undone.
  inspector.root.addEventListener('input', (event) => {
    // Scrubbing only changes the preview. No pending deck edit can be undone.
    if (event.target.dataset.key === 'motion-scrub') return;
    clearRefusal();
    undoButton.disabled = false;
  });
  // Before the history module's own listeners, which write the draft.
  window.addEventListener('pagehide', settle);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') settle();
  });

  function renderStatus() {
    const dirty = specHash(deck) !== originHash;
    let text = dirty ? t.statusDirty : t.statusClean;
    let state = dirty ? 'dirty' : 'clean';
    const draft = docHistory?.status() ?? null;
    if (draft !== null && (dirty || draft.state === 'failed' || draft.state === 'unavailable')) {
      text = draft.text;
      if (draft.state === 'failed' || draft.state === 'unavailable') state = 'warning';
    }
    const cut = (preview.diagnostics ?? []).filter((d) =>
      String(d.details?.rule).endsWith('-overflow'),
    );
    const extra = [
      outcome,
      docHistory?.takeNotice() ?? '',
      cut.length > 0 ? t.overflow(cut.length) : '',
    ].filter((part) => part !== '');
    if (extra.length > 0) text = `${extra.join(' · ')} · ${text}`;
    if (cut.length > 0 && state === 'clean') state = 'warning';
    if (locked) text = t.restoring;
    status.dataset.draft = draft?.state ?? 'none';
    status.dataset.state = state;
    status.toggleAttribute('data-full', extra.length > 0 || state === 'warning');
    // Writing the same text again would have a screen reader say it again.
    if (status.textContent !== text) status.textContent = text;
    status.title = text;
    undoButton.disabled = undoStack.length === 0;
    redoButton.disabled = redoStack.length === 0;
  }

  function draw() {
    app.motionUi?.stop();
    clearTimeout(drawTimer);
    drawTimer = 0;
    try {
      resolved = tools.resolve(deck);
      preview = tools.preview(deck);
    } catch (error) {
      refuse(error instanceof Error ? error.message : String(error));
      return;
    }
    const current = slide();
    slideId = current.id;
    const objects = resolved.slides[slideIndex()].objects;
    const conflicts = collisions(current, objects);
    name.textContent = deck.meta.title;
    const lang = deck.meta.lang ?? 'en';
    rail.render({ deck, preview, slideId, lang });
    const layout = app.layouts.find((entry) => entry.name === current.layout);
    canvas.render({
      objects,
      preview,
      slideId,
      lang,
      selection,
      editing,
      boxes: (layout?.slots ?? []).map((slot) => slot.box),
      conflicts: conflicts.badges,
    });
    // Redrawing would drop a caret; the field already holds what was typed.
    if (textEditor === null)
      inspector.render({
        slide: current,
        previous: deck.slides[slideIndex() - 1],
        objects,
        selection,
        conflicts: conflicts.list,
      });
    // The field never keeps the notes of another slide, focused or not.
    if (document.activeElement !== notes || notes.dataset.slide !== current.id) {
      notes.value = current.notes ?? '';
      notes.dataset.slide = current.id;
    }
    for (const control of forSelection) control.disabled = selection.length === 0;
    groupButton.disabled = selection.length < 2;
    ungroupButton.disabled = !(current.groups ?? []).some((g) =>
      g.members.some((m) => selection.includes(m)),
    );
    renderStatus();
  }

  window.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    const mod = event.ctrlKey || event.metaKey;
    if (mod && key === 's') {
      event.preventDefault();
      unsaid = '';
      void saveMenu.save();
      return;
    }
    if (event.defaultPrevented || isTyping(event.target) || locked) return;
    if (event.target.closest?.('.ak-ed-panel,.ak-ed-save-menu,.ak-ed-recover')) return;
    const onCanvas =
      event.target === document.body ||
      event.target.closest?.('.ak-de-canvas,.ak-de-tools') != null;
    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if (mod && key === 'y') {
      event.preventDefault();
      redo();
    } else if (mod && key === 'a' && onCanvas) {
      event.preventDefault();
      select((slide().objects ?? []).map((o) => o.id));
    } else if (mod && key === 'd' && onCanvas) {
      event.preventDefault();
      duplicateSelection();
    } else if (mod && key === 'g') {
      event.preventDefault();
      if (event.shiftKey) ungroup();
      else group();
    } else if (event.key === 'PageDown' || event.key === 'PageUp') {
      event.preventDefault();
      stepSlide(event.key === 'PageDown' ? 1 : -1);
    } else if (!onCanvas || mod) {
      return;
    } else if (event.key.startsWith('Arrow') && selection.length > 0) {
      event.preventDefault();
      const by = event.shiftKey ? 10 : 1;
      if (event.altKey) reorder(event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : -1);
      else {
        nudge(
          { ArrowLeft: -by, ArrowRight: by }[event.key] ?? 0,
          { ArrowUp: -by, ArrowDown: by }[event.key] ?? 0,
        );
      }
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      removeSelection();
    } else if (event.key === 'Escape') {
      select([]);
    }
  });
  document.addEventListener('copy', (event) => onCopy(event, false));
  document.addEventListener('cut', (event) => onCopy(event, true));
  document.addEventListener('paste', onPaste);

  window.addEventListener('beforeunload', (event) => {
    settle();
    if (specHash(deck) !== originHash && !docHistory.held()) event.preventDefault();
  });

  // Paper gets the audience copy of what is open, never notes or the editor.
  const printed = el('style');
  printed.nonce = NONCE;
  window.addEventListener('beforeprint', () => {
    settle();
    const { parts } = compiler.compile(deck, { allowOverflow: true, parts: true });
    printed.textContent = parts.css;
    document.head.append(printed);
    main.innerHTML = `<h1 class="ak-sr"></h1>${Object.values(parts.sections).join('\n')}${parts.sprite}`;
    main.firstElementChild.textContent = deck.meta.title;
  });
  window.addEventListener('afterprint', () => printed.remove());

  Object.defineProperty(window, 'akDeckEditor', {
    value: Object.freeze({
      spec: () => {
        settle();
        return structuredClone(deck);
      },
      state: () => ({ slideId, selection: [...selection], dirty: specHash(deck) !== originHash }),
      history: () => docHistory.debug(),
      flushDraft: () => {
        settle();
        return docHistory.flush();
      },
    }),
  });

  // What the host asks of an open editor, as a page's editor answers it.
  if (host !== null) {
    Object.defineProperty(window, 'akEditor', {
      value: Object.freeze({
        spec: () => {
          settle();
          return structuredClone(deck);
        },
        // Words neither the file nor a stored draft holds: leaving could lose them.
        unstored: () => {
          settle();
          return specHash(deck) !== originHash && !docHistory.held();
        },
        status: () => {
          settle();
          return { mode: 'edit', dirty: specHash(deck) !== originHash, problems: [] };
        },
        setMode: () => {},
        history: () => docHistory.debug(),
        flushDraft: () => {
          settle();
          return docHistory.flush();
        },
        keepDraft: () => {
          settle();
          return docHistory.keep();
        },
      }),
    });
  }

  root.classList.add('ak-de-on');
  draw();
  await docHistory.start();
  renderStatus();
}

if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', () => void boot());
else void boot();
