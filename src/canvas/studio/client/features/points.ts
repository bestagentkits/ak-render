/**
 * Editing the points and handles of one path layer, with the pointer and with
 * the keyboard. A drag previews and commits once when it ends.
 */

import { apply } from '../../../../design/geometry.js';
import type { PathNode, PathPoint, Subpath } from '../../../../design/types.js';
import type { ResolvedLayout } from '../../../layout/types.js';
import {
  editedSubpaths,
  hitPathEditor,
  type PathEdit,
  setPathCommands,
  toPathPoint,
} from '../../../vector/edit.js';
import { mapSubpaths, moveHandle, movePoint, pointAt, segmentCount } from '../../../vector/path.js';
import { formatPathData } from '../../../vector/path-data.js';
import type { PointRef } from '../../../vector/types.js';
import { type Point, toScreen } from '../../model/view.js';
import type { App } from '../app.js';
import { button, h, s } from '../dom.js';
import { previewSet, rootOf } from '../gestures.js';
import { t } from '../i18n.js';
import { field, section } from '../inspector.js';
import type { Gesture, ModeBar, Press } from '../registry.js';
import type { Stage } from '../stage.js';
import { engineRefusal } from './engine.js';

/** Screen pixels within which a point or a segment is taken. */
const REACH = 9;

let canvas: Stage | undefined;
let chosen: PointRef[] = [];
/** What a drag shows before it is committed. */
let live: { subpaths: Subpath[]; layout: ResolvedLayout } | undefined;

const same = (a: PointRef) => (b: PointRef) => a.subpath === b.subpath && a.point === b.point;

function subject(app: App): { id: string; node: PathNode } | undefined {
  const id = app.shaping;
  const node = id === undefined ? undefined : app.node(id);
  return id !== undefined && node?.type === 'path' ? { id, node: node as PathNode } : undefined;
}

/** From the units of the layer's points to stage pixels. */
function toStage(app: App, layout: ResolvedLayout, id: string): ((p: Point) => Point) | undefined {
  const shown = layout.nodes.get(id);
  if (!shown) return undefined;
  const { width, height } = shown.node;
  const sx = width > 0 && shown.width > 0 ? shown.width / width : 1;
  const sy = height > 0 && shown.height > 0 ? shown.height / height : 1;
  return (p) => toScreen(app.view, apply(shown.matrix, { x: p.x * sx, y: p.y * sy }));
}

export function editPoints(app: App, id: string | undefined): void {
  app.shaping = id;
  chosen = [];
  live = undefined;
  app.emit('selection');
}

/** Store edited points as one step. */
function store(app: App, subpaths: Subpath[], gesture?: string): boolean {
  const found = subject(app);
  if (!found) return false;
  const result = setPathCommands(app.document, found.id, subpaths, app.layout);
  if (!result.ok) {
    app.message(engineRefusal(result.code));
    return false;
  }
  const applied = app.run(result.commands, { label: 'points', ...(gesture ? { gesture } : {}) });
  if (applied && !app.node(found.id)) app.message(t('vector.removed'));
  return applied;
}

function edit(app: App, change: PathEdit): boolean {
  const found = subject(app);
  const next = found && editedSubpaths(found.node.subpaths, change);
  return next ? store(app, next) : false;
}

/** The selected points moved by `delta`, their handles with them. */
function shifted(subpaths: Subpath[], refs: readonly PointRef[], delta: Point): Subpath[] {
  return refs.reduce((all, ref) => {
    const from = pointAt(subpaths, ref);
    return from ? movePoint(all, ref, { x: from.x + delta.x, y: from.y + delta.y }) : all;
  }, subpaths);
}

function drag(
  app: App,
  stage: Stage,
  id: string,
  base: Subpath[],
  start: Point,
  change: (delta: Point, event: PointerEvent) => Subpath[],
  changed: boolean,
): Gesture {
  const from = toPathPoint(app.layout, id, start) as Point;
  const root = rootOf(app, id);
  let next = base;
  let dirty = changed;
  const show = () => {
    const result = setPathCommands(app.document, id, next, app.layout);
    if (!result.ok) return;
    const scene = previewSet(app, result.commands, root);
    const set = result.commands.find((c) => c.type === 'set');
    live = set && {
      subpaths: (set as unknown as { props: { subpaths: Subpath[] } }).props.subpaths,
      layout: scene.layout,
    };
    stage.previewRoot(scene, root);
    stage.paint(scene);
  };
  if (changed) show();
  const end = () => {
    live = undefined;
    stage.restore();
  };
  return {
    move(world, event) {
      const at = toPathPoint(app.layout, id, world) as Point;
      next = change({ x: at.x - from.x, y: at.y - from.y }, event);
      dirty = true;
      show();
    },
    end() {
      end();
      if (dirty) store(app, next);
    },
    cancel: end,
  };
}

export function pressPoints(app: App, press: Press): Gesture | undefined {
  const found = subject(app);
  const stage = canvas;
  if (!found || !stage) return undefined;
  const { id, node } = found;
  const map = toStage(app, app.layout, id);
  if (!map || !toPathPoint(app.layout, id, press.world)) return undefined;
  const hit = hitPathEditor(
    mapSubpaths(node.subpaths, map),
    stage.point(press.event),
    REACH,
    chosen,
  );
  if (!hit) {
    editPoints(app, undefined);
    return undefined;
  }
  if (hit.part === 'segment') {
    const before = chosen;
    const next = editedSubpaths(node.subpaths, {
      kind: 'add-point',
      at: { subpath: hit.subpath, segment: hit.segment },
      t: hit.t,
    });
    if (!next) return undefined;
    chosen = [{ subpath: hit.subpath, point: hit.segment + 1 }];
    const added = drag(app, stage, id, next, press.world, (d) => shifted(next, chosen, d), true);
    return {
      ...added,
      // The point is gone again, so the number it had names another one.
      cancel() {
        added.cancel();
        chosen = before;
        app.emit('selection');
      },
    };
  }
  const ref = { subpath: hit.subpath, point: hit.point };
  if (hit.part !== 'anchor') {
    const which = hit.part;
    const handle = pointAt(node.subpaths, ref)?.[which] as Point;
    return drag(
      app,
      stage,
      id,
      node.subpaths,
      press.world,
      (d, event) =>
        moveHandle(
          node.subpaths,
          ref,
          which,
          { x: handle.x + d.x, y: handle.y + d.y },
          event.altKey ? { independent: true } : {},
        ),
      false,
    );
  }
  if (press.event.shiftKey) {
    chosen = chosen.some(same(ref)) ? chosen.filter((c) => !same(ref)(c)) : [...chosen, ref];
    app.emit('selection');
    return { move: () => undefined, end: () => undefined, cancel: () => undefined };
  }
  if (!chosen.some(same(ref))) chosen = [ref];
  app.emit('selection');
  return drag(
    app,
    stage,
    id,
    node.subpaths,
    press.world,
    (d) => shifted(node.subpaths, chosen, d),
    false,
  );
}

/** A double click on a point turns a corner into a curve and back. */
export function openPoint(app: App, at: Point): void {
  const found = subject(app);
  const map = found && toStage(app, app.layout, found.id);
  if (!found || !map) return;
  const hit = hitPathEditor(mapSubpaths(found.node.subpaths, map), toScreen(app.view, at), REACH);
  if (hit?.part !== 'anchor') return;
  const point = pointAt(found.node.subpaths, hit);
  chosen = [{ subpath: hit.subpath, point: hit.point }];
  edit(app, {
    kind: 'point-kind',
    at: hit,
    to: point?.in || point?.out ? 'sharp' : 'smooth',
  });
}

const every = (subpaths: readonly Subpath[]): PointRef[] =>
  subpaths.flatMap((sub, subpath) => sub.points.map((_, point) => ({ subpath, point })));

function step(app: App, by: number): void {
  const found = subject(app);
  if (!found) return;
  const all = every(found.node.subpaths);
  const last = chosen.at(-1);
  const at = last ? all.findIndex(same(last)) : by > 0 ? -1 : 0;
  const next = all[(at + by + all.length) % all.length];
  chosen = next ? [next] : [];
  app.emit('selection');
}

/** Delete from the last so that earlier numbers keep naming the same points. */
function remove(app: App): void {
  const found = subject(app);
  if (!found || !chosen.length) return;
  const ordered = [...chosen].sort((a, b) => b.subpath - a.subpath || b.point - a.point);
  const next = ordered.reduce(
    (all, at) => editedSubpaths(all, { kind: 'delete-point', at }) ?? all,
    found.node.subpaths,
  );
  chosen = [];
  store(app, next);
}

/** A point after the selected one, half way along its segment. */
function addAfter(app: App): void {
  const found = subject(app);
  const at = chosen.at(-1);
  const sub = at && found?.node.subpaths[at.subpath];
  if (!found || !at || !sub) return;
  const segment = Math.min(at.point, segmentCount(sub) - 1);
  chosen = [{ subpath: at.subpath, point: segment + 1 }];
  edit(app, { kind: 'add-point', at: { subpath: at.subpath, segment }, t: 0.5 });
}

const NUDGE: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

export function pointsKey(app: App, event: KeyboardEvent): boolean {
  const found = subject(app);
  if (!found || event.ctrlKey || event.metaKey) return false;
  const onButton = event.target instanceof HTMLButtonElement;
  if (event.key === 'Escape') editPoints(app, undefined);
  else if (event.key === 'Enter' && !onButton) editPoints(app, undefined);
  else if (event.key === ',') step(app, -1);
  else if (event.key === '.') step(app, 1);
  else if (event.key === 'Delete' || event.key === 'Backspace') remove(app);
  else if (NUDGE[event.key] && chosen.length) {
    const by = event.shiftKey ? 10 : 1;
    const { x, y } = NUDGE[event.key] as Point;
    // Arrows move as seen, however the layer is turned or mirrored.
    const from = toPathPoint(app.layout, found.id, { x: 0, y: 0 });
    const to = toPathPoint(app.layout, found.id, { x: x * by, y: y * by });
    if (!from || !to) return true;
    const delta = { x: to.x - from.x, y: to.y - from.y };
    // Letting go of the arrow ends the burst, which is then one undo step.
    store(app, shifted(found.node.subpaths, chosen, delta), 'points');
  } else return false;
  return true;
}

export function pointsOverlay(app: App, layer: SVGGElement): void {
  const found = subject(app);
  if (!found) return;
  const layout = live?.layout ?? app.layout;
  const subpaths = live?.subpaths ?? found.node.subpaths;
  const map = toStage(app, layout, found.id);
  if (!map) return;
  const shown = mapSubpaths(subpaths, map);
  layer.append(s('path', { class: 'path-line', d: formatPathData(shown) }));
  for (const ref of chosen) {
    const point = pointAt(shown, ref);
    if (!point) continue;
    for (const which of ['in', 'out'] as const) {
      const at = point[which];
      if (!at) continue;
      layer.append(
        s('line', { class: 'stem', x1: point.x, y1: point.y, x2: at.x, y2: at.y }),
        s('circle', { class: 'path-handle', 'data-path-handle': which, cx: at.x, cy: at.y, r: 4 }),
      );
    }
  }
  shown.forEach((sub, subpath) => {
    sub.points.forEach((point: PathPoint, index) => {
      const on = chosen.some(same({ subpath, point: index }));
      layer.append(
        s('rect', {
          class: on ? 'anchor on' : 'anchor',
          'data-anchor': `${subpath}:${index}`,
          x: point.x - 4,
          y: point.y - 4,
          width: 8,
          height: 8,
        }),
      );
    });
  });
}

const KINDS: ReadonlyArray<readonly ['sharp' | 'smooth' | 'symmetric', string]> = [
  ['sharp', 'vector.corner'],
  ['smooth', 'vector.smooth'],
  ['symmetric', 'vector.symmetric'],
];

/** On the canvas while points are edited, so it can be ended without the panel. */
export function pointsBar(app: App): ModeBar | undefined {
  if (!subject(app)) return undefined;
  return {
    hint: t('vector.pointsHint'),
    actions: [button(t('vector.done'), () => editPoints(app, undefined), { class: 'primary' })],
  };
}

export function pointsSection(app: App): HTMLElement | undefined {
  const found = subject(app);
  if (!found) return undefined;
  const { node } = found;
  const at = chosen.length === 1 ? chosen[0] : undefined;
  const point = at && pointAt(node.subpaths, at);
  const sub = node.subpaths[at?.subpath ?? 0];
  const number = (name: string, value: number, commit: (next: number) => void) =>
    field(t(name), String(Math.round(value * 100) / 100), (next) => commit(Number(next)));
  const fields: HTMLElement[] = [];
  if (at && point) {
    const move = (to: Point) => edit(app, { kind: 'move-point', at, to });
    fields.push(
      number('vector.pointX', point.x, (x) => move({ x, y: point.y })),
      number('vector.pointY', point.y, (y) => move({ x: point.x, y })),
    );
    for (const which of ['in', 'out'] as const) {
      const handle = point[which];
      if (!handle) continue;
      const to = (next: Point) => edit(app, { kind: 'move-handle', at, which, to: next });
      fields.push(
        number(`vector.${which}X`, handle.x, (x) => to({ x, y: handle.y })),
        number(`vector.${which}Y`, handle.y, (y) => to({ x: handle.x, y })),
      );
    }
  }
  const rule = h(
    'select',
    {
      'data-field': t('vector.fillRule'),
      onchange: (event: Event) => {
        const rule = (event.target as HTMLSelectElement).value as 'nonzero' | 'evenodd';
        app.run([{ type: 'set', id: found.id, props: { fillRule: rule } }], { label: 'points' });
      },
    },
    h('option', { value: 'nonzero' }, t('vector.nonzero')),
    h('option', { value: 'evenodd' }, t('vector.evenodd')),
  );
  rule.value = node.fillRule ?? 'nonzero';
  return section(
    t('vector.points'),
    h('p', { class: 'note' }, t('vector.pointsHelp')),
    h('div', { class: 'grid' }, ...fields),
    h(
      'div',
      { class: 'buttons' },
      button(t('vector.previous'), () => step(app, -1)),
      button(t('vector.next'), () => step(app, 1)),
      button(t('vector.addPoint'), () => addAfter(app), { disabled: !at || undefined }),
      button(t('vector.deletePoint'), () => remove(app), {
        disabled: !chosen.length || undefined,
      }),
      ...KINDS.map(([to, name]) =>
        button(t(name), () => at && edit(app, { kind: 'point-kind', at, to }), {
          disabled: !at || undefined,
        }),
      ),
      button(t(sub?.closed ? 'vector.openPath' : 'vector.closePath'), () =>
        edit(app, { kind: 'close', subpath: at?.subpath ?? 0, closed: !sub?.closed }),
      ),
      button(t('vector.done'), () => editPoints(app, undefined)),
    ),
    h('label', { class: 'field' }, h('span', {}, t('vector.fillRule')), rule),
  );
}

export function mountPoints(app: App, stage: Stage): void {
  canvas = stage;
  app.on((change) => {
    if (change === 'view' || change === 'ui' || app.shaping === undefined) return;
    if (app.selection.length !== 1 || app.selection[0] !== app.shaping || !subject(app)) {
      app.shaping = undefined;
      chosen = [];
      stage.paint();
      return;
    }
    const all = every((subject(app) as { node: PathNode }).node.subpaths);
    chosen = chosen.filter((ref) => all.some(same(ref)));
    if (change === 'document') stage.paint();
  });
}
