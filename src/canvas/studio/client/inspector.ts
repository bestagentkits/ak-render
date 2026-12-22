/** The properties of the selection, and what can be done with several layers. */
import { resolveTokens } from '../../../design/resolve.js';
import type { DesignNode, Paint } from '../../../design/types.js';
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
): HTMLLabelElement {
  const input = h('input', {
    type: 'number',
    step: 'any',
    ...attrs,
    value,
    'data-field': label,
    oninput: typed,
    onchange: (event: Event) => {
      const at = event.target as HTMLInputElement;
      if (at.type === 'number' && !Number.isFinite(at.valueAsNumber)) at.value = value;
      else commit(at.value);
    },
  });
  return h('label', { class: 'field' }, h('span', {}, label), input);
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
        { disabled: locked || (shown.inFlow && (key === 'x' || key === 'y')) || undefined },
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
    // A shape is nothing but its paint; other layers show theirs in Graphics.
    const painted = node.type === 'shape' || node.type === 'path';
    if (
      (painted || this.app.workspace === 'graphics') &&
      node.type !== 'group' &&
      node.type !== 'instance'
    )
      out.push(this.paint(id, node));
    return out;
  }

  /** The first solid fill and stroke. Gradients and further paints are kept as they are. */
  private paint(id: string, node: DesignNode): HTMLElement {
    const shownNode = resolveTokens(this.app.document, node);
    const hex = (paint: Paint | undefined) => {
      const color = paint?.kind === 'solid' ? paint.color : undefined;
      return typeof color === 'string' && /^#[0-9a-f]{6}/iu.test(color)
        ? color.slice(0, 7)
        : undefined;
    };
    const solid = (color: string): Paint => ({ kind: 'solid', color });
    const swatch = (label: MessageKey, value: string | undefined, commit: (v: string) => void) =>
      h(
        'label',
        { class: 'field' },
        h('span', {}, t(label)),
        h('input', {
          type: 'color',
          'data-field': t(label),
          value: value ?? '#000000',
          onchange: (event: Event) => commit((event.target as HTMLInputElement).value),
        }),
      );
    const fills = node.fills ?? [];
    const strokes = node.strokes ?? [];
    const stroke = shownNode.strokes?.[0];
    const radius = shownNode.radius;
    return section(
      t('paint'),
      h(
        'div',
        { class: 'grid' },
        swatch('fill', hex(shownNode.fills?.[0]), (color) =>
          this.set(id, { fills: [solid(color), ...fills.slice(1)] }),
        ),
        button(`${t('fill')}: ${t('none')}`, () => this.set(id, { fills: null })),
        swatch('stroke', hex(stroke?.paint), (color) =>
          this.set(id, {
            strokes: [{ width: 1, ...strokes[0], paint: solid(color) }, ...strokes.slice(1)],
          }),
        ),
        field(
          t('strokeWidth'),
          round(typeof stroke?.width === 'number' ? stroke.width : 0),
          (value) => {
            const width = Math.max(0, Number(value));
            const first = strokes[0] ?? { paint: solid('#000000') };
            const rest = strokes.slice(1);
            const next = width ? [{ ...first, width }, ...rest] : rest;
            this.set(id, { strokes: next.length ? next : null });
          },
          { min: '0' },
        ),
        field(
          t('radius'),
          round(typeof radius === 'number' ? radius : 0),
          (value) => this.set(id, { radius: Math.max(0, Number(value)) || null }),
          { min: '0' },
        ),
      ),
    );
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
