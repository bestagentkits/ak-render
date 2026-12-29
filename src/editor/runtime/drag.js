/**
 * Drag to reorder. One handle floats beside the block under the pointer, or
 * beside the named block (keyboard, tap). Dragging it shows where the block
 * would land; dropping moves it among its siblings in one undo step, the same
 * reach as Move up/down. The handle and the drop marks live beside the editor,
 * never in the document, so the saved page is not touched.
 *
 * Pointer events, not HTML drag and drop, so a finger works like a mouse.
 */

import { closeHistory } from '@tiptap/pm/history';
import { namedBlock, selectBlock } from './block-target.js';

const SVG = 'http://www.w3.org/2000/svg';
/** Pointer travel before a press on the handle counts as a drag. */
const SLOP = 5;
/** Distance from an edge of the view at which a drag scrolls the page. */
const EDGE = 72;
/** Room kept above a moved block, and between it and the toolbar. */
const ROOM = 32;
/** How long a pointer may be off the editor, on its way to the handle. */
const LINGER = 300;

function element(className, parent) {
  const made = document.createElement('div');
  made.className = className;
  made.hidden = true;
  parent.append(made);
  return made;
}

/** Six dots, the usual grip. */
function grip() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 12 18');
  svg.setAttribute('aria-hidden', 'true');
  for (const x of [3, 9]) {
    for (const y of [3, 9, 15]) {
      const dot = document.createElementNS(SVG, 'circle');
      dot.setAttribute('cx', String(x));
      dot.setAttribute('cy', String(y));
      dot.setAttribute('r', '1.6');
      svg.append(dot);
    }
  }
  return svg;
}

/**
 * The block `id` among its siblings: `from`, its `index`, the first index a
 * block may take (`first`, past a section's title) and each sibling's position.
 */
function siblingsOf(state, id) {
  const { node, pos } = namedBlock(state, id);
  if (node === undefined) return null;
  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;
  const start = $pos.start();
  const positions = [];
  parent.forEach((_child, offset) => {
    positions.push(start + offset);
  });
  return {
    node,
    from: pos,
    index: $pos.index(),
    first: parent.type.name === 'section' ? 1 : 0,
    positions,
    end: start + parent.content.size,
  };
}

/**
 * `host` holds the editor. `nameOf(node)` is the block's name for people,
 * `bottomInset()` the height the toolbar covers, `onStart` closes what would
 * be in the way of a drag.
 */
export function createDragHandle({ editor, host, strings, nameOf, bottomInset, onStart }) {
  const { view } = editor;
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'ak-ed-drag';
  handle.hidden = true;
  const pill = document.createElement('span');
  pill.className = 'ak-ed-drag-pill';
  pill.append(grip());
  handle.append(pill);
  host.append(handle);
  const source = element('ak-ed-drag-source', host);
  const line = element('ak-ed-drop', host);
  const chip = element('ak-ed-drag-chip', host);
  for (const mark of [source, line, chip]) mark.setAttribute('aria-hidden', 'true');

  let hovered = null;
  /** The block the handle stands beside. */
  let shown = null;
  /** A press on the handle, and the drag it may become. */
  let press = null;
  let frame = 0;
  let scrollFrame = 0;
  let leaving = 0;
  const stay = () => clearTimeout(leaving);

  const domOf = (pos) => {
    const dom = view.nodeDOM(pos);
    return dom instanceof HTMLElement ? dom : null;
  };

  /** Put `target` over a viewport rectangle, in the host's coordinates. */
  function place(target, left, top, width, height) {
    const origin = host.getBoundingClientRect();
    target.style.left = `${left - origin.left}px`;
    target.style.top = `${top - origin.top}px`;
    if (width !== undefined) target.style.width = `${width}px`;
    if (height !== undefined) target.style.height = `${height}px`;
  }

  function position() {
    frame = 0;
    if (press?.dragging) return;
    if (view.isDestroyed || !editor.isEditable) {
      handle.hidden = true;
      return;
    }
    // Nothing moves a press's own handle out from under the pointer.
    const id = press?.id ?? hovered ?? namedBlock(editor.state).id;
    const found = id === null ? null : siblingsOf(editor.state, id);
    const dom = found === null ? null : domOf(found.from);
    // A block with no sibling to swap with has nowhere to go.
    if (dom === null || found.positions.length - found.first < 2) {
      handle.hidden = true;
      return;
    }
    shown = id;
    handle.hidden = false;
    const label = strings.dragHandle(nameOf(found.node));
    if (handle.getAttribute('aria-label') !== label) {
      handle.setAttribute('aria-label', label);
      handle.title = `${label} · Alt+↑↓`;
    }
    const box = dom.getBoundingClientRect();
    const width = handle.offsetWidth;
    const height = handle.offsetHeight;
    // Beside the block's first line where the margin holds it; else a tab on
    // the block's top edge, clear of its text.
    const gutter = box.left - width - 8 >= 2;
    handle.dataset.side = gutter ? 'gutter' : 'edge';
    if (gutter) {
      const style = getComputedStyle(dom);
      const inner = box.top + Number.parseFloat(style.paddingTop);
      place(handle, box.left - width - 8, inner + Math.min(0, (28 - height) / 2));
    } else {
      place(handle, box.right - width, box.top - height / 2 - 4);
    }
  }

  function sync() {
    if (press?.dragging) {
      // The document changed under the drag, or editing paused.
      if (press.doc !== editor.state.doc || !editor.isEditable) cancel();
      return;
    }
    if (frame === 0) frame = requestAnimationFrame(position);
  }

  /** The gap the pointer is over: an index among the siblings. */
  function slotAt(y) {
    const { found } = press;
    let slot = found.first;
    for (let i = found.first; i < found.positions.length; i += 1) {
      const box = domOf(found.positions[i])?.getBoundingClientRect();
      if (box && y > box.top + box.height / 2) slot = i + 1;
    }
    return slot;
  }

  function mark() {
    const { found, x, y } = press;
    const boxes = found.positions.map((pos) => domOf(pos)?.getBoundingClientRect());
    const own = boxes[found.index];
    if (own === undefined) return;
    place(source, own.left - 6, own.top - 6, own.width + 12, own.height + 12);
    const slot = slotAt(y);
    press.slot = slot;
    // Just above or just below itself is where the block already is.
    const stays = slot === found.index || slot === found.index + 1;
    line.hidden = stays;
    if (!stays) {
      const before = slot > found.first ? boxes[slot - 1] : undefined;
      const after = boxes[slot];
      const at =
        before && after
          ? (before.bottom + after.top) / 2
          : after
            ? after.top - 10
            : before.bottom + 10;
      const near = after ?? before;
      place(line, near.left, at, near.width);
    }
    place(chip, Math.min(x + 14, window.innerWidth - chip.offsetWidth - 8), y - 18);
  }

  function autoScroll() {
    scrollFrame = 0;
    if (!press?.dragging) return;
    const low = window.innerHeight - bottomInset() - EDGE;
    const speed = press.y < EDGE ? press.y - EDGE : press.y > low ? press.y - low : 0;
    if (speed !== 0) {
      window.scrollBy({ top: Math.max(-18, Math.min(18, speed / 4)), behavior: 'instant' });
      mark();
    }
    scrollFrame = requestAnimationFrame(autoScroll);
  }

  function start() {
    const found = siblingsOf(editor.state, press.id);
    if (found === null) return end();
    onStart();
    Object.assign(press, { dragging: true, found, doc: editor.state.doc });
    chip.textContent = nameOf(found.node);
    source.hidden = false;
    chip.hidden = false;
    handle.dataset.dragging = 'true';
    document.documentElement.classList.add('ak-ed-dragging');
    mark();
    scrollFrame = requestAnimationFrame(autoScroll);
    // A wheel or trackpad scroll moves the blocks under a still pointer.
    window.addEventListener('scroll', mark, { passive: true });
  }

  function end() {
    press = null;
    cancelAnimationFrame(scrollFrame);
    for (const made of [source, line, chip]) made.hidden = true;
    delete handle.dataset.dragging;
    document.documentElement.classList.remove('ak-ed-dragging');
    window.removeEventListener('keydown', onEscape, true);
    window.removeEventListener('scroll', mark);
  }

  function cancel() {
    end();
    sync();
  }

  function onEscape(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }

  /** Move the dragged block into gap `slot`, as one step of its own in the history. */
  function drop(found, slot, id) {
    const { state } = view;
    const { node, from, index, positions } = found;
    if (slot === index || slot === index + 1) return;
    const to = slot < positions.length ? positions[slot] : found.end;
    const tr = closeHistory(state.tr);
    tr.delete(from, from + node.nodeSize);
    tr.insert(tr.mapping.map(to), node);
    view.dispatch(tr);
    selectBlock(view, id);
    // What is typed next does not join the move.
    view.dispatch(closeHistory(view.state.tr));
  }

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !editor.isEditable || shown === null) return;
    // The caret stays where it is, and a touch opens no keyboard.
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    press = {
      id: shown,
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      pointer: event.pointerType,
      dragging: false,
    };
    window.addEventListener('keydown', onEscape, true);
  });
  // `preventDefault` on pointerdown does not stop the focus moving on a mouse.
  handle.addEventListener('mousedown', (event) => event.preventDefault());
  handle.addEventListener('pointermove', (event) => {
    if (press === null) return;
    press.x = event.clientX;
    press.y = event.clientY;
    if (press.dragging) mark();
    else if (Math.hypot(press.x - press.startX, press.y - press.startY) > SLOP) start();
  });
  handle.addEventListener('pointerup', () => {
    if (press === null) return;
    const { id, dragging, found, slot, pointer } = press;
    end();
    hovered = null;
    if (dragging) drop(found, slot, id);
    else selectBlock(view, id);
    if (pointer !== 'touch') view.focus();
    sync();
  });
  handle.addEventListener('pointercancel', cancel);
  handle.addEventListener('lostpointercapture', () => {
    if (press !== null) cancel();
  });
  // With the handle focused the arrows move its block, and it keeps the focus.
  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (!editor.isEditable || !selectBlock(view, shown)) return;
    hovered = null;
    editor.commands.moveBlock(event.key === 'ArrowUp' ? 'up' : 'down');
  });

  host.addEventListener('pointermove', (event) => {
    // A finger that scrolls hovers nothing; a tap names the block instead.
    if (event.pointerType === 'touch' || press !== null) return;
    const block = event.target.closest?.('[data-block-id]');
    if (!block || !view.dom.contains(block)) return;
    if (block.dataset.blockId === hovered) return;
    // On the way from a child to its handle the pointer crosses the parent's
    // bare padding. The parent is offered from its own content, such as a
    // section's title, or when no child of it has the handle.
    const current = view.dom.querySelector(`[data-block-id="${shown}"]`);
    if (event.target === block && !handle.hidden && block !== current && block.contains(current))
      return;
    hovered = block.dataset.blockId;
    sync();
  });
  // A handle in the margin is outside the editor's box: the pointer leaves it
  // to get there, from any height of a tall block. Coming back, onto the handle
  // included, keeps the block; staying away gives the named block the handle.
  host.addEventListener('pointerenter', stay);
  host.addEventListener('pointerleave', () => {
    stay();
    leaving = setTimeout(() => {
      if (press !== null) return;
      hovered = null;
      sync();
    }, LINGER);
  });
  // Keys go on in the named block, wherever the pointer was left resting.
  view.dom.addEventListener('keydown', () => {
    hovered = null;
    sync();
  });
  // A tap names a block; one left hovered by an earlier mouse would win.
  view.dom.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch') hovered = null;
  });

  const resized = new ResizeObserver(sync);
  resized.observe(host);
  resized.observe(view.dom);

  /**
   * Scroll a block the keys or buttons just moved, and its handle, clear of the
   * toolbar. A block taller than the room keeps its top in view.
   */
  function reveal(id) {
    if (view.isDestroyed) return;
    const found = siblingsOf(editor.state, id);
    const dom = found === null ? null : domOf(found.from);
    if (dom === null) return;
    const box = dom.getBoundingClientRect();
    // A one-line block is shorter than the handle beside it.
    const bottom = Math.max(box.bottom, box.top + handle.offsetHeight);
    const limit = window.innerHeight - bottomInset() - ROOM;
    let by = 0;
    if (bottom > limit) by = Math.max(0, Math.min(bottom - limit, box.top - ROOM));
    else if (box.top < ROOM) by = Math.max(box.top - ROOM, bottom - limit);
    if (by !== 0) window.scrollBy({ top: by, behavior: 'instant' });
  }

  return {
    sync,
    reveal,
    destroy() {
      end();
      stay();
      cancelAnimationFrame(frame);
      resized.disconnect();
    },
  };
}
