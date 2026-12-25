/**
 * The slide list: thumbnails, choosing and reordering slides by pointer or
 * keyboard, hiding, duplicating, adding and deleting.
 */

import { button } from '../../../editor/runtime/button.js';
import { el } from './dom.js';

export function createRail(app) {
  const t = app.strings;
  const root = el('nav', 'ak-de-rail');
  root.setAttribute('aria-label', t.slides);
  const list = el('ol', 'ak-de-slides');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t.slides);
  list.setAttribute('aria-orientation', 'vertical');
  const actions = el('div', 'ak-de-rail-actions');
  const act = (name, iconName, label, onClick, shortcut) => {
    const made = button({ name: iconName, label, shortcut, onClick });
    made.control.dataset.action = name;
    actions.append(made.wrap);
    return made.control;
  };
  act('slide-add', 'insert', t.addSlide, () => app.addSlide());
  act('slide-duplicate', 'duplicate', t.duplicateSlide, () => app.duplicateSlide(), 'Ctrl+D');
  const hide = act('slide-hide', 'read', t.hide, () => app.toggleSlideHidden(), 'H');
  act('slide-up', 'up', t.moveUp, () => app.moveSlide(-1), 'Alt+↑');
  act('slide-down', 'down', t.moveDown, () => app.moveSlide(1), 'Alt+↓');
  act('slide-remove', 'remove', t.removeSlide, () => app.removeSlide(), 'Delete');
  root.append(list, actions);

  const items = new Map();
  let dragged = null;
  /** The current slide and its place when the list last scrolled to it. */
  let shown = '';

  function item(id) {
    const node = el('li', 'ak-de-slide');
    node.setAttribute('role', 'option');
    node.dataset.slide = id;
    node.draggable = true;
    const number = el('span', 'ak-de-slide-number');
    number.setAttribute('aria-hidden', 'true');
    const thumb = el('span', 'ak-de-thumb');
    const frame = app.frames.frame();
    thumb.append(frame);
    const badge = el('span', 'ak-de-badge');
    node.append(number, thumb, badge);
    node.addEventListener('click', () => app.showSlide(id));
    node.addEventListener('dragstart', (event) => {
      dragged = id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-ak-slide', id);
    });
    node.addEventListener('dragover', (event) => {
      if (dragged !== null) event.preventDefault();
    });
    node.addEventListener('drop', (event) => {
      event.preventDefault();
      if (dragged !== null && dragged !== id) app.moveSlideTo(dragged, id);
      dragged = null;
    });
    node.addEventListener('dragend', () => {
      dragged = null;
    });
    new ResizeObserver(() => {
      frame.style.transform = `scale(${thumb.clientWidth / 1280})`;
    }).observe(thumb);
    return { node, number, frame, badge };
  }

  list.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() === 'd') {
        event.preventDefault();
        app.duplicateSlide();
      }
      return;
    }
    const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      if (event.altKey) app.moveSlide(step);
      else app.stepSlide(step);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      app.stepSlide(event.key === 'Home' ? -Infinity : Infinity);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      app.removeSlide();
    } else if (event.key.toLowerCase() === 'h') {
      app.toggleSlideHidden();
    }
  });

  /** Scroll the list, and nothing around it, until `node` is within it. */
  function reveal(node) {
    const box = list.getBoundingClientRect();
    const at = node.getBoundingClientRect();
    list.scrollBy(
      Math.min(0, at.left - box.left) + Math.max(0, at.right - box.right),
      Math.min(0, at.top - box.top) + Math.max(0, at.bottom - box.bottom),
    );
  }

  function render({ deck, preview, slideId, lang }) {
    const focused = list.contains(document.activeElement);
    const nodes = deck.slides.map((slide, i) => {
      let entry = items.get(slide.id);
      if (entry === undefined) {
        entry = item(slide.id);
        items.set(slide.id, entry);
      }
      const current = slide.id === slideId;
      entry.node.setAttribute('aria-selected', String(current));
      entry.node.tabIndex = current ? 0 : -1;
      entry.node.dataset.hidden = String(slide.hidden === true);
      const name = app.slideName(slide);
      entry.node.setAttribute(
        'aria-label',
        `${t.slideN(i + 1, deck.slides.length)}: ${name}${slide.hidden ? `, ${t.hiddenBadge}` : ''}`,
      );
      entry.node.title = name;
      entry.number.textContent = String(i + 1);
      entry.badge.textContent = slide.hidden ? t.hiddenBadge : '';
      entry.badge.hidden = slide.hidden !== true;
      app.frames.show(entry.frame, app.frames.slideDocument(preview, slide.id, lang));
      return entry.node;
    });
    // Moving a node drops its focus and reloads its frame, so keep what is in place.
    nodes.forEach((node, i) => {
      if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null);
    });
    while (list.children.length > nodes.length) list.lastElementChild.remove();
    for (const [id, entry] of items) if (!entry.node.isConnected) items.delete(id);
    const current = items.get(slideId)?.node;
    if (focused) current?.focus({ preventScroll: true });
    const place = `${deck.slides.findIndex((slide) => slide.id === slideId)} ${slideId}`;
    if (current !== undefined && place !== shown) reveal(current);
    shown = place;
    const hidden = deck.slides.find((slide) => slide.id === slideId)?.hidden === true;
    hide.parentElement.querySelector('[role="tooltip"]').textContent =
      `${hidden ? t.show : t.hide} · H`;
    hide.querySelector('.ak-sr').textContent = hidden ? t.show : t.hide;
    hide.setAttribute('aria-pressed', String(hidden));
  }

  return { root, render };
}
