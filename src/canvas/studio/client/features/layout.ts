/**
 * Auto layout and constraints: the controls in the properties panel and the
 * gap and padding handles on the canvas. The layout engine decides where
 * layers go; these only set what it reads.
 */

import type { Command } from '../../../../design/commands/types.js';
import type {
  Constraints,
  DesignNode,
  LayoutContainer,
  LayoutItem,
} from '../../../../design/types.js';
import { attachCommands, resetLayoutCommands, toLocalPoint } from '../../../layout/edit.js';
import type { ResolvedNode } from '../../../layout/types.js';
import { type Point, toScreen } from '../../model/view.js';
import type { App } from '../app.js';
import { button, h, s } from '../dom.js';
import { previewSet, rootOf } from '../gestures.js';
import { type MessageKey, t } from '../i18n.js';
import { field, section } from '../inspector.js';
import type { Feature, Gesture } from '../registry.js';
import type { Stage } from '../stage.js';

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const SIDE_LABELS = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const;
type Side = (typeof SIDES)[number];
type Handle = 'gap' | Side;

const HOLDS_LAYOUT = new Set(['artboard', 'frame', 'component']);
let canvas: Stage | undefined;

/** The one selected layer the panel speaks about, in the design workspace. */
function subject(app: App): { id: string; node: DesignNode; shown: ResolvedNode } | undefined {
  if (app.workspace === 'graphics' || app.selection.length !== 1) return undefined;
  const id = app.selection[0] as string;
  const node = app.node(id);
  const shown = app.layout.nodes.get(id);
  return node && shown ? { id, node, shown } : undefined;
}

const layoutOf = (node: DesignNode): LayoutContainer | undefined =>
  (node as { layout?: LayoutContainer }).layout;

const set = (app: App, id: string, props: Record<string, unknown>): void => {
  app.run([{ type: 'set', id, props }], { label: 'layout' });
};

/** Padding as one number when the four sides agree. */
const compact = (sides: number[]): number | number[] =>
  sides.every((side) => side === sides[0]) ? (sides[0] ?? 0) : sides;

/** Auto layout off keeps every layer where it is shown. */
function turnOff(app: App, id: string, shown: ResolvedNode): void {
  const commands: Command[] = [{ type: 'set', id, props: { layout: null } }];
  for (const key of shown.children) {
    const child = app.layout.nodes.get(key);
    if (!child?.inFlow || !app.node(key)) continue;
    const { x, y, width, height } = child;
    commands.push({ type: 'set', id: key, props: { x, y, width, height } });
  }
  app.run(commands, { label: 'layout' });
}

function choose(
  label: MessageKey,
  value: string,
  options: Array<[string, MessageKey]>,
  commit: (value: string) => void,
  disabled = false,
): HTMLElement {
  const select = h(
    'select',
    {
      'data-field': t(label),
      disabled: disabled || undefined,
      onchange: (event: Event) => commit((event.target as HTMLSelectElement).value),
    },
    ...options.map(([key, text]) => h('option', { value: key }, t(text))),
  );
  select.value = value;
  return h('label', { class: 'field' }, h('span', {}, t(label)), select);
}

function containerSection(
  app: App,
  id: string,
  node: DesignNode,
  shown: ResolvedNode,
): HTMLElement {
  const layout = layoutOf(node);
  const resolved = shown.layout;
  const disabled = shown.locks.has('geometry');
  const change = (patch: Partial<Record<keyof LayoutContainer, unknown>>) => {
    const next: Record<string, unknown> = { ...layout, ...patch };
    for (const [key, value] of Object.entries(next)) if (value === null) delete next[key];
    set(app, id, { layout: next });
  };
  const mode = choose(
    'layoutMode',
    layout?.mode ?? '',
    [
      ['', 'layoutOff'],
      ['row', 'layoutRow'],
      ['column', 'layoutColumn'],
    ],
    (value) => (value === '' ? turnOff(app, id, shown) : change({ mode: value })),
    disabled,
  );
  if (!layout || !resolved) return section(t('autoLayout'), mode);
  const sides = SIDES.map((side) => resolved.padding[side]);
  const count = (value: string) => Math.max(0, Math.min(10_000, Number(value)));
  const attrs = { min: '0', disabled: disabled || undefined };
  return section(
    t('autoLayout'),
    mode,
    h(
      'div',
      { class: 'grid' },
      field(t('gap'), String(resolved.gap), (v) => change({ gap: count(v) }), attrs),
      field(
        t('padding'),
        sides.every((side) => side === sides[0]) ? String(sides[0]) : '',
        (v) => change({ padding: count(v) }),
        attrs,
      ),
      ...SIDE_LABELS.map((label, index) =>
        field(
          t(label),
          String(sides[index]),
          (v) =>
            change({
              padding: compact(sides.map((side, i) => (i === index ? count(v) : side))),
            }),
          attrs,
        ),
      ),
      choose(
        'alignItems',
        resolved.align,
        [
          ['start', 'start'],
          ['center', 'centre'],
          ['end', 'end'],
          ['stretch', 'stretch'],
        ],
        (value) => change({ align: value }),
        disabled,
      ),
      choose(
        'justifyItems',
        resolved.justify,
        [
          ['start', 'start'],
          ['center', 'centre'],
          ['end', 'end'],
          ['space-between', 'between'],
        ],
        (value) => change({ justify: value }),
        disabled,
      ),
    ),
    h(
      'div',
      { class: 'buttons' },
      button(t('wrap'), () => change({ wrap: resolved.wrap ? null : true }), {
        'aria-pressed': String(resolved.wrap),
        disabled: disabled || undefined,
      }),
    ),
  );
}

/** Sizing inside an auto layout, or constraints inside a free container. */
function childSection(
  app: App,
  id: string,
  node: DesignNode,
  shown: ResolvedNode,
): HTMLElement | null {
  const parent = shown.parent === null ? undefined : app.layout.nodes.get(shown.parent);
  if (!parent) return null;
  const disabled = shown.locks.has('geometry');
  const run = (commands: Command[]) => app.run(commands, { label: 'layout' });
  const reset = button(
    t('resetLayout'),
    () => {
      const result = resetLayoutCommands(app.document, id, app.measure);
      if (result.ok) run(result.commands);
      else app.message(t('refusedLocked'));
    },
    { disabled: disabled || undefined },
  );
  if (parent.layout) {
    const item: LayoutItem = node.layoutItem ?? {};
    const size = (label: MessageKey, axis: 'width' | 'height') =>
      choose(
        label,
        shown.sizing[axis],
        [
          ['fixed', 'fixed'],
          ['fill', 'fillSize'],
          ['hug', 'hug'],
        ],
        (value) => set(app, id, { layoutItem: { ...item, [axis]: value } }),
        disabled,
      );
    const absolute = item.absolute === true;
    return section(
      t('sizing'),
      h('div', { class: 'grid' }, size('widthMode', 'width'), size('heightMode', 'height')),
      h(
        'div',
        { class: 'buttons' },
        absolute
          ? button(
              t('attach'),
              () => {
                const result = attachCommands(app.document, id, app.measure);
                if (result.ok) run(result.commands);
                else app.message(t('refusedLocked'));
              },
              { disabled: disabled || undefined },
            )
          : null,
        node.layoutItem || node.constraints ? reset : null,
      ),
    );
  }
  if (!HOLDS_LAYOUT.has(parent.node.type)) return null;
  const pin = (axis: keyof Constraints, value: string) => {
    const next: Record<string, unknown> = { ...node.constraints, [axis]: value };
    set(app, id, { constraints: next });
  };
  return section(
    t('constraints'),
    h(
      'div',
      { class: 'grid' },
      choose(
        'horizontal',
        node.constraints?.horizontal ?? 'left',
        [
          ['left', 'left'],
          ['right', 'right'],
          ['left-right', 'both'],
          ['center', 'centre'],
          ['scale', 'scale'],
        ],
        (value) => pin('horizontal', value),
        disabled,
      ),
      choose(
        'vertical',
        node.constraints?.vertical ?? 'top',
        [
          ['top', 'top'],
          ['bottom', 'bottom'],
          ['top-bottom', 'both'],
          ['center', 'centre'],
          ['scale', 'scale'],
        ],
        (value) => pin('vertical', value),
        disabled,
      ),
    ),
  );
}

function inspector(app: App): HTMLElement | null {
  const found = subject(app);
  if (!found) return null;
  const { id, node, shown } = found;
  const parts = [
    HOLDS_LAYOUT.has(node.type) ? containerSection(app, id, node, shown) : null,
    childSection(app, id, node, shown),
  ].filter((part): part is HTMLElement => part !== null);
  return parts.length ? h('div', {}, ...parts) : null;
}

/** Where the handles sit, in the container's own coordinates. */
function handles(app: App, shown: ResolvedNode): Array<{ handle: Handle; at: Point }> {
  const flex = shown.layout;
  if (!flex) return [];
  const { padding } = flex;
  const out: Array<{ handle: Handle; at: Point }> = [
    { handle: 'top', at: { x: shown.width / 2, y: padding.top / 2 } },
    { handle: 'right', at: { x: shown.width - padding.right / 2, y: shown.height / 2 } },
    { handle: 'bottom', at: { x: shown.width / 2, y: shown.height - padding.bottom / 2 } },
    { handle: 'left', at: { x: padding.left / 2, y: shown.height / 2 } },
  ];
  const flow = shown.children
    .map((key) => app.layout.nodes.get(key))
    .filter((child): child is ResolvedNode => child?.inFlow === true && !child.hidden);
  const [first, second] = flow;
  if (first && second && first.line === second.line)
    out.push({
      handle: 'gap',
      at:
        flex.mode === 'row'
          ? { x: (first.x + first.width + second.x) / 2, y: first.y + first.height / 2 }
          : { x: first.x + first.width / 2, y: (first.y + first.height + second.y) / 2 },
    });
  return out;
}

function overlay(app: App, layer: SVGGElement): void {
  const found = subject(app);
  if (!found?.shown.layout || found.shown.locks.has('geometry') || app.editing !== undefined)
    return;
  const [a, b, c, d, e, f] = found.shown.matrix;
  for (const { handle, at } of handles(app, found.shown)) {
    const p = toScreen(app.view, { x: a * at.x + c * at.y + e, y: b * at.x + d * at.y + f });
    const axis =
      handle === 'gap'
        ? found.shown.layout.mode === 'row'
          ? 'x'
          : 'y'
        : handle === 'left' || handle === 'right'
          ? 'x'
          : 'y';
    layer.append(
      s('rect', {
        class: `${handle === 'gap' ? 'gap-handle' : 'pad-handle'} ${axis}`,
        'data-layout': handle,
        x: p.x - (axis === 'x' ? 3 : 9),
        y: p.y - (axis === 'x' ? 9 : 3),
        width: axis === 'x' ? 6 : 18,
        height: axis === 'x' ? 18 : 6,
        rx: 3,
      }),
    );
  }
}

/** Drag a gap or padding handle: preview while dragging, one change on release. */
function press(app: App, event: PointerEvent, start: Point): Gesture | undefined {
  const handle = (event.target as Element).getAttribute('data-layout') as Handle | null;
  const found = handle ? subject(app) : undefined;
  const flex = found?.shown.layout;
  const layout = found && layoutOf(found.node);
  if (!handle || !found || !flex || !layout || !canvas) return undefined;
  const stage = canvas;
  const { id } = found;
  const from = toLocalPoint(app.layout, id, start) as Point;
  const root = rootOf(app, id);
  let commands: Command[] = [];
  return {
    move(world) {
      const to = toLocalPoint(app.layout, id, world) as Point;
      const delta = { x: to.x - from.x, y: to.y - from.y };
      let next: LayoutContainer;
      if (handle === 'gap') {
        const gap = flex.gap + (flex.mode === 'row' ? delta.x : delta.y);
        next = { ...layout, gap: Math.max(0, Math.round(gap)) };
      } else {
        const inward = { top: delta.y, right: -delta.x, bottom: -delta.y, left: delta.x };
        const sides = SIDES.map((side) =>
          side === handle
            ? Math.max(0, Math.round(flex.padding[side] + inward[side]))
            : flex.padding[side],
        );
        next = { ...layout, padding: compact(sides) as LayoutContainer['padding'] & object };
      }
      commands = [{ type: 'set', id, props: { layout: next } }];
      stage.previewRoot(previewSet(app, commands, root), root);
    },
    end() {
      stage.restore();
      if (commands.length) app.run(commands, { label: 'layout' });
    },
    cancel: () => stage.restore(),
  };
}

export const layoutFeature: Feature = {
  id: 'layout',
  mount(_app, stage) {
    canvas = stage;
  },
  inspector,
  overlay,
  press: (app, { event, world }) => press(app, event, world),
};
