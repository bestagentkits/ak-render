/**
 * The block insert menu: opened by typing `/` on an empty line, or by the
 * Insert button. It filters as you type, moves with the arrow keys, inserts
 * with Enter or a click, and closes with Escape.
 */

import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { markLanguage } from './host.js';

/** Editor nodes for the direct block types, by spec type. */
function directNodes(strings) {
  const b = strings.blocks;
  const cell = (text) => ({ type: 'akCell', content: [{ type: 'text', text }] });
  return {
    text: [
      { id: 'paragraph', label: b.paragraph, keys: 'p doan van', node: { type: 'paragraph' } },
    ],
    heading: [
      {
        id: 'heading2',
        label: b.heading2,
        keys: 'h2 title tieu de',
        node: { type: 'heading', attrs: { level: 2 } },
      },
      {
        id: 'heading3',
        label: b.heading3,
        keys: 'h3 subheading tieu de phu',
        node: { type: 'heading', attrs: { level: 3 } },
      },
    ],
    list: [
      {
        id: 'list',
        label: b.list,
        keys: 'ul danh sach',
        node: { type: 'akList', content: [{ type: 'akListItem' }] },
      },
    ],
    checklist: [
      {
        id: 'checklist',
        label: b.checklist,
        keys: 'todo task viec',
        node: { type: 'checklist', content: [{ type: 'checkItem' }] },
      },
    ],
    quote: [{ id: 'quote', label: b.quote, keys: 'blockquote trich dan', node: { type: 'quote' } }],
    callout: [
      {
        id: 'callout',
        label: b.callout,
        keys: 'note tip ghi chu luu y',
        node: {
          type: 'callout',
          attrs: { tone: 'info' },
          content: [{ type: 'calloutTitle' }, { type: 'calloutText' }],
        },
      },
    ],
    divider: [
      {
        id: 'divider',
        label: b.divider,
        keys: 'hr rule duong ke',
        node: { type: 'horizontalRule' },
      },
    ],
    code: [{ id: 'code', label: b.code, keys: 'pre snippet ma', node: { type: 'codeBlock' } }],
    table: [
      {
        id: 'table',
        label: b.table,
        keys: 'grid bang',
        node: {
          type: 'akTable',
          content: [
            { type: 'akRow', content: [cell('A'), cell('B')] },
            { type: 'akRow', content: [{ type: 'akCell' }, { type: 'akCell' }] },
          ],
        },
      },
    ],
    section: [
      {
        id: 'section',
        label: b.section,
        keys: 'group phan nhom',
        node: { type: 'section', content: [{ type: 'sectionTitle' }, { type: 'paragraph' }] },
      },
    ],
  };
}

/** Insert-menu groups, in menu order (the manifest's authoring categories). */
const GROUPS = ['text', 'data', 'media', 'structure', 'advanced'];

/**
 * The insert menu's choices, generated from the editor manifest: every
 * insertable type, grouped by its authoring category. Direct types insert an
 * editor node; inspector types insert a widget with the type's defaults;
 * media types ask for a local file first (`media: true`).
 */
function choices(strings, manifest, media) {
  const direct = directNodes(strings);
  const out = [];
  for (const entry of manifest.blocks) {
    if (!entry.insertable) continue;
    const label = strings.types[entry.type] ?? entry.type;
    if (entry.editing === 'direct') {
      for (const choice of direct[entry.type] ?? []) {
        out.push({
          ...choice,
          group: entry.category,
          keys: `${choice.keys} ${entry.type} ${entry.keys}`,
        });
      }
      continue;
    }
    const base = {
      id: entry.type,
      label,
      group: entry.category,
      keys: `${entry.type} ${entry.keys}`,
    };
    if (Object.hasOwn(media, entry.type)) out.push({ ...base, media: true });
    else {
      out.push({
        ...base,
        node: { type: 'widget', attrs: { specType: entry.type, fields: entry.defaults ?? {} } },
      });
    }
  }
  return out.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
}

/** After the block that holds the selection, at the level of the page or its section. */
function insertionPoint(state) {
  const { selection } = state;
  if (selection.node !== undefined) return selection.to;
  const { $from } = selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const container = $from.node(depth - 1).type.name;
    if (container === 'doc' || container === 'section') return $from.after(depth);
  }
  return state.doc.content.size;
}

/** Lowercase without diacritics, so "tieu de" finds "Tiêu đề". */
function fold(text) {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/gu, 'd')
    .replace(/Đ/gu, 'D')
    .toLowerCase();
}

export class InsertMenu {
  /**
   * `onMedia(type, place)` asks for a file for a media type and calls
   * `place(node)` with the widget to insert, or never when it is cancelled.
   * `onToggle(open)` runs whenever the menu opens or closes.
   */
  constructor(editor, strings, { manifest, media, onMedia, onToggle = () => {} }) {
    this.editor = editor;
    this.strings = strings;
    this.onMedia = onMedia;
    this.onToggle = onToggle;
    this.items = choices(strings, manifest, media);
    this.visible = [];
    this.active = 0;
    this.range = null;
    this.element = document.createElement('div');
    this.element.className = 'ak-ed-menu';
    this.element.setAttribute('role', 'listbox');
    this.element.setAttribute('aria-label', strings.menuLabel);
    this.element.id = 'ak-ed-menu';
    this.element.hidden = true;
    this.element.addEventListener('mousedown', (event) => event.preventDefault());
    markLanguage(this.element);
    document.body.append(this.element);
  }

  get open() {
    return !this.element.hidden;
  }

  /**
   * Show the menu at `rect`. `range` is the slash text to replace, or null
   * to insert after the current block.
   */
  show(rect, query, range) {
    this.range = range;
    const needle = fold(query);
    this.visible = this.items.filter(
      (item) => needle === '' || fold(`${item.label} ${item.keys}`).includes(needle),
    );
    if (this.visible.length === 0) {
      this.hide();
      return;
    }
    this.active = Math.min(this.active, this.visible.length - 1);
    const groups = [];
    this.visible.forEach((item, index) => {
      let group = groups.at(-1);
      if (group === undefined || group.name !== item.group) {
        const element = document.createElement('div');
        element.className = 'ak-ed-menu-group';
        element.setAttribute('role', 'group');
        const heading = document.createElement('div');
        heading.className = 'ak-ed-menu-heading';
        heading.id = `ak-ed-menu-group-${item.group}`;
        heading.setAttribute('role', 'presentation');
        heading.textContent = this.strings.groups[item.group] ?? item.group;
        element.setAttribute('aria-labelledby', heading.id);
        element.append(heading);
        group = { name: item.group, element };
        groups.push(group);
      }
      const option = document.createElement('div');
      option.className = 'ak-ed-menu-item';
      option.id = `ak-ed-menu-${item.id}`;
      option.dataset.type = item.id;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === this.active));
      const glyph = document.createElement('span');
      glyph.className = 'ak-ed-menu-glyph';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.textContent = (this.strings.glyphs[item.id] ?? item.label.charAt(0)).toString();
      const text = document.createElement('span');
      text.className = 'ak-ed-menu-label';
      text.textContent = item.label;
      option.append(glyph, text);
      if (item.media) {
        const hint = document.createElement('span');
        hint.className = 'ak-ed-menu-hint';
        hint.textContent = this.strings.fromFile;
        option.append(hint);
      }
      // A click handler on the option itself: options are rebuilt on each show.
      option.addEventListener('click', () => this.pick(index));
      group.element.append(option);
    });
    this.element.replaceChildren(...groups.map((group) => group.element));
    this.element.hidden = false;
    this.onToggle(true);
    const width = this.element.offsetWidth;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const below = rect.bottom + 6;
    const height = this.element.offsetHeight;
    const top =
      below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;
    this.element.style.setProperty('--ak-ed-x', `${Math.round(left)}px`);
    this.element.style.setProperty('--ak-ed-y', `${Math.round(top)}px`);
    this.editor.view.dom.setAttribute(
      'aria-activedescendant',
      `ak-ed-menu-${this.visible[this.active].id}`,
    );
  }

  hide() {
    const wasOpen = this.open;
    this.element.hidden = true;
    if (wasOpen) this.onToggle(false);
    this.active = 0;
    this.range = null;
    this.editor.view.dom.removeAttribute('aria-activedescendant');
  }

  move(delta) {
    if (!this.open) return;
    this.active = (this.active + delta + this.visible.length) % this.visible.length;
    for (const [index, option] of [...this.element.querySelectorAll('[role="option"]')].entries()) {
      option.setAttribute('aria-selected', String(index === this.active));
      if (index === this.active) option.scrollIntoView({ block: 'nearest' });
    }
    this.editor.view.dom.setAttribute(
      'aria-activedescendant',
      `ak-ed-menu-${this.visible[this.active].id}`,
    );
  }

  pick(index = this.active) {
    const item = this.visible[index];
    if (item === undefined) return;
    const range = this.range;
    this.hide();
    if (range !== null) {
      // Clear the slash text first; for a file, the picker opens before any
      // insert.
      const { state } = this.editor.view;
      this.editor.view.dispatch(state.tr.delete(range.from, range.to));
    }
    if (item.media) {
      this.onMedia(item.id, (node) => this.place(node, range !== null));
      return;
    }
    this.place(item.node, range !== null);
  }

  /**
   * Insert `node` (editor JSON): in place of the empty paragraph that holds
   * the caret when `replace` is set, else after the block that holds it.
   */
  place(json, replace) {
    const { view } = this.editor;
    const { state } = view;
    const node = state.schema.nodeFromJSON(json);
    const { $from } = state.selection;
    let tr = state.tr;
    let at;
    if (replace && $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0) {
      const start = $from.before();
      tr = tr.replaceWith(start, $from.after(), node);
      at = start;
    } else {
      at = insertionPoint(state);
      tr = tr.insert(at, node);
    }
    const inserted = tr.doc.nodeAt(at);
    if (inserted?.type.name === 'horizontalRule') {
      const after = at + inserted.nodeSize;
      if (tr.doc.nodeAt(after)?.type.name !== 'paragraph')
        tr = tr.insert(after, state.schema.nodes.paragraph.create());
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(after + 1)));
    } else if (inserted?.isAtom) {
      tr = tr.setSelection(NodeSelection.create(tr.doc, at));
    } else {
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1)));
    }
    view.dispatch(tr.scrollIntoView());
    view.focus();
  }

  /** Open, filter or close the menu for the line that holds the caret. */
  sync() {
    const { state } = this.editor.view;
    const { $from, empty } = state.selection;
    const parent = $from.parent;
    const line = parent.textContent;
    const slash =
      this.editor.isEditable &&
      empty &&
      parent.type.name === 'paragraph' &&
      line.startsWith('/') &&
      line.length <= 24 &&
      $from.parentOffset === line.length;
    if (!slash) {
      if (this.open && this.range !== null) this.hide();
      return;
    }
    const rect = this.editor.view.coordsAtPos($from.pos);
    this.show(rect, line.slice(1), { from: $from.start(), to: $from.end() });
  }

  /** Arrow keys, Enter and Escape while the menu is open. */
  handleKey(event) {
    if (!this.open) return false;
    if (event.key === 'ArrowDown') this.move(1);
    else if (event.key === 'ArrowUp') this.move(-1);
    else if (event.key === 'Enter') this.pick();
    else if (event.key === 'Escape') this.hide();
    else return false;
    event.preventDefault();
    return true;
  }
}
