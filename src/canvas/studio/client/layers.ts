/** The layers of the design as an accessible tree, front layer first. */
import { childIds, parentIndex } from '../../../design/tree.js';
import type { DesignNode } from '../../../design/types.js';
import { reparentCommands } from '../model/arrange.js';
import { setHidden, setLocked } from './actions.js';
import type { App } from './app.js';
import { h } from './dom.js';
import { t } from './i18n.js';
import { type IconName, icon } from './icons.js';
import type { Stage } from './stage.js';

/** A shape shows its own kind; everything else shows its type. */
const kindOf = (node: DesignNode): IconName =>
  (node.type === 'shape' ? (node as { shape?: unknown }).shape : node.type) as IconName;

export class Layers {
  readonly element = h('div', {
    class: 'tree',
    role: 'tree',
    'aria-multiselectable': 'true',
    'aria-label': t('layers'),
  });
  private readonly closed = new Set<string>();
  private readonly opened = new Set<string>();
  private rows = new Map<string, HTMLElement>();
  private cursor = '';
  private dragged: string | undefined;
  /** Rows as last built, with everything they show. */
  private built = new Map<string, { shows: string; row: HTMLElement }>();

  constructor(
    private readonly app: App,
    private readonly stage: Stage,
  ) {
    app.on((change) => {
      if (change === 'document' || change === 'ui') this.render();
      else if (change === 'selection') this.mark(true);
    });
    this.element.addEventListener('keydown', (event) => this.key(event));
  }

  /** Top-level layers are open until closed; deeper ones closed until opened. */
  private isOpen(id: string, depth: number): boolean {
    return depth === 0 ? !this.closed.has(id) : this.opened.has(id);
  }

  private setOpen(id: string, open: boolean): void {
    if (open) {
      this.closed.delete(id);
      this.opened.add(id);
    } else {
      this.opened.delete(id);
      this.closed.add(id);
    }
    this.render();
  }

  render(): void {
    const focused = this.element.contains(document.activeElement);
    const doc = this.app.document;
    this.rows = new Map();
    const list: HTMLElement[] = [];
    const built: typeof this.built = new Map();
    const walk = (ids: readonly string[], depth: number) => {
      for (let i = ids.length - 1; i >= 0; i -= 1) {
        const id = ids[i] as string;
        const node = this.app.node(id);
        if (!node) continue;
        const children = node.type === 'instance' ? [] : childIds(node);
        const open = children.length > 0 && this.isOpen(id, depth);
        const expanded = children.length > 0 ? open : undefined;
        const shows = JSON.stringify([
          ...[depth, expanded ?? null, i, ids.length, kindOf(node), node.name ?? ''],
          ...[node.hidden === true, node.locks?.geometry === true, t('hide')],
        ]);
        const was = this.built.get(id);
        const row =
          was?.shows === shows ? was.row : this.row(id, depth, expanded, i + 1, ids.length);
        built.set(id, { shows, row });
        this.rows.set(id, row);
        list.push(row);
        if (open) walk(children, depth + 1);
      }
    };
    walk(doc.children, 0);
    this.built = built;
    // Unchanged rows stay where they are, so the browser does not lay them out again.
    list.forEach((row, at) => {
      const there = this.element.children[at];
      if (there !== row) this.element.insertBefore(row, there ?? null);
    });
    while (this.element.children.length > list.length) this.element.lastElementChild?.remove();
    if (!this.rows.has(this.cursor)) this.cursor = list[0]?.dataset.id ?? '';
    this.mark(false);
    if (focused) this.rows.get(this.cursor)?.focus();
  }

  private row(
    id: string,
    depth: number,
    open: boolean | undefined,
    position: number,
    size: number,
  ): HTMLElement {
    const node = this.app.node(id) as DesignNode;
    const locked = node.locks?.geometry === true;
    const name = node.name || id;
    const toggle = (body: IconName, label: string, on: boolean, act: () => void) =>
      h(
        'button',
        {
          type: 'button',
          class: on ? 'mini on' : 'mini',
          tabindex: '-1',
          title: label,
          'aria-label': `${label}: ${name}`,
          'aria-pressed': String(on),
          onclick: (event: Event) => {
            event.stopPropagation();
            act();
          },
        },
        icon(body),
      );
    const row = h(
      'div',
      {
        role: 'treeitem',
        class: node.hidden ? 'row dim' : 'row',
        'data-id': id,
        tabindex: '-1',
        draggable: 'true',
        'aria-level': depth + 1,
        'aria-posinset': size - position + 1,
        'aria-setsize': size,
        'aria-expanded': open === undefined ? undefined : String(open),
        'aria-label': [name, node.hidden && t('hidden'), locked && t('locked')]
          .filter(Boolean)
          .join(', '),
        onclick: (event: MouseEvent) => this.choose(id, event),
        ondblclick: () => this.stage.fitSelection(),
      },
      h(
        'span',
        {
          class: 'twist',
          'aria-hidden': 'true',
          onclick: (event: Event) => {
            if (open === undefined) return;
            event.stopPropagation();
            this.setOpen(id, !open);
          },
        },
        open === undefined ? '' : open ? '▾' : '▸',
      ),
      h(
        'span',
        { class: 'kind', 'aria-hidden': 'true', 'data-kind': kindOf(node) },
        icon(kindOf(node)),
      ),
      h('span', { class: 'label' }, name),
      toggle(
        node.hidden ? 'eyeOff' : 'eye',
        node.hidden ? t('show') : t('hide'),
        node.hidden === true,
        () => setHidden(this.app, id, node.hidden !== true),
      ),
      toggle(locked ? 'lock' : 'unlock', locked ? t('unlock') : t('lock'), locked, () =>
        setLocked(this.app, id, !locked),
      ),
    );
    row.style.setProperty('--depth', String(depth));
    // An artboard or a frame takes a layer even while it holds none.
    const holds = open !== undefined || node.type === 'artboard' || node.type === 'frame';
    row.addEventListener('dragstart', (event) => {
      this.dragged = id;
      event.dataTransfer?.setData('text/plain', id);
    });
    // Nothing takes an artboard, so a drop of one only reorders.
    const takes = () => holds && this.app.node(this.dragged ?? '')?.type !== 'artboard';
    row.addEventListener('dragover', (event) => {
      if (this.dragged === undefined) return;
      event.preventDefault();
      row.dataset.drop = this.zone(event, row, takes());
    });
    row.addEventListener('dragleave', () => delete row.dataset.drop);
    row.addEventListener('drop', (event) => {
      event.preventDefault();
      const zone = this.zone(event, row, takes());
      delete row.dataset.drop;
      if (this.dragged !== undefined) this.drop(this.dragged, id, zone);
      this.dragged = undefined;
    });
    return row;
  }

  private zone(event: DragEvent, row: HTMLElement, holds: boolean): 'above' | 'into' | 'below' {
    const box = row.getBoundingClientRect();
    const f = (event.clientY - box.top) / box.height;
    if (holds && f > 0.25 && f < 0.75) return 'into';
    return f < 0.5 ? 'above' : 'below';
  }

  /** Reordering leaves a layer as it is; a new parent keeps it where it is shown. */
  private drop(id: string, onto: string, zone: 'above' | 'into' | 'below'): void {
    if (id === onto) return;
    const doc = this.app.document;
    const parents = parentIndex(doc);
    // An artboard stays on the canvas: a drop on a row inside another goes beside that one.
    if (this.app.node(id)?.type === 'artboard')
      for (let up = parents.get(onto); up; up = parents.get(up)) onto = up;
    if (id === onto) return;
    const parent = zone === 'into' ? onto : (parents.get(onto) ?? null);
    const target = parent === null ? undefined : this.app.node(parent);
    const siblings = (target ? childIds(target) : doc.children).filter((key) => key !== id);
    const at = siblings.indexOf(onto);
    // The list shows the front layer first, so "above" is later in drawing order.
    const index = zone === 'into' ? siblings.length : zone === 'above' ? at + 1 : at;
    const { app } = this;
    const moved =
      parent === (parents.get(id) ?? null)
        ? app.run([{ type: 'move', id, parent, index }], { label: 'order' })
        : app.arrange(
            reparentCommands(app.document, app.layout, [id], parent, index, app.measure),
            { label: 'order' },
          );
    if (moved) app.reveal(id);
  }

  private choose(id: string, event: MouseEvent | KeyboardEvent): void {
    this.cursor = id;
    if (event.shiftKey || event.ctrlKey || event.metaKey) this.app.toggle(id);
    else this.app.reveal(id);
  }

  /** Show the selection, opening what holds it. */
  private mark(reveal: boolean): void {
    const selected = new Set(this.app.selection);
    if (reveal && this.app.selection.some((id) => !this.rows.has(id))) {
      const parents = parentIndex(this.app.document);
      for (const id of this.app.selection)
        for (let up = parents.get(id); up; up = parents.get(up)) {
          this.closed.delete(up);
          this.opened.add(up);
        }
      this.render();
      return;
    }
    const first = this.app.selection[0];
    if (reveal && first !== undefined) this.cursor = first;
    for (const [id, row] of this.rows) {
      row.setAttribute('aria-selected', String(selected.has(id)));
      row.tabIndex = id === this.cursor ? 0 : -1;
    }
    if (reveal && first !== undefined) this.rows.get(first)?.scrollIntoView({ block: 'nearest' });
  }

  private focusRow(id: string | undefined): void {
    if (id === undefined) return;
    this.cursor = id;
    for (const [key, row] of this.rows) row.tabIndex = key === id ? 0 : -1;
    this.rows.get(id)?.focus();
  }

  private key(event: KeyboardEvent): void {
    const order = [...this.rows.keys()];
    const at = order.indexOf(this.cursor);
    const row = this.rows.get(this.cursor);
    const open = row?.getAttribute('aria-expanded');
    if (event.key === 'ArrowDown') this.focusRow(order[at + 1]);
    else if (event.key === 'ArrowUp') this.focusRow(order[at - 1]);
    else if (event.key === 'Home') this.focusRow(order[0]);
    else if (event.key === 'End') this.focusRow(order[order.length - 1]);
    else if (event.key === 'ArrowRight' && open === 'false') this.setOpen(this.cursor, true);
    else if (event.key === 'ArrowRight' && open === 'true') this.focusRow(order[at + 1]);
    else if (event.key === 'ArrowLeft' && open === 'true') this.setOpen(this.cursor, false);
    else if (event.key === 'ArrowLeft')
      this.focusRow(parentIndex(this.app.document).get(this.cursor) ?? undefined);
    else if ((event.key === 'Enter' || event.key === ' ') && event.target === row)
      this.choose(this.cursor, event);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
}
