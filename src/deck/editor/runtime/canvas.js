/**
 * The canvas: the slide as it will be shown, with one focusable handle over
 * each object to select, move, resize and turn it. Handles sit where the
 * compiler's own geometry puts the objects, and every drag previews the same
 * arithmetic the operation then writes.
 */

import { onStage, resizeFrame, snapAngle, snapMove, snapPoints, unionBox } from '../../freeform.ts';
import { rotatedBounds } from '../../stage.ts';
import { el } from './dom.js';
import { STAGE } from './frames.js';

const percent = (value, of) => `${(value / of) * 100}%`;

/** Resize handles by the side of each axis they pull; `se` comes first. */
const PULLS = {
  se: { x: 1, y: 1 },
  nw: { x: -1, y: -1 },
  n: { x: 0, y: -1 },
  ne: { x: 1, y: -1 },
  e: { x: 1, y: 0 },
  s: { x: 0, y: 1 },
  sw: { x: -1, y: 1 },
  w: { x: -1, y: 0 },
};
/** How far, in screen pixels, a drag snaps to a line. */
const SNAP_PX = 6;
/** How far a press moves before it is a drag. */
const SLOP_PX = 4;

export function createCanvas(app) {
  const t = app.strings;
  const root = el('div', 'ak-de-canvas');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', t.canvas);
  const stage = el('div', 'ak-de-stage');
  const frame = app.frames.frame();
  const layer = el('div', 'ak-de-handles');
  const overlay = el('div', 'ak-de-guides');
  overlay.setAttribute('aria-hidden', 'true');
  stage.append(frame, layer, overlay);
  root.append(stage);
  new ResizeObserver(() => {
    frame.style.transform = `scale(${stage.clientWidth / STAGE.width})`;
    stage.style.setProperty('--ak-de-scale', String(stage.clientWidth / STAGE.width));
    app.canvasResized();
  }).observe(stage);

  /**
   * Hold a badge upright under the box as drawn, or over it at the foot of the
   * slide, clear of the turn knob. Its node turns with the object.
   */
  function hang(badge, frame) {
    const around = rotatedBounds(frame);
    const scale = scaleNow();
    // The distances follow the stage when the window is resized.
    const half = `${around.h / 2}px * var(--ak-de-scale, 1)`;
    const over = (STAGE.height - around.y - around.h) * scale < 30;
    const y = over ? `calc(-100% - ${half} - 34px)` : `calc(${half} + 10px)`;
    const turn = frame.rotation ? `rotate(${-frame.rotation}deg) ` : '';
    badge.style.transform = `${turn}translate(-50%, ${y})`;
  }

  const handles = new Map();
  /** What is on the canvas now, and the slot boxes of its layout. */
  let drawn = [];
  let slots = [];
  const scaleNow = () => stage.clientWidth / STAGE.width;

  function place(node, box) {
    node.style.left = percent(box.x, STAGE.width);
    node.style.top = percent(box.y, STAGE.height);
    node.style.width = percent(box.w, STAGE.width);
    node.style.height = percent(box.h, STAGE.height);
    node.style.rotate = box.rotation ? `${box.rotation}deg` : '';
  }

  /**
   * Follow the pointer, in stage units, until it is released. Escape or a
   * cancelled pointer leaves the deck as it was.
   */
  function drag(event, { move, done, still }) {
    const scale = scaleNow();
    const from = { x: event.clientX, y: event.clientY };
    let moved = false;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const onMove = (next) => {
      const px = next.clientX - from.x;
      const py = next.clientY - from.y;
      if (!moved && Math.abs(px) < SLOP_PX && Math.abs(py) < SLOP_PX) return;
      moved = true;
      move(px / scale, py / scale, next);
    };
    const end = (commit) => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('lostpointercapture', onLost);
      overlay.replaceChildren();
      if (!moved) still?.();
      else done(commit);
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    // A handle that leaves the page mid-drag, as on Delete, hears no release; the
    // browser then reports the lost capture on the document.
    const onLost = (next) => {
      if (next.pointerId === event.pointerId) end(false);
    };
    const onKey = (next) => {
      if (next.key !== 'Escape') return;
      next.preventDefault();
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
      end(false);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('lostpointercapture', onLost);
  }

  function showGuides(guides, note) {
    const lines = guides.map(({ axis, at }) => {
      const line = el('span', `ak-de-guide ak-de-guide-${axis}`);
      line.style[axis === 'x' ? 'left' : 'top'] = percent(
        at,
        axis === 'x' ? STAGE.width : STAGE.height,
      );
      return line;
    });
    if (note !== undefined) lines.push(el('span', 'ak-de-guide-note', note));
    overlay.replaceChildren(...lines);
  }

  /** The boxes a drag of `moving` can line up with. */
  const snapTargets = (moving) => [
    ...slots,
    ...drawn
      .filter((object) => !object.hidden && !moving.includes(object.id))
      .map((object) => rotatedBounds(object.frame)),
  ];

  function moveFrom(event) {
    const chosen = app.selected();
    const moving = drawn.filter((object) => chosen.includes(object.id));
    if (moving.length === 0) return;
    const shown = unionBox(moving.map((object) => rotatedBounds(object.frame)));
    const held = unionBox(moving.flatMap((object) => [object.frame, rotatedBounds(object.frame)]));
    const nodes = moving.map((object) => handles.get(object.id).node);
    const others = snapTargets(chosen);
    let delta = { dx: 0, dy: 0 };
    drag(event, {
      move: (dx, dy, next) => {
        const whole = { dx: Math.round(dx), dy: Math.round(dy) };
        const snapped = next.altKey
          ? { ...whole, guides: [] }
          : snapMove(shown, whole.dx, whole.dy, others, SNAP_PX / scaleNow());
        delta = onStage(held, snapped.dx, snapped.dy);
        const scale = scaleNow();
        for (const node of nodes)
          node.style.translate = `${delta.dx * scale}px ${delta.dy * scale}px`;
        showGuides(snapped.guides);
      },
      done: (commit) => {
        for (const node of nodes) node.style.translate = '';
        if (commit) app.nudge(delta.dx, delta.dy);
      },
    });
  }

  function resizeFrom(event, id, pull) {
    const node = handles.get(id).node;
    const start = handles.get(id).box;
    const others = snapTargets([id]);
    let next = start;
    drag(event, {
      move: (dx, dy, pointer) => {
        const guides = [];
        const by = { x: Math.round(dx), y: Math.round(dy) };
        // Edges of a turned box line up with nothing, so only upright ones snap.
        if (!pointer.altKey && start.rotation === 0) {
          for (const [axis, size] of [
            ['x', 'w'],
            ['y', 'h'],
          ]) {
            if (pull[axis] === 0) continue;
            const edge = start[axis] + (pull[axis] > 0 ? start[size] : 0) + by[axis];
            const found = snapPoints([edge], others, axis, SNAP_PX / scaleNow());
            by[axis] += found.shift;
            if (found.at !== undefined) guides.push({ axis, at: found.at });
          }
        }
        next = resizeFrame(start, pull, by.x, by.y, pointer.shiftKey);
        place(node, next);
        showGuides(guides, `${Math.round(next.w)} × ${Math.round(next.h)}`);
      },
      done: (commit) => {
        place(node, start);
        if (commit) app.reframe(id, next);
      },
    });
  }

  function turnFrom(event, id) {
    const node = handles.get(id).node;
    const start = handles.get(id).box;
    const around = stage.getBoundingClientRect();
    const centre = {
      x: around.left + (start.x + start.w / 2) * scaleNow(),
      y: around.top + (start.y + start.h / 2) * scaleNow(),
    };
    const angle = (at) =>
      (Math.atan2(at.clientY - centre.y, at.clientX - centre.x) * 180) / Math.PI;
    const grabbed = angle(event);
    let next = start.rotation;
    drag(event, {
      move: (_dx, _dy, pointer) => {
        const mode = pointer.shiftKey ? 'steps' : pointer.altKey ? 'free' : 'soft';
        next = snapAngle(start.rotation + angle(pointer) - grabbed, mode);
        place(node, { ...start, rotation: next });
        showGuides([], `${next}°`);
      },
      done: (commit) => {
        place(node, start);
        if (commit && next !== start.rotation) app.rotate([id], next - start.rotation);
      },
    });
  }

  // A drag over empty stage selects what it touches; a tap clears the selection.
  layer.addEventListener('pointerdown', (event) => {
    if (event.target !== layer || event.button !== 0) return;
    const keep = event.shiftKey || event.ctrlKey || event.metaKey ? app.selected() : [];
    // A finger on empty stage scrolls the page; the layer list selects several.
    if (event.pointerType === 'touch') {
      app.select(keep);
      return;
    }
    const around = stage.getBoundingClientRect();
    const at = (x, y) => ({ x: (x - around.left) / scaleNow(), y: (y - around.top) / scaleNow() });
    const from = at(event.clientX, event.clientY);
    let box = null;
    drag(event, {
      move: (dx, dy) => {
        box = {
          x: Math.min(from.x, from.x + dx),
          y: Math.min(from.y, from.y + dy),
          w: Math.abs(dx),
          h: Math.abs(dy),
        };
        const mark = el('span', 'ak-de-marquee');
        place(mark, box);
        overlay.replaceChildren(mark);
      },
      done: (commit) => {
        if (!commit) return;
        const hit = drawn.filter((object) => {
          if (object.hidden) return false;
          const b = rotatedBounds(object.frame);
          return (
            b.x < box.x + box.w && box.x < b.x + b.w && b.y < box.y + box.h && box.y < b.y + b.h
          );
        });
        app.select([...keep, ...hit.map((object) => object.id)]);
      },
      still: () => app.select(keep),
    });
  });

  function handle(id) {
    const node = el('button', 'ak-de-obj');
    node.type = 'button';
    node.dataset.object = id;
    const badge = el('span', 'ak-de-obj-badge');
    node.append(badge);
    const control = (className, begin) => {
      const grip = el('span', className);
      grip.setAttribute('aria-hidden', 'true');
      grip.addEventListener('pointerdown', (event) => {
        event.stopPropagation();
        if (event.button !== 0) return;
        app.select([id]);
        begin(event);
      });
      node.append(grip);
      return grip;
    };
    const controls = Object.entries(PULLS).map(([side, pull]) => {
      const grip = control(side === 'se' ? 'ak-de-grip ak-de-resize' : 'ak-de-resize', (event) =>
        resizeFrom(event, id, pull),
      );
      grip.dataset.side = side;
      return grip;
    });
    const turn = control('ak-de-turn', (event) => turnFrom(event, id));
    controls.push(turn);
    node.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('.ak-de-resize,.ak-de-turn')) return;
      if (event.shiftKey || event.ctrlKey || event.metaKey) app.select([id], 'toggle');
      else if (!app.selected().includes(id)) app.select([id]);
      node.focus();
      if (app.selected().includes(id)) moveFrom(event);
    });
    node.addEventListener('click', (event) => {
      // A keyboard activation has no pointer: it selects, a second one edits.
      if (event.detail !== 0) return;
      if (event.shiftKey) app.select([id], 'toggle');
      else if (app.selected().includes(id)) app.editText(id);
      else app.select([id]);
    });
    node.addEventListener('dblclick', () => app.editText(id));
    return { node, badge, controls };
  }

  function render({ objects, preview, slideId, lang, selection, editing, boxes, conflicts }) {
    drawn = objects;
    slots = boxes;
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
      const covers = conflicts.get(object.id);
      const notes = [
        ...(object.hidden ? [t.hiddenBadge] : []),
        ...(locks.length > 0 ? [`${t.lockedBadge}: ${locks.join(', ')}`] : []),
        ...(covers === undefined ? [] : [covers]),
      ];
      entry.node.setAttribute('aria-label', [app.objectName(object.source), ...notes].join(', '));
      entry.node.setAttribute('aria-pressed', String(selection.includes(object.id)));
      entry.node.dataset.hidden = String(object.hidden);
      entry.node.dataset.type = object.type;
      entry.node.dataset.conflict = String(covers !== undefined);
      entry.badge.textContent = notes.join(' · ');
      entry.badge.hidden = notes.length === 0;
      hang(entry.badge, object.frame);
      const alone = selection.length === 1 && selection[0] === object.id;
      for (const grip of entry.controls) grip.hidden = !alone;
      // No room above an object at the top of the slide: the knob goes inside.
      entry.node.dataset.top = String(rotatedBounds(object.frame).y * scaleNow() < 34);
      // Middle handles would cover a small object that has to stay draggable.
      entry.node.dataset.narrow = String(object.frame.w * scaleNow() < 56);
      entry.node.dataset.short = String(object.frame.h * scaleNow() < 56);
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
    scale: scaleNow,
  };
}
