/**
 * Inspector blocks (KPIs, charts, timelines, media...) in the editor: one
 * atom node per block that carries every prop as `fields`. Its view shows the
 * compiled block while the fields read as saved, and a live summary of the
 * fields once they change (the compiler draws the finished widget on the next
 * compile). Its "Edit" button, a double click or Enter opens the inspector.
 *
 * The view adds listeners only to its own elements, so destroying it (a
 * removed block, a mode switch, undo) leaves nothing behind.
 */

import { mergeAttributes, Node } from '@tiptap/core';
import { humanize } from './manifest.js';
import { previewSource } from './media.js';

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/** Plain text of a prose value (a string or typed spans). */
export function plainText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((span) => span?.text ?? '').join('');
  return '';
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function mediaPreview(type, fields, context) {
  const assets = context.assets();
  const source = previewSource(fields.src, assets);
  const frame = el('figure', 'ak-ed-widget-media');
  if (type === 'image') {
    if (source === '') frame.append(el('p', 'ak-ed-widget-missing', context.strings.missingFile));
    else {
      const image = document.createElement('img');
      image.src = source;
      image.alt = plainText(fields.alt);
      frame.append(image);
    }
  } else if (type === 'video' || type === 'audio') {
    if (source === '') frame.append(el('p', 'ak-ed-widget-missing', context.strings.missingFile));
    else {
      const player = document.createElement(type);
      player.controls = true;
      player.preload = 'metadata';
      player.src = source;
      player.setAttribute('aria-label', plainText(fields.title) || humanize(type));
      frame.append(player);
    }
  } else {
    const id = String(fields.src ?? '').startsWith('asset:')
      ? String(fields.src).slice('asset:'.length)
      : '';
    const entry = assets?.[id];
    const row = el('div', 'ak-ed-widget-file');
    const name = plainText(fields.title) || entry?.name || String(fields.src ?? '');
    const data = String(entry?.data ?? '');
    const size = entry === undefined ? '' : formatBytes(Math.floor((data.length * 3) / 4));
    row.append(
      el(
        'span',
        'ak-ed-widget-file-badge',
        (/\.([a-z0-9]{1,6})$/iu.exec(name)?.[1] ?? 'file').toUpperCase(),
      ),
      el('span', 'ak-ed-widget-file-name', name),
      el('span', 'ak-ed-widget-file-meta', size),
    );
    frame.append(row);
  }
  const caption = plainText(fields.caption);
  if (caption !== '') frame.append(el('figcaption', '', caption));
  return frame;
}

/** First two scalar values of a list item, as "label · value". */
function itemLine(item) {
  if (item === null || typeof item !== 'object') return String(item ?? '');
  const parts = [];
  for (const value of Object.values(item)) {
    const text = typeof value === 'number' ? String(value) : plainText(value);
    if (text !== '') parts.push(text);
    if (parts.length === 2) break;
  }
  return parts.join(' · ');
}

function dataPreview(type, fields, strings) {
  const box = el('div', 'ak-ed-widget-summary');
  const title = plainText(fields.title) || plainText(fields.label);
  if (title !== '') box.append(el('p', 'ak-ed-widget-title', title));
  if (type === 'chart' && Array.isArray(fields.labels) && Array.isArray(fields.series)) {
    const table = el('table', 'ak-ed-widget-table');
    const head = el('tr');
    head.append(
      el('th', '', ''),
      ...fields.labels.slice(0, 8).map((label) => el('th', '', String(label))),
    );
    table.append(head);
    for (const series of fields.series.slice(0, 4)) {
      const row = el('tr');
      row.append(
        el('th', '', plainText(series?.label)),
        ...(series?.values ?? []).slice(0, 8).map((value) => el('td', '', String(value))),
      );
      table.append(row);
    }
    box.append(table);
  } else if (type === 'progress') {
    const bar = el('div', 'ak-ed-widget-bar');
    const fill = el('span');
    const max = typeof fields.max === 'number' && fields.max > 0 ? fields.max : 100;
    const value = typeof fields.value === 'number' ? fields.value : 0;
    fill.style.setProperty('--ak-ed-fill', `${Math.max(0, Math.min(100, (value / max) * 100))}%`);
    bar.append(fill);
    box.append(bar, el('p', 'ak-ed-widget-meta', `${value} / ${max}`));
  } else if (Array.isArray(fields.items)) {
    const list = el('ul', `ak-ed-widget-items ak-ed-widget-items--${type}`);
    for (const item of fields.items.slice(0, 8)) list.append(el('li', '', itemLine(item)));
    box.append(list);
  } else {
    const text = plainText(fields.text);
    if (text !== '') box.append(el('p', 'ak-ed-widget-meta', text));
  }
  box.append(el('p', 'ak-ed-widget-note', strings.previewNote));
  return box;
}

/**
 * The widget node. `context` gives the view what it needs from the editor:
 * `strings`, `label(type)`, `saved(id)` (the block's saved fields as JSON, or
 * undefined for a new block), `snapshot(id)` (a clone of the compiled block),
 * `assets()` (the spec's current assets) and `inspect(id)`.
 */
export function widgetNode(context) {
  return Node.create({
    name: 'widget',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,
    addAttributes: () => ({
      specType: { default: 'block', rendered: false },
      fields: { default: {}, rendered: false },
    }),
    parseHTML: () => [{ tag: 'div.ak-ed-widget' }],
    renderHTML: ({ HTMLAttributes }) => [
      'div',
      mergeAttributes(HTMLAttributes, { class: 'ak-ed-widget' }),
    ],
    addNodeView() {
      return ({ node, editor }) => {
        const dom = el('div', 'ak-ed-widget');
        const head = el('div', 'ak-ed-widget-head');
        const chip = el('p', 'ak-ed-widget-chip');
        const edit = el('button', 'ak-ed-widget-edit', context.strings.inspect);
        edit.type = 'button';
        edit.contentEditable = 'false';
        head.append(chip, edit);
        const body = el('div', 'ak-ed-widget-body');
        dom.append(head, body);
        let current = null;
        const render = (next) => {
          const id = next.attrs.blockId ?? '';
          const type = next.attrs.specType;
          const fieldsJson = JSON.stringify(next.attrs.fields ?? {});
          dom.dataset.blockId = id;
          dom.dataset.type = type;
          chip.textContent = context.label(type);
          edit.setAttribute('aria-label', `${context.strings.inspect}: ${context.label(type)}`);
          if (current !== null && current.id === id && current.fields === fieldsJson) return;
          current = { id, fields: fieldsJson };
          const fields = next.attrs.fields ?? {};
          let preview = null;
          if (context.saved(id) === fieldsJson) preview = context.snapshot(id);
          if (preview === null) {
            preview = ['image', 'video', 'audio', 'attachment'].includes(type)
              ? mediaPreview(type, fields, context)
              : dataPreview(type, fields, context.strings);
          }
          const frame = el('div', 'ak-ed-widget-preview');
          frame.inert = true;
          frame.append(preview);
          body.replaceChildren(frame);
        };
        edit.addEventListener('mousedown', (event) => event.preventDefault());
        edit.addEventListener('click', () => context.inspect(dom.dataset.blockId));
        dom.addEventListener('dblclick', () => {
          if (editor.isEditable) context.inspect(dom.dataset.blockId);
        });
        render(node);
        return {
          dom,
          update(next) {
            if (next.type.name !== 'widget') return false;
            render(next);
            return true;
          },
          stopEvent: (event) => event.target === edit,
          ignoreMutation: () => true,
          destroy() {
            body.replaceChildren();
            context.released?.(dom.dataset.blockId);
          },
        };
      };
    },
  });
}
