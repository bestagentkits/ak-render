/**
 * The block insert menu: opened by typing `/` on an empty line, or by the
 * Insert button. It filters as you type, moves with the arrow keys, inserts
 * with Enter or a click, and closes with Escape.
 */

import { TextSelection } from '@tiptap/pm/state';

function choices(strings) {
  const b = strings.blocks;
  const cell = (text) => ({ type: 'akCell', content: [{ type: 'text', text }] });
  return [
    {
      id: 'paragraph',
      label: b.paragraph,
      keys: 'p text paragraph doan van',
      node: { type: 'paragraph' },
    },
    {
      id: 'heading2',
      label: b.heading2,
      keys: 'h2 heading title tieu de',
      node: { type: 'heading', attrs: { level: 2 } },
    },
    {
      id: 'heading3',
      label: b.heading3,
      keys: 'h3 subheading tieu de phu',
      node: { type: 'heading', attrs: { level: 3 } },
    },
    {
      id: 'list',
      label: b.list,
      keys: 'ul bullet list danh sach',
      node: { type: 'akList', content: [{ type: 'akListItem' }] },
    },
    {
      id: 'checklist',
      label: b.checklist,
      keys: 'todo task check viec',
      node: { type: 'checklist', content: [{ type: 'checkItem' }] },
    },
    { id: 'quote', label: b.quote, keys: 'quote blockquote trich dan', node: { type: 'quote' } },
    {
      id: 'callout',
      label: b.callout,
      keys: 'callout note tip ghi chu luu y',
      node: {
        type: 'callout',
        attrs: { tone: 'info' },
        content: [{ type: 'calloutTitle' }, { type: 'calloutText' }],
      },
    },
    {
      id: 'divider',
      label: b.divider,
      keys: 'hr rule divider duong ke',
      node: { type: 'horizontalRule' },
    },
    { id: 'code', label: b.code, keys: 'code pre snippet ma', node: { type: 'codeBlock' } },
    {
      id: 'table',
      label: b.table,
      keys: 'table grid bang',
      node: {
        type: 'akTable',
        content: [
          { type: 'akRow', content: [cell('A'), cell('B')] },
          { type: 'akRow', content: [{ type: 'akCell' }, { type: 'akCell' }] },
        ],
      },
    },
  ];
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
  constructor(editor, strings) {
    this.editor = editor;
    this.items = choices(strings);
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
    this.element.replaceChildren(
      ...this.visible.map((item, index) => {
        const option = document.createElement('div');
        option.className = 'ak-ed-menu-item';
        option.id = `ak-ed-menu-${item.id}`;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(index === this.active));
        option.textContent = item.label;
        option.addEventListener('click', () => this.pick(index));
        return option;
      }),
    );
    this.element.hidden = false;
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
    this.element.hidden = true;
    this.active = 0;
    this.range = null;
    this.editor.view.dom.removeAttribute('aria-activedescendant');
  }

  move(delta) {
    if (!this.open) return;
    this.active = (this.active + delta + this.visible.length) % this.visible.length;
    for (const [index, option] of [...this.element.children].entries()) {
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
    const { view } = this.editor;
    const { state } = view;
    let tr = state.tr;
    let at;
    if (this.range !== null) {
      // Replace the paragraph that holds the slash text.
      const $from = state.doc.resolve(this.range.from);
      const start = $from.before();
      const end = $from.after();
      tr = tr.replaceWith(start, end, state.schema.nodeFromJSON(item.node));
      at = start;
    } else {
      at = insertionPoint(state);
      tr = tr.insert(at, state.schema.nodeFromJSON(item.node));
    }
    const inserted = tr.doc.nodeAt(at);
    if (inserted?.type.name === 'horizontalRule') {
      const after = at + inserted.nodeSize;
      if (tr.doc.nodeAt(after)?.type.name !== 'paragraph')
        tr = tr.insert(after, state.schema.nodes.paragraph.create());
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(after + 1)));
    } else {
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1)));
    }
    this.hide();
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
