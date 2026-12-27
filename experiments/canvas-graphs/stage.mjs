import { connector, drawing, extent, links } from './drawing.mjs';
import { HEIGHT, WIDTH } from './graph.mjs';

const query = '[data-node-id],[data-edge-id]';
const keyOf = (g) => g.dataset.nodeId ?? g.dataset.edgeId;
const clamp = (value, step) => Math.min(160000, Math.max(0, Math.round(value / step) * step));

export function stage(view, api) {
  let scale = 1,
    svg,
    drag,
    fitted = true;
  let elements = new Map(),
    attached = new Map(),
    wires = [];
  function zoom(next) {
    scale = Math.min(2, Math.max(0.002, next));
    const { width, height } = svg.viewBox.baseVal;
    svg.setAttribute('width', Math.ceil(width * scale));
    svg.setAttribute('height', Math.ceil(height * scale));
    api.zoom(Math.round(scale * 100));
  }
  function fit() {
    const { width, height } = svg.viewBox.baseVal;
    fitted = true;
    zoom(Math.min(view.clientWidth / width, view.clientHeight / height, 1.3));
    view.scrollTo(0, 0);
  }
  function highlight() {
    const old = svg.querySelector('[aria-pressed=true]');
    if (old) {
      old.removeAttribute('aria-pressed');
      old.setAttribute('tabindex', '-1');
    }
    const selected = elements.get(api.selection());
    selected.setAttribute('aria-pressed', 'true');
    selected.setAttribute('tabindex', '0');
  }
  function reveal(focus = false) {
    const selected = elements.get(api.selection());
    if (focus) selected.focus({ preventScroll: true });
    const area = view.getBoundingClientRect(),
      rect = selected.getBoundingClientRect();
    if (rect.left < area.left || rect.right > area.right)
      view.scrollLeft += (rect.left + rect.right - area.left - area.right) / 2;
    if (rect.top < area.top || rect.bottom > area.bottom)
      view.scrollTop += (rect.top + rect.bottom - area.top - area.bottom) / 2;
  }
  function index(doc) {
    attached = new Map(doc.nodes.map((n) => [n.id, []]));
    wires = links(doc);
    for (const wire of wires) {
      attached.get(wire.from.id).push(wire);
      if (wire.from.id !== wire.to.id) attached.get(wire.to.id).push(wire);
    }
  }
  function draw(refit = false) {
    drag = undefined;
    const doc = api.doc();
    view.innerHTML = drawing(doc, true);
    svg = view.firstElementChild;
    elements = new Map();
    for (const g of svg.querySelectorAll(query)) {
      g.setAttribute('tabindex', '-1');
      elements.set(keyOf(g), g);
    }
    index(doc);
    if (refit) fit();
    else zoom(scale);
    highlight();
  }
  function preview(pos) {
    elements.get(pos.id).setAttribute('transform', `translate(${pos.x} ${pos.y})`);
    // Keep unrelated nodes and wires in place during a drag.
    for (const wire of attached.get(pos.id))
      elements.get(wire.id).innerHTML = connector(wire, true, pos);
  }
  // The model validates every move. Only its geometry changes, so keep the
  // SVG root, focus, unrelated elements and inspector options intact.
  function place(id) {
    const doc = api.doc();
    const before = wires;
    index(doc);
    preview(doc.nodes.find((n) => n.id === id));
    // A moved card can also be an obstacle for a non-incident caption.
    // A move preserves declaration order, including parallel connections.
    for (const [i, wire] of wires.entries()) {
      if (wire.from.id !== id && wire.to.id !== id && wire.lane !== before[i].lane)
        elements.get(wire.id).innerHTML = connector(wire, true);
    }
    const { padding, width, height } = extent(doc, wires);
    const bounds = [-padding, -padding, width, height].join(' ');
    if (bounds !== svg.getAttribute('viewBox')) {
      svg.setAttribute('viewBox', bounds);
      zoom(scale);
    }
  }
  function cancel() {
    if (!drag) return;
    const { node, pointer } = drag;
    drag = undefined;
    if (node) preview(node);
    if (view.hasPointerCapture(pointer)) view.releasePointerCapture(pointer);
  }
  view.onpointerdown = (e) => {
    if (e.button !== 0 || drag || !e.isPrimary) return;
    const g = e.target.closest(query);
    if (g) {
      const id = keyOf(g);
      if (!api.pick(id)) return;
      g.focus({ preventScroll: true });
      const node = api.doc().nodes.find((n) => n.id === id);
      if (!node || node.locked) return;
      drag = { node, revision: api.revision(), scale: svg.getScreenCTM().a };
    } else drag = { left: view.scrollLeft, top: view.scrollTop };
    Object.assign(drag, { pointer: e.pointerId, x: e.clientX, y: e.clientY });
    view.setPointerCapture(e.pointerId);
  };
  function move(e) {
    if (!drag || e.pointerId !== drag.pointer) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    const { node } = drag;
    if (!node) {
      view.scrollTo(drag.left - dx, drag.top - dy);
      return;
    }
    if (!drag.pos && Math.hypot(dx, dy) < 3) return;
    const step = api.snap();
    drag.pos = {
      id: node.id,
      x: clamp(node.x + dx / drag.scale, step),
      y: clamp(node.y + dy / drag.scale, step),
    };
    preview(drag.pos);
  }
  view.onpointermove = move;
  view.onpointerup = (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    move(e);
    const { node, pos, revision } = drag;
    drag = undefined;
    if (pos) {
      if (!api.commit({ action: 'move', ...pos }, revision)) preview(node);
      reveal(true);
    }
  };
  view.onpointercancel = cancel;
  view.onlostpointercapture = cancel;
  window.addEventListener('blur', cancel);
  view.onkeydown = (e) => {
    if (e.key === 'Escape') {
      cancel();
      return;
    }
    if (drag || e.altKey || e.ctrlKey || e.metaKey) return;
    const g = e.target.closest(query);
    if (!g) return;
    const id = keyOf(g);
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      api.edit();
      return;
    }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      const keys = Array.from(elements.keys());
      const step = e.key === 'PageUp' ? -1 : 1;
      if (api.pick(keys[(keys.indexOf(id) + step + keys.length) % keys.length])) reveal(true);
      return;
    }
    const delta = new Map([
      ['ArrowUp', [0, -1]],
      ['ArrowDown', [0, 1]],
      ['ArrowLeft', [-1, 0]],
      ['ArrowRight', [1, 0]],
    ]).get(e.key);
    if (!delta || !api.ready()) return;
    const node = api.doc().nodes.find((n) => n.id === id);
    if (!node) return;
    e.preventDefault();
    const step = e.shiftKey ? 32 : api.snap();
    api.commit(
      {
        action: 'move',
        id,
        x: clamp(node.x + step * delta[0], 1),
        y: clamp(node.y + step * delta[1], 1),
      },
      api.revision(),
    );
    reveal(true);
  };
  new ResizeObserver(() => {
    if (svg && fitted && !drag) fit();
  }).observe(view);
  function by(factor) {
    fitted = false;
    zoom(scale * factor);
    reveal();
  }
  return { draw, place, highlight, fit, reveal, cancel, by, isDragging: () => !!drag };
}

// Use a free slot near the selection. Never relocate existing notes to add one.
export function vacancy(nodes, anchor) {
  const free = (x, y) =>
    x >= 0 &&
    y >= 0 &&
    x <= 160000 &&
    y <= 160000 &&
    nodes.every((n) => Math.abs(n.x - x) >= WIDTH + 16 || Math.abs(n.y - y) >= HEIGHT + 16);
  for (const [dx, dy] of [
    [0, 144],
    [304, 0],
    [0, -144],
    [-304, 0],
  ]) {
    const x = anchor.x + dx,
      y = anchor.y + dy;
    if (free(x, y)) return { x, y };
  }
  for (let i = 0; i <= nodes.length * 4; i++) {
    const x = 32 + (i % 8) * 296,
      y = 32 + Math.floor(i / 8) * 160;
    if (free(x, y)) return { x, y };
  }
}
