/**
 * The canvas: the slide as it will be shown, with one focusable handle over
 * each object to select, move and resize it. Handles sit where the compiler's
 * own geometry puts the objects.
 */

import { el } from './dom.js';
import { STAGE } from './frames.js';

const percent = (value, of) => `${(value / of) * 100}%`;

export function createCanvas(app) {
  const t = app.strings;
  const root = el('div', 'ak-de-canvas');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', t.canvas);
  const stage = el('div', 'ak-de-stage');
  const frame = app.frames.frame();
  const layer = el('div', 'ak-de-handles');
  stage.append(frame, layer);
  root.append(stage);
  new ResizeObserver(() => {
    frame.style.transform = `scale(${stage.clientWidth / STAGE.width})`;
    app.canvasResized();
  }).observe(stage);
  layer.addEventListener('pointerdown', (event) => {
    if (event.target === layer) app.select([]);
  });

  const handles = new Map();

  function place(node, box) {
    node.style.left = percent(box.x, STAGE.width);
    node.style.top = percent(box.y, STAGE.height);
    node.style.width = percent(box.w, STAGE.width);
    node.style.height = percent(box.h, STAGE.height);
    node.style.rotate = box.rotation ? `${box.rotation}deg` : '';
  }

  /** Follow the pointer in stage units; `done` gets the whole distance once. */
  function drag(event, preview, done) {
    const scale = stage.clientWidth / STAGE.width;
    const from = { x: event.clientX, y: event.clientY };
    let delta = null;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (next) => {
      const dx = Math.round((next.clientX - from.x) / scale);
      const dy = Math.round((next.clientY - from.y) / scale);
      if (delta === null && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      delta = { dx, dy };
      preview(dx, dy);
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      if (delta !== null) done(delta.dx, delta.dy);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }

  function handle(id) {
    const node = el('button', 'ak-de-obj');
    node.type = 'button';
    node.dataset.object = id;
    const badge = el('span', 'ak-de-obj-badge');
    const grip = el('span', 'ak-de-grip');
    grip.setAttribute('aria-hidden', 'true');
    node.append(badge, grip);
    node.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target === grip) return;
      if (event.shiftKey || event.ctrlKey || event.metaKey) app.select([id], 'toggle');
      else if (!app.selected().includes(id)) app.select([id]);
      node.focus();
      const chosen = app.selected();
      const nodes = chosen.map((other) => handles.get(other)?.node).filter(Boolean);
      drag(
        event,
        (dx, dy) => {
          const scale = stage.clientWidth / STAGE.width;
          for (const other of nodes) other.style.translate = `${dx * scale}px ${dy * scale}px`;
        },
        (dx, dy) => {
          for (const other of nodes) other.style.translate = '';
          app.nudge(dx, dy);
        },
      );
    });
    node.addEventListener('click', (event) => {
      // A keyboard activation has no pointer: it selects, a second one edits.
      if (event.detail !== 0) return;
      if (event.shiftKey) app.select([id], 'toggle');
      else if (app.selected().includes(id)) app.editText(id);
      else app.select([id]);
    });
    node.addEventListener('dblclick', () => app.editText(id));
    grip.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      if (event.button !== 0) return;
      app.select([id]);
      const box = handles.get(id).box;
      drag(
        event,
        (dx, dy) =>
          place(node, { ...box, w: Math.max(16, box.w + dx), h: Math.max(16, box.h + dy) }),
        (dx, dy) => app.resize(id, Math.max(16, box.w + dx), Math.max(16, box.h + dy)),
      );
    });
    return { node, badge, grip };
  }

  function render({ objects, preview, slideId, lang, selection, editing }) {
    app.frames.show(
      frame,
      app.frames.slideDocument(preview, slideId, lang, editing === null ? [] : [editing]),
    );
    const seen = new Set();
    const nodes = objects.map((object) => {
      let entry = handles.get(object.id);
      if (entry === undefined) {
        entry = handle(object.id);
        handles.set(object.id, entry);
      }
      seen.add(object.id);
      entry.box = object.frame;
      place(entry.node, object.frame);
      const locks = object.locks.map((lock) => t.lockName[lock]);
      const notes = [
        ...(object.hidden ? [t.hiddenBadge] : []),
        ...(locks.length > 0 ? [`${t.lockedBadge}: ${locks.join(', ')}`] : []),
      ];
      entry.node.setAttribute('aria-label', [app.objectName(object.source), ...notes].join(', '));
      entry.node.setAttribute('aria-pressed', String(selection.includes(object.id)));
      entry.node.dataset.hidden = String(object.hidden);
      entry.node.dataset.type = object.type;
      entry.badge.textContent = notes.join(' · ');
      entry.badge.hidden = notes.length === 0;
      entry.grip.hidden = !(selection.length === 1 && selection[0] === object.id);
      entry.node.hidden = object.id === editing;
      return entry.node;
    });
    nodes.forEach((node, i) => {
      if (layer.children[i] !== node) layer.insertBefore(node, layer.children[i] ?? null);
    });
    while (layer.children.length > nodes.length) layer.lastElementChild.remove();
    for (const id of handles.keys()) if (!seen.has(id)) handles.delete(id);
  }

  return {
    root,
    stage,
    frame,
    render,
    focus: (id) => handles.get(id)?.node.focus({ preventScroll: true }),
    scale: () => stage.clientWidth / STAGE.width,
  };
}
