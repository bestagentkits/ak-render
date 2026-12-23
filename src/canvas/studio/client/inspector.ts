/** The properties of the selection, and what can be done with several layers. */

import type { DesignNode } from '../../../design/types.js';
import { resizeCommands } from '../../layout/edit.js';
import { normalizeAngle } from '../model/transform.js';
import {
  align,
  detach,
  distribute,
  duplicate,
  group,
  remove,
  restack,
  toggleHidden,
  toggleLocked,
  ungroup,
} from './actions.js';
import type { App } from './app.js';
import { keyed, tool } from './controls.js';
import { button, h, morph, typed } from './dom.js';
import { flatSides } from './flat-sides.js';
import { type MessageKey, t } from './i18n.js';
import type { IconName } from './icons.js';
import { features } from './registry.js';

const round = (value: number) => String(Math.round(value * 1000) / 1000);

export const section = (title: string, ...children: Array<Node | null>): HTMLElement =>
  h('section', {}, h('h3', {}, title), ...children);

/** A labelled field that commits once, on Enter or on leaving it. */
export function field(
  label: string,
  value: string,
  commit: (value: string) => void,
  attrs: Record<string, string | boolean | undefined> = {},
  /** What is written beside it, when the group around it already says the rest. */
  shown = label,
): HTMLLabelElement {
  const input = h('input', {
    type: 'number',
    step: 'any',
    ...attrs,
    value,
    'data-field': label,
    ...(shown === label ? {} : { 'aria-label': label }),
    oninput: typed,
    onchange: (event: Event) => {
      const at = event.target as HTMLInputElement;
      if (at.type === 'number' && !Number.isFinite(at.valueAsNumber)) at.value = value;
      else commit(at.value);
    },
  });
  return h('label', { class: 'field' }, h('span', {}, shown), input);
}

/** A labelled row of icon buttons, each with its name in a tooltip. */
const row = (
  title: MessageKey,
  items: Array<[IconName & MessageKey, boolean, () => void, shortcut?: string]>,
) =>
  h(
    'div',
    { class: 'icon-row', role: 'group', 'aria-label': t(title) },
    h('span', { class: 'row-name', 'aria-hidden': 'true' }, t(title)),
    ...items.map(([key, on, run, shortcut]) =>
      tool({ action: key, label: t(key), icon: key, shortcut, disabled: !on, run }),
    ),
  );

export class Inspector {
  readonly element = h('div', { class: 'inspector' });

  constructor(private readonly app: App) {
    app.on((change) => {
      if (change !== 'view') this.render();
    });
  }

  render(): void {
    morph(this.element, this.sections());
  }

  private sections(): HTMLElement[] {
    const { selection } = this.app;
    const out: HTMLElement[] = [];
    const single = selection.length === 1 ? (selection[0] as string) : undefined;
    if (selection.length === 0) out.push(h('p', { class: 'empty' }, t('nothingSelected')));
    else if (single === undefined)
      out.push(h('p', { class: 'empty' }, t('manySelected', { n: selection.length })));
    else out.push(...this.layer(single));
    if (selection.length) out.push(this.stateSection(), this.arrangeSection());
    for (const feature of features()) {
      const own = feature.inspector?.(this.app);
      if (own) out.push(own);
    }
    return out;
  }

  private set(id: string, props: Record<string, unknown>): void {
    this.app.run([{ type: 'set', id, props }], { label: 'edit' });
  }

  private layer(id: string): HTMLElement[] {
    const node = this.app.node(id);
    const shown = this.app.layout.nodes.get(id);
    if (!node || !shown) return [];
    const locked = shown.locks.has('geometry');
    const flat = flatSides(node, shown);
    const box = (key: 'x' | 'y' | 'width' | 'height', label: MessageKey) =>
      field(
        t(label),
        round(shown[key]),
        (value) => {
          const result = resizeCommands(
            this.app.document,
            this.app.layout,
            id,
            { [key]: Number(value) },
            this.app.measure,
          );
          if (result.ok) this.app.run(result.commands, { label: 'edit' });
          else this.app.message(result.diagnostics[0]?.message ?? t('refusedLocked'));
        },
        {
          disabled:
            locked ||
            (shown.inFlow && (key === 'x' || key === 'y')) ||
            ((key === 'width' || key === 'height') && flat[key]) ||
            undefined,
        },
      );
    const flip = (key: 'flipX' | 'flipY', label: MessageKey) =>
      button(t(label), () => this.set(id, { [key]: node[key] ? null : true }), {
        'aria-pressed': String(node[key] === true),
        disabled: locked || undefined,
      });
    const out = [
      section(
        t('name'),
        h('input', {
          type: 'text',
          'aria-label': t('name'),
          value: node.name ?? '',
          placeholder: id,
          onchange: (event: Event) =>
            this.set(id, { name: (event.target as HTMLInputElement).value || null }),
        }),
      ),
      section(
        t('position'),
        h(
          'div',
          { class: 'grid' },
          box('x', 'fieldX'),
          box('y', 'fieldY'),
          box('width', 'fieldW'),
          box('height', 'fieldH'),
          field(
            t('rotation'),
            round(node.rotation ?? 0),
            (value) => this.set(id, { rotation: normalizeAngle(Number(value)) || null }),
            { disabled: locked || undefined },
          ),
          field(
            t('opacity'),
            round((node.opacity ?? 1) * 100),
            (value) => {
              const opacity = Math.min(100, Math.max(0, Number(value))) / 100;
              this.set(id, { opacity: opacity === 1 ? null : opacity });
            },
            { min: '0', max: '100' },
          ),
        ),
        h('div', { class: 'buttons' }, flip('flipX', 'flipH'), flip('flipY', 'flipV')),
      ),
    ];
    if (shown.inFlow)
      out.push(
        h(
          'section',
          {},
          h('p', { class: 'note' }, t('flowNote')),
          button(t('detach'), () => detach(this.app)),
        ),
      );
    return out;
  }

  private stateSection(): HTMLElement {
    const app = this.app;
    const all = (test: (node: DesignNode) => boolean) =>
      app.selection.every((id) => {
        const node = app.node(id);
        return node !== undefined && test(node);
      });
    return section(
      t('visibility'),
      h(
        'div',
        { class: 'buttons' },
        button(t('hide'), () => toggleHidden(app), {
          'aria-pressed': String(all((node) => node.hidden === true)),
          title: `${t('hide')} (Ctrl+Shift+H)`,
        }),
        button(t('lock'), () => toggleLocked(app), {
          'aria-pressed': String(all((node) => node.locks?.geometry === true)),
          title: `${t('lock')} (Ctrl+Shift+L)`,
        }),
      ),
    );
  }

  private arrangeSection(): HTMLElement {
    const app = this.app;
    const { selection } = app;
    const first = app.node(selection[0] ?? '');
    // One layer lines up with what holds it, so it needs something that does.
    const lined = selection.length > 1 || app.layout.nodes.get(selection[0] ?? '')?.parent != null;
    const spread = selection.length > 2;
    return section(
      t('arrange'),
      row('rowAlign', [
        ['alignLeft', lined, () => align(app, 'left')],
        ['alignCentre', lined, () => align(app, 'centre')],
        ['alignRight', lined, () => align(app, 'right')],
        ['alignTop', lined, () => align(app, 'top')],
        ['alignMiddle', lined, () => align(app, 'middle')],
        ['alignBottom', lined, () => align(app, 'bottom')],
      ]),
      row('rowDistribute', [
        ['distributeH', spread, () => distribute(app, 'x')],
        ['distributeV', spread, () => distribute(app, 'y')],
      ]),
      row('rowOrder', [
        ['toFront', true, () => restack(app, 'front'), 'Shift+]'],
        ['forward', true, () => restack(app, 'forward'), ']'],
        ['backward', true, () => restack(app, 'backward'), '['],
        ['toBack', true, () => restack(app, 'back'), 'Shift+['],
      ]),
      h(
        'div',
        { class: 'buttons' },
        keyed(
          button(t('group'), () => group(app)),
          'Ctrl+G',
        ),
        keyed(
          button(t('ungroup'), () => ungroup(app), {
            disabled: selection.length !== 1 || first?.type !== 'group',
          }),
          'Ctrl+Shift+G',
        ),
        keyed(
          button(t('duplicate'), () => duplicate(app)),
          'Ctrl+D',
        ),
        button(t('remove'), () => remove(app), { class: 'danger' }),
      ),
    );
  }
}
