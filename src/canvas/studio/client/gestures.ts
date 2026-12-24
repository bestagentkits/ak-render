/**
 * Pointer gestures on the canvas. A gesture previews while it lasts and commits
 * once at the end, so one drag is one undo step.
 */
import type { Command } from '../../../design/commands/types.js';
import { apply, type Bounds, multiply } from '../../../design/geometry.js';
import { parentIndex, subtreeIds } from '../../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../../design/types.js';
import { union } from '../../geometry/bounds.js';
import { resizeCommands, toLocalPoint } from '../../layout/edit.js';
import { hitTest, marqueeSelect, pathOf } from '../../layout/hit.js';
import { reorderCommands, reorderTarget } from '../../layout/reorder.js';
import { itemMatrix, matrixAttr } from '../../render/scene-svg.js';
import { vectorContains } from '../../vector/bounds-hit.js';
import { followBoxCommands } from '../../vector/edit.js';
import {
  flowIndex,
  moveCommands,
  reparentCommands,
  toParentDelta,
  toParentPoint,
} from '../model/arrange.js';
import { type Guides, snapBounds, snapPoint, snapTargets } from '../model/snap.js';
import { type FrameBox, HANDLES, resizeBox, rotationFor } from '../model/transform.js';
import { type Point, toScreen, toWorld } from '../model/view.js';
import type { App } from './app.js';
import { s } from './dom.js';
import { flatSides } from './flat-sides.js';
import { t } from './i18n.js';
import { features, type Gesture } from './registry.js';
import { RULER, type Stage } from './stage.js';

/** Screen pixels within which something snaps. */
const SNAP = 6;
/** Screen pixels a press must travel to be a drag. */
const DRAG = 3;

/** Keys that still mean what they say while a drag is held: they edit nothing. */
const PASSES = new Set(['Shift', 'Alt', 'Control', 'Meta', ' ']);

const CONTAINERS = new Set(['artboard', 'frame']);

/** The key of the top-level layer that holds `id`. */
export function rootOf(app: App, id: string): string {
  let key = id;
  for (let up = app.layout.nodes.get(key)?.parent; up; up = app.layout.nodes.get(key)?.parent)
    key = up;
  return key;
}

/** What `set` commands would show, resolving only the top-level layer they touch. */
export function previewSet(app: App, commands: readonly Command[], root: string) {
  const doc = app.document;
  const nodes: DesignDocument['nodes'] = { ...doc.nodes };
  const followed = followBoxCommands(doc, [...commands]);
  for (const command of followed.ok ? followed.commands : commands) {
    if (command.type !== 'set') continue;
    const node = { ...nodes[command.id], ...command.props } as unknown as Record<string, unknown>;
    for (const [field, value] of Object.entries(command.props))
      if (value === null) delete node[field];
    nodes[command.id] = node as unknown as DesignNode;
  }
  return app.resolved({ ...doc, nodes, children: [root] });
}

/**
 * Whether a layer other than the selected one, and not holding it, is what is
 * drawn under a point: the room around a handle is not taken from it.
 */
function overNeighbour(app: App, point: Point): boolean {
  const selected = app.selection[0] as string;
  const contains = vectorContains(app.document);
  const hit = hitTest(app.layout, point, { contains });
  if (!hit || hit.path.includes(selected)) return false;
  return !pathOf(app.layout, selected).includes(hit.leaf);
}

/** The layer a click at `point` means, given the entered scope. */
export function targetAt(
  app: App,
  point: Point,
): { key: string | undefined; within: string | null } {
  const tolerance = 2 / app.view.zoom;
  const contains = vectorContains(app.document);
  const hit = hitTest(app.layout, point, { scope: app.scope, tolerance, contains });
  if (!hit) return { key: undefined, within: app.scope };
  // The layers of a top-level screen are picked directly; the screen by its empty space.
  if (app.scope === null && CONTAINERS.has(app.layout.nodes.get(hit.key)?.node.type ?? '')) {
    const child = hitTest(app.layout, point, { scope: hit.key, tolerance, contains });
    if (child) return { key: child.key, within: hit.key };
  }
  return { key: hit.key, within: app.scope };
}

function guideTargets(app: App): Guides {
  const out: Guides = { x: [], y: [] };
  for (const [frame, guides] of Object.entries(app.guides)) {
    const origin = frame === '' ? { x: 0, y: 0 } : app.layout.nodes.get(frame)?.bounds;
    if (!origin) continue;
    out.x.push(...guides.x.map((v) => origin.x + v));
    out.y.push(...guides.y.map((v) => origin.y + v));
  }
  return out;
}

/** Edges of the siblings and the parent of `ids`, and the guides. */
function targetsFor(app: App, ids: readonly string[]): Guides {
  const moving = new Set(ids.flatMap((id) => subtreeIds(app.document, id)));
  const parent = parentIndex(app.document).get(ids[0] as string) ?? null;
  const siblings =
    parent === null
      ? app.layout.roots
      : [parent, ...(app.layout.nodes.get(parent)?.children ?? [])];
  const boxes: Bounds[] = [];
  for (const key of siblings) {
    const node = app.layout.nodes.get(key);
    if (node && !node.hidden && !moving.has(key)) boxes.push(node.bounds);
  }
  return snapTargets(boxes, guideTargets(app));
}

function drawSnaps(app: App, stage: Stage, lines: Guides): SVGLineElement[] {
  const { width, height } = stage.size;
  return (['x', 'y'] as const).flatMap((axis) =>
    lines[axis].map((value) => {
      const at = toScreen(app.view, { x: value, y: value })[axis];
      return s('line', {
        class: 'snap',
        x1: axis === 'x' ? at : 0,
        y1: axis === 'x' ? 0 : at,
        x2: axis === 'x' ? at : width,
        y2: axis === 'x' ? height : at,
      });
    }),
  );
}

const snaps = (app: App, event: PointerEvent) => app.snapping && !event.ctrlKey && !event.metaKey;

const clearSelectionMarks = (stage: Stage) => {
  for (const node of stage.overlay.querySelectorAll('.selected, .handle, .stem')) node.remove();
};

/** The artboard or frame that holds a layer, or the canvas. */
function homeOf(app: App, id: string): string | null {
  for (let up = app.layout.nodes.get(id)?.parent ?? null; up !== null; ) {
    const node = app.layout.nodes.get(up);
    if (CONTAINERS.has(node?.node.type ?? '')) return up;
    up = node?.parent ?? null;
  }
  return null;
}

const inside = (app: App, key: string, point: Point): boolean => {
  const node = app.layout.nodes.get(key);
  const at = node && toLocalPoint(app.layout, key, point);
  return !!node && !!at && at.x >= 0 && at.y >= 0 && at.x <= node.width && at.y <= node.height;
};

/**
 * The frontmost, deepest artboard or frame under a point that can take layers:
 * not position locked, not one being dragged and not inside one.
 */
export function containerAt(
  app: App,
  point: Point,
  moving: ReadonlySet<string>,
): string | undefined {
  let found: string | undefined;
  const visit = (key: string) => {
    const node = app.layout.nodes.get(key);
    if (!node || node.node.hidden || node.node.type === 'instance' || moving.has(key)) return;
    const over = inside(app, key, point);
    if (over && CONTAINERS.has(node.node.type) && !node.locks.has('geometry')) found = key;
    if (over || !node.clip) for (const child of node.children) visit(child);
  };
  for (const root of app.layout.roots) visit(root);
  return found;
}

/**
 * The new parent a drop gives the layers: an artboard or frame, `null` for the
 * canvas, or `undefined` when they stay where they are.
 */
function dropTarget(app: App, point: Point, ids: readonly string[]): string | null | undefined {
  if (ids.some((id) => app.layout.nodes.get(id)?.node.type === 'artboard')) return undefined;
  // A layer of a flow is reordered for as long as the pointer is in its frame.
  const flow = app.layout.nodes.get(ids[0] as string);
  if (ids.length === 1 && flow?.inFlow && inside(app, flow.parent as string, point))
    return undefined;
  const homes = new Set(ids.map((id) => homeOf(app, id)));
  // Layers gathered from several places stay in them.
  if (homes.size !== 1) return undefined;
  const [home] = homes;
  const target = containerAt(app, point, new Set(ids));
  if (target !== undefined) return target === home ? undefined : target;
  // Off every artboard is onto the canvas; an artboard that is locked keeps what it has.
  const onArtboard = app.layout.roots.some(
    (key) => app.layout.nodes.get(key)?.node.type === 'artboard' && inside(app, key, point),
  );
  return home === null || onArtboard ? undefined : null;
}

/** Drag the selected layers, or reorder the one an auto layout places. */
function moveGesture(app: App, stage: Stage, start: Point): Gesture | undefined {
  const ids = app.selection.filter((id) => !app.layout.nodes.get(id)?.locks.has('geometry'));
  if (!ids.length) return undefined;
  const flowing = ids.filter((id) => app.layout.nodes.get(id)?.inFlow);
  const reorder = flowing.length === 1 && ids.length === 1 ? (ids[0] as string) : undefined;
  const moving = reorder ? ids : ids.filter((id) => !flowing.includes(id));
  if (!moving.length) {
    app.message(t('refusedInFlow'));
    return undefined;
  }
  const box = union(moving.flatMap((id) => app.layout.nodes.get(id)?.bounds ?? [])) as Bounds;
  const targets = targetsFor(app, moving);
  let delta = { x: 0, y: 0 };
  let moved = false;
  let pointer = start;

  /** Move within the parent the layers have. */
  const stay = () => {
    if (reorder) {
      const point = toParentPoint(app.layout, reorder, pointer);
      if (!reorderTarget(app.layout, reorder, point)?.changed) return;
      const result = reorderCommands(app.document, app.layout, reorder, point, app.measure);
      if (result.ok) app.run(result.commands, { label: 'reorder' });
      else app.arrange({ ok: false, message: 'locked' });
    } else if (delta.x || delta.y) {
      const moves = moving.map((id) => [id, delta] as const);
      app.arrange(moveCommands(app.document, app.layout, moves, app.measure), { label: 'move' });
    }
  };

  const drop = (target: string | null) => {
    const holder = target === null ? undefined : app.layout.nodes.get(target);
    const at = target === null ? undefined : toLocalPoint(app.layout, target, pointer);
    const index =
      target === null
        ? app.document.children.length
        : holder?.layout && at
          ? flowIndex(app.layout, target, at, moving)
          : (holder?.children.length ?? 0);
    const step = reorder
      ? { x: Math.round(pointer.x - start.x), y: Math.round(pointer.y - start.y) }
      : delta;
    const arranged = reparentCommands(
      app.document,
      app.layout,
      moving,
      target,
      index,
      app.measure,
      step,
    );
    if (arranged.ok) {
      if (app.run(arranged.commands, { label: 'move' })) {
        app.scope = target;
        app.emit('selection');
      }
      return;
    }
    // What the target cannot take still moves; only the reason it did not join is said.
    stay();
    const name = holder?.node.name || target || '';
    if (arranged.message !== 'locked') app.arrange(arranged);
    else app.message(holder?.locks.size ? t('lockedNamed', { name }) : t('refusedLocked'));
  };

  return {
    move(world, event) {
      pointer = world;
      moved = true;
      delta = { x: world.x - start.x, y: world.y - start.y };
      // Shift keeps to one axis.
      if (event.shiftKey)
        delta = Math.abs(delta.x) > Math.abs(delta.y) ? { x: delta.x, y: 0 } : { x: 0, y: delta.y };
      let lines: Guides = { x: [], y: [] };
      if (!reorder && snaps(app, event)) {
        const at = { ...box, x: box.x + delta.x, y: box.y + delta.y };
        const snap = snapBounds(at, targets, SNAP / app.view.zoom);
        delta = { x: delta.x + snap.dx, y: delta.y + snap.dy };
        lines = snap.lines;
      }
      // Whole units unless something else was snapped to.
      if (!lines.x.length) delta.x = Math.round(delta.x);
      if (!lines.y.length) delta.y = Math.round(delta.y);
      for (const id of moving) {
        const element = stage.layer(id);
        const item = app.scene.items.get(id);
        if (!element || !item) continue;
        const local = toParentDelta(app.layout, id, delta);
        const moved = multiply([1, 0, 0, 1, local.x, local.y], itemMatrix(item));
        element.setAttribute('transform', matrixAttr(moved));
        element.setAttribute('data-moved', '');
      }
      stage.paint();
      clearSelectionMarks(stage);
      const shift = { x: delta.x * app.view.zoom, y: delta.y * app.view.zoom };
      const outlines = moving.map((id) =>
        stage.outline(
          stage.corners(id).map((p) => ({ x: p.x + shift.x, y: p.y + shift.y })),
          'preview',
        ),
      );
      // Where the layers would go is shown before they go there.
      const into = dropTarget(app, pointer, moving);
      if (typeof into === 'string') outlines.push(stage.outline(stage.corners(into), 'drop'));
      stage.transient.replaceChildren(...outlines, ...drawSnaps(app, stage, lines));
    },
    end() {
      if (!moved) return;
      stage.restore();
      const target = dropTarget(app, pointer, moving);
      if (target === undefined) stay();
      else drop(target);
    },
    cancel: () => stage.restore(),
  };
}

/** Drag a resize handle or the rotate knob of the one selected layer. */
function handleGesture(app: App, stage: Stage, handle: string, start: Point): Gesture | undefined {
  const id = app.selection[0] as string;
  const node = app.layout.nodes.get(id);
  if (!node) return undefined;
  const box: FrameBox = {
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    rotation: node.node.rotation ?? 0,
    flipX: node.node.flipX === true,
    flipY: node.node.flipY === true,
  };
  // The angle is measured where the stored rotation counts: in the parent.
  const inParent = (point: Point) => toParentPoint(app.layout, id, point);
  const centre = inParent(apply(node.matrix, { x: node.width / 2, y: node.height / 2 }));
  // Where on the handle it was taken, so that only the movement resizes.
  const corner = HANDLES[handle];
  const held = corner
    ? apply(node.matrix, { x: corner.fx * node.width, y: corner.fy * node.height })
    : start;
  const grab = { x: start.x - held.x, y: start.y - held.y };
  const root = rootOf(app, id);
  const targets = targetsFor(app, [id]);
  // Edges of a turned layer are not horizontal or vertical, so nothing lines them up.
  const upright = Math.abs(node.matrix[1]) < 1e-9 && Math.abs(node.matrix[2]) < 1e-9;
  let commands: Command[] = [];
  let frame = 0;
  const show = () => {
    frame = 0;
    const next = previewSet(app, commands, root);
    stage.previewRoot(next, root);
    clearSelectionMarks(stage);
    for (const element of stage.overlay.querySelectorAll('.preview')) element.remove();
    stage.overlay.append(stage.outline(stage.corners(id, next), 'preview'));
  };
  return {
    move(world, event) {
      const lines: Guides = { x: [], y: [] };
      if (handle === 'rotate') {
        const step = event.shiftKey ? 15 : 0;
        const rotation = rotationFor(
          centre,
          inParent(start),
          inParent(world),
          box.rotation ?? 0,
          step,
        );
        commands = [{ type: 'set', id, props: { rotation } }];
      } else {
        const at = corner;
        if (!at) return;
        const free = { x: world.x - grab.x, y: world.y - grab.y };
        let pointer = free;
        if (upright && snaps(app, event)) {
          const snap = snapPoint(free, targets, SNAP / app.view.zoom);
          if (at.fx !== 0.5) {
            pointer = { ...pointer, x: free.x + snap.dx };
            lines.x = snap.lines.x;
          }
          if (at.fy !== 0.5) {
            pointer = { ...pointer, y: free.y + snap.dy };
            lines.y = snap.lines.y;
          }
        }
        const sized = resizeBox(box, at, inParent(pointer), {
          keepAspect: event.shiftKey,
          centred: event.altKey,
          fixed: flatSides(app.node(id), box),
          // Whole sizes unless something was snapped to.
          whole: { width: !lines.x.length, height: !lines.y.length },
        });
        const result = resizeCommands(app.document, app.layout, id, sized, app.measure);
        commands = result.ok ? result.commands : [];
      }
      stage.transient.replaceChildren(...drawSnaps(app, stage, lines));
      frame ||= requestAnimationFrame(show);
    },
    end() {
      cancelAnimationFrame(frame);
      stage.restore();
      if (commands.length) app.run(commands, { label: handle === 'rotate' ? 'rotate' : 'resize' });
    },
    cancel() {
      cancelAnimationFrame(frame);
      stage.restore();
    },
  };
}

function marqueeGesture(
  app: App,
  stage: Stage,
  start: Point,
  scope: string | null,
  add: boolean,
): Gesture {
  const before = add ? app.selection : [];
  let moved = false;
  return {
    move(world, event) {
      moved = true;
      const rect = { x: start.x, y: start.y, width: world.x - start.x, height: world.y - start.y };
      const mode = event.altKey ? 'contain' : 'intersect';
      app.scope = scope;
      app.select([...before, ...marqueeSelect(app.layout, rect, { scope, mode })]);
      const a = toScreen(app.view, start);
      const b = toScreen(app.view, world);
      stage.transient.replaceChildren(
        s('rect', {
          class: 'marquee',
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          width: Math.abs(b.x - a.x),
          height: Math.abs(b.y - a.y),
        }),
      );
    },
    end() {
      stage.transient.replaceChildren();
      // A plain click on the empty space of a screen selects the screen.
      if (!moved && scope !== null) {
        app.scope = null;
        app.select([...before, scope]);
      }
    },
    cancel() {
      stage.transient.replaceChildren();
      app.select(before);
    },
  };
}

/** Drag a guide out of a ruler, move one, or drop it back on the ruler to remove it. */
function guideGesture(
  app: App,
  stage: Stage,
  axis: 'x' | 'y',
  frame: string,
  index?: number,
): Gesture {
  app.guides[frame] ??= { x: [], y: [] };
  const list = (app.guides[frame] as Guides)[axis];
  const was = index === undefined ? undefined : list[index];
  const at = index ?? list.length;
  let screen: number | undefined;
  return {
    move(world, event) {
      screen = stage.point(event)[axis === 'x' ? 'x' : 'y'];
      const origin = frame === '' ? 0 : (app.layout.nodes.get(frame)?.bounds[axis] ?? 0);
      list[at] = Math.round(world[axis] - origin);
      stage.paint();
    },
    end() {
      if (screen !== undefined && screen < RULER) list.splice(at, 1);
      app.emit('ui');
    },
    cancel() {
      if (was === undefined) list.splice(at, 1);
      else list[at] = was;
      app.emit('ui');
    },
  };
}

/** The frame that new guides belong to: the one that holds the selection or scope. */
export function guideFrame(app: App): string {
  const id = app.selection[0] ?? app.scope;
  if (!id) return '';
  const root = rootOf(app, id);
  return CONTAINERS.has(app.layout.nodes.get(root)?.node.type ?? '') ? root : '';
}

export function attachPointer(app: App, stage: Stage, spaceHeld: () => boolean): void {
  let active: { gesture: Gesture; from: Point; dragging: boolean; id: number } | undefined;
  app.pointing = () => active !== undefined;
  const element = stage.element;

  const panGesture = (start: PointerEvent): Gesture => {
    let last = { x: start.clientX, y: start.clientY };
    return {
      move(_world, event) {
        stage.pan(event.clientX - last.x, event.clientY - last.y);
        last = { x: event.clientX, y: event.clientY };
      },
      end: () => undefined,
      cancel: () => undefined,
    };
  };

  const begin = (event: PointerEvent): Gesture | undefined => {
    if (event.button === 1 || (event.button === 0 && (spaceHeld() || app.tool === 'hand')))
      return panGesture(event);
    if (event.button !== 0) return undefined;
    const target = event.target as Element;
    const world = stage.worldPoint(event);
    const ruler = target.getAttribute('data-ruler') as 'x' | 'y' | null;
    // Dragging down from the top ruler makes a horizontal guide.
    if (ruler) return guideGesture(app, stage, ruler, guideFrame(app));
    const guide = target.getAttribute('data-guide');
    if (guide) {
      const [axis, index] = guide.split(':') as ['x' | 'y', string];
      return guideGesture(app, stage, axis, target.getAttribute('data-frame') ?? '', Number(index));
    }
    const found = targetAt(app, world);
    for (const feature of features()) {
      const gesture = feature.press?.(app, { event, world, target: found.key });
      if (gesture) return gesture;
    }
    const grip = target.getAttribute('data-grip');
    const handle =
      target.getAttribute('data-handle') ?? (grip && !overNeighbour(app, world) ? grip : null);
    if (handle) return handleGesture(app, stage, handle, world);
    const { key, within } = found;
    const layer = key === undefined ? undefined : app.layout.nodes.get(key);
    if (key === undefined || !layer) {
      // Pressing outside the entered container leaves it.
      const contains = vectorContains(app.document);
      if (app.scope !== null && !hitTest(app.layout, world, { scope: null, contains }))
        app.enter(null);
      else if (!event.shiftKey) app.select([]);
      return marqueeGesture(app, stage, world, app.scope, event.shiftKey);
    }
    // A top-level screen is dragged once it is selected; before that, its space starts a marquee.
    if (
      app.scope === null &&
      layer.parent === null &&
      CONTAINERS.has(layer.node.type) &&
      layer.children.length > 0 &&
      !app.selection.includes(key)
    )
      return marqueeGesture(app, stage, world, key, event.shiftKey);
    app.scope = within;
    if (event.shiftKey) {
      app.toggle(key);
      return undefined;
    }
    // Pressing what was just added selects it for the person.
    if (!app.selection.includes(key) || key === app.added) app.select([key]);
    return moveGesture(app, stage, world);
  };

  // Fingers on the canvas. Two of them zoom and pan it, whatever one was doing.
  const fingers = new Map<number, Point>();
  let pinching = false;
  const spread = () => {
    const [a, b] = [...fingers.values()] as [Point, Point];
    return {
      middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      apart: Math.hypot(a.x - b.x, a.y - b.y) || 1,
    };
  };
  const lift = (event: PointerEvent) => {
    fingers.delete(event.pointerId);
    // The finger still down does nothing until it is lifted too.
    if (fingers.size === 0) pinching = false;
  };
  const pinch = (event: PointerEvent) => {
    if (!fingers.has(event.pointerId)) return false;
    if (!pinching) {
      fingers.set(event.pointerId, stage.point(event));
      return false;
    }
    if (fingers.size < 2) {
      fingers.set(event.pointerId, stage.point(event));
      return true;
    }
    const before = spread();
    fingers.set(event.pointerId, stage.point(event));
    const after = spread();
    stage.pan(after.middle.x - before.middle.x, after.middle.y - before.middle.y);
    stage.zoom(after.apart / before.apart, after.middle);
    return true;
  };

  element.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch') {
      fingers.set(event.pointerId, stage.point(event));
      if (fingers.size > 1) {
        event.preventDefault();
        element.setPointerCapture(event.pointerId);
        pinching = true;
        cancel();
        return;
      }
    }
    if (active || app.busy || pinching) return;
    element.focus({ preventScroll: true });
    const gesture = begin(event);
    if (!gesture) return;
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
    active = { gesture, from: stage.point(event), dragging: false, id: event.pointerId };
  });
  element.addEventListener('pointermove', (event) => {
    if (pinch(event)) return;
    if (!active || event.pointerId !== active.id) return;
    // The button was let go somewhere the page did not hear of it.
    if (event.buttons === 0) {
      cancel();
      return;
    }
    const at = stage.point(event);
    active.dragging ||= Math.hypot(at.x - active.from.x, at.y - active.from.y) >= DRAG;
    if (active.dragging) active.gesture.move(toWorld(app.view, at), event);
  });
  element.addEventListener('pointerup', (event) => {
    lift(event);
    if (!active || event.pointerId !== active.id) return;
    const { gesture } = active;
    active = undefined;
    gesture.end(event);
  });
  const cancel = () => {
    active?.gesture.cancel();
    active = undefined;
  };
  element.addEventListener('pointercancel', (event) => {
    lift(event);
    cancel();
  });
  element.addEventListener('lostpointercapture', (event) => {
    if (active && event.pointerId === active.id) cancel();
  });
  window.addEventListener(
    'keydown',
    (event) => {
      if (!active || PASSES.has(event.key) || /^F\d+$/.test(event.key)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') return;
      // An edit made now would be overwritten when the drag lands.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') cancel();
    },
    true,
  );
  element.addEventListener('dblclick', (event) => {
    const key = app.selection[0];
    if (key !== undefined) openLayer(app, key, stage.worldPoint(event));
  });
  element.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : 1;
      // A pinch arrives as a wheel with the control key.
      if (event.ctrlKey || event.metaKey)
        stage.zoom(Math.exp((-event.deltaY * unit) / 200), stage.point(event));
      else if (event.shiftKey) stage.pan(-event.deltaY * unit, 0);
      else stage.pan(-event.deltaX * unit, -event.deltaY * unit);
    },
    { passive: false },
  );
}

/** Enter a container, or let a feature open the layer. */
export function openLayer(app: App, key: string, at?: Point): void {
  for (const feature of features()) if (feature.open?.(app, key, at)) return;
  const node = app.layout.nodes.get(key);
  if (!node || node.node.type === 'instance' || node.children.length === 0) return;
  app.enter(key);
  const inside =
    at === undefined
      ? node.children.find((child) => !app.layout.nodes.get(child)?.hidden)
      : hitTest(app.layout, at, { scope: key, contains: vectorContains(app.document) })?.key;
  if (inside !== undefined) app.select([inside]);
}
