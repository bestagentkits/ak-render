/** Drawing shapes and pen paths, with the pointer and with the keyboard. */

import { apply } from '../../../../design/geometry.js';
import type { PathPoint, ShapeNode, Subpath } from '../../../../design/types.js';
import { toLocalPoint } from '../../../layout/edit.js';
import { createPathCommands, insertShapeCommands } from '../../../vector/edit.js';
import { mapSubpaths } from '../../../vector/path.js';
import { formatPathData } from '../../../vector/path-data.js';
import { shapeOutline } from '../../../vector/primitives.js';
import { type Point, toScreen, toWorld } from '../../model/view.js';
import { setTool } from '../actions.js';
import type { App } from '../app.js';
import { button, s } from '../dom.js';
import { containerAt } from '../gestures.js';
import { t } from '../i18n.js';
import type { Gesture, ModeBar, Press } from '../registry.js';
import type { Stage } from '../stage.js';
import { runEngine } from './engine.js';

export const SHAPES = ['rectangle', 'ellipse', 'line', 'polygon', 'star'] as const;
export type Shape = (typeof SHAPES)[number];

/** Screen pixels: a press that travels less is a click. */
const CLICK = 3;
/** Screen pixels within which a click on the first point closes the path. */
const CLOSE = 8;
const SIZE = 100;

let canvas: Stage | undefined;
let pen: { parent: string | null; points: PathPoint[] } | undefined;
/** Where the keyboard would draw, in canvas units. */
let cursor: Point | undefined;
/** How many points the rest of the page was last told of. */
let said = 0;

const shapeOf = (tool: string): Shape | undefined =>
  tool.startsWith('shape-') ? (tool.slice(6) as Shape) : undefined;

const drawing = (app: App) => app.tool === 'pen' || shapeOf(app.tool) !== undefined;

const tidy = (p: Point): Point => ({
  x: Math.round(p.x * 100) / 100,
  y: Math.round(p.y * 100) / 100,
});

/** A canvas point in a container's own units, and back to stage pixels. */
const into = (app: App, parent: string | null, world: Point): Point =>
  parent === null ? world : (toLocalPoint(app.layout, parent, world) ?? world);
const onStage =
  (app: App, parent: string | null) =>
  (p: Point): Point => {
    const holder = parent === null ? undefined : app.layout.nodes.get(parent);
    return toScreen(app.view, holder ? apply(holder.matrix, p) : p);
  };

const holderAt = (app: App, world: Point): string | null =>
  containerAt(app, world, new Set()) ?? null;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  flipX: boolean;
  flipY: boolean;
}

/** A drag turned to the nearest of flat, upright or diagonal. */
function snapped(dx: number, dy: number): [number, number] {
  const eighth = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  if (eighth % 4 === 0) return [dx, 0];
  if (eighth % 2 === 0) return [0, dy];
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return [side * Math.sign(dx), side * Math.sign(dy)];
}

/**
 * The box between two corners; Shift keeps it square, or a line straight, and
 * Alt centres it. A line may be flat; a filled shape keeps some area.
 */
function boxOf(from: Point, to: Point, shape: Shape, shift: boolean, centred: boolean): Box {
  let dx = to.x - from.x;
  let dy = to.y - from.y;
  const least = shape === 'line' ? 0 : 1;
  if (shift && shape === 'line') [dx, dy] = snapped(dx, dy);
  else if (shift) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    [dx, dy] = [side * Math.sign(dx || 1), side * Math.sign(dy || 1)];
  }
  const [ax, ay] = centred ? [from.x - dx, from.y - dy] : [from.x, from.y];
  const [bx, by] = [from.x + dx, from.y + dy];
  return {
    x: Math.round(Math.min(ax, bx)),
    y: Math.round(Math.min(ay, by)),
    width: Math.max(least, Math.round(Math.abs(bx - ax))),
    height: Math.max(least, Math.round(Math.abs(by - ay))),
    // A line is drawn from the corner the drag began at.
    flipX: dx < 0,
    flipY: dy < 0,
  };
}

function insert(app: App, stage: Stage, shape: Shape, parent: string | null, box: Box): void {
  const { flipX, flipY, ...rect } = box;
  const id = app.freshId(shape);
  const result = insertShapeCommands(app.document, {
    ...rect,
    shape,
    id,
    name: t(`vector.${shape}`),
    ...(parent === null ? {} : { parent }),
    ...(shape === 'polygon' ? { sides: 3 } : {}),
    ...(shape === 'star' ? { sides: 5, ratio: 0.5 } : {}),
  });
  if (result.ok && shape === 'line' && flipX !== flipY && rect.width && rect.height)
    result.commands.push({ type: 'set', id, props: { flipY: true } });
  setTool(app, stage, 'select');
  if (runEngine(app, result, 'draw')) app.reveal(id);
}

function outline(shape: Shape, box: Box, map: (p: Point) => Point): SVGPathElement {
  const flipped = shape === 'line' && box.flipX !== box.flipY;
  const { subpaths } = shapeOutline(
    { shape, ...(shape === 'star' ? { sides: 5 } : {}) } as ShapeNode,
    box,
  );
  const placed = mapSubpaths(subpaths, (p) =>
    map({ x: box.x + p.x, y: box.y + (flipped ? box.height - p.y : p.y) }),
  );
  return s('path', { class: 'preview draft', d: formatPathData(placed) });
}

function shapeGesture(app: App, stage: Stage, shape: Shape, press: Press): Gesture {
  const parent = holderAt(app, press.world);
  const from = into(app, parent, press.world);
  const start = stage.point(press.event);
  let box: Box | undefined;
  const clear = () => stage.transient.replaceChildren();
  return {
    move(world, event) {
      const at = stage.point(event);
      if (!box && Math.hypot(at.x - start.x, at.y - start.y) < CLICK) return;
      box = boxOf(from, into(app, parent, world), shape, event.shiftKey, event.altKey);
      stage.transient.replaceChildren(outline(shape, box, onStage(app, parent)));
    },
    end() {
      clear();
      const at = tidy(from);
      insert(
        app,
        stage,
        shape,
        parent,
        box ?? { ...at, width: SIZE, height: SIZE, flipX: false, flipY: false },
      );
    },
    cancel: clear,
  };
}

/**
 * Commit the path drawn so far as one step, if it has a segment. A path that
 * may not be stored stays on the canvas, the reason is said, and this is false.
 */
export function finishPen(app: App, closed: boolean): boolean {
  const draft = pen;
  const stage = canvas;
  if (!draft || !stage) return true;
  const points = distinct(draft.points);
  if (points.length >= 2) {
    const id = app.freshId('path');
    const result = createPathCommands(app.document, {
      subpaths: [{ closed, points }],
      id,
      name: t('vector.path'),
      ...(draft.parent === null ? {} : { parent: draft.parent }),
    });
    // Gone while the path is committed, so nothing commits it twice.
    pen = undefined;
    if (!runEngine(app, result, 'draw')) {
      pen = draft;
      // The pen stays in hand with its path, whatever asked for the end of it,
      // and what was painted while the path was gone is painted again.
      setTool(app, stage, 'pen');
      stage.paint();
      return false;
    }
    // A tool picked while drawing stays picked.
    if (app.tool === 'pen') setTool(app, stage, 'select');
    app.reveal(id);
  } else pen = undefined;
  repaint(app);
  return true;
}

/** A point on top of the one before it adds nothing to the path. */
const distinct = (points: readonly PathPoint[]): PathPoint[] =>
  points.filter((p, i) => {
    const before = points[i - 1];
    return !before || Math.hypot(p.x - before.x, p.y - before.y) > 0.01;
  });

/** Take back the last point of the path being drawn. */
function takeBack(app: App): void {
  if (!pen) return;
  pen.points.pop();
  if (!pen.points.length) pen = undefined;
  cursor = undefined;
  app.announce(t('vector.pointTaken'));
  repaint(app);
}

/** The canvas shows the path, and the rest of the page whether there is one. */
function repaint(app: App): void {
  canvas?.paint();
  const points = pen?.points.length ?? 0;
  if (points === said) return;
  said = points;
  app.emit('ui');
}

/** What a path being drawn can do next, said on the canvas with buttons. */
export function penBar(app: App): ModeBar | undefined {
  if (!pen) return undefined;
  const points = pen.points.length;
  const done = (closed: boolean) => () => {
    finishPen(app, closed);
    canvas?.element.focus({ preventScroll: true });
  };
  return {
    hint: t('vector.penHint'),
    actions: [
      button(t('vector.finish'), done(false), { class: 'primary' }),
      button(t('vector.closeShape'), done(true), { disabled: points < 3 || undefined }),
      button(t('vector.takeBack'), () => takeBack(app)),
    ],
  };
}

const nearFirst = (app: App, at: Point): boolean => {
  if (!pen || pen.points.length < 2) return false;
  const first = onStage(app, pen.parent)(pen.points[0] as Point);
  return Math.hypot(first.x - at.x, first.y - at.y) <= CLOSE;
};

function penGesture(app: App, stage: Stage, press: Press): Gesture {
  const start = stage.point(press.event);
  const closing = nearFirst(app, start);
  pen ??= { parent: holderAt(app, press.world), points: [] };
  const draft = pen;
  if (!closing) draft.points.push(tidy(into(app, draft.parent, press.world)));
  const index = closing ? 0 : draft.points.length - 1;
  const was = draft.points[index] as PathPoint;
  repaint(app);
  return {
    move(world, event) {
      const at = stage.point(event);
      if (Math.hypot(at.x - start.x, at.y - start.y) < CLICK) return;
      const out = tidy(into(app, draft.parent, world));
      const mirror = { x: 2 * was.x - out.x, y: 2 * was.y - out.y };
      draft.points[index] = event.altKey
        ? { ...was, out, kind: 'corner' }
        : { ...was, in: tidy(mirror), out, kind: 'symmetric' };
      stage.paint();
    },
    end() {
      if (closing) finishPen(app, true);
    },
    cancel() {
      if (closing) draft.points[index] = was;
      else draft.points.pop();
      if (!draft.points.length) pen = undefined;
      repaint(app);
    },
  };
}

export function pressDraw(app: App, press: Press): Gesture | undefined {
  const stage = canvas;
  if (!stage || press.event.button !== 0) return undefined;
  cursor = undefined;
  if (app.tool === 'pen') return penGesture(app, stage, press);
  const shape = shapeOf(app.tool);
  return shape && shapeGesture(app, stage, shape, press);
}

const centre = (app: App, stage: Stage): Point => {
  const { width, height } = stage.size;
  return tidy(toWorld(app.view, { x: width / 2, y: height / 2 }));
};

const ARROWS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/**
 * With a drawing tool, arrows move a crosshair and Enter places at it: a shape,
 * or the next point of a path.
 */
export function drawKey(app: App, event: KeyboardEvent): boolean {
  const stage = canvas;
  if (!stage || !drawing(app) || event.ctrlKey || event.metaKey || event.altKey) return false;
  const onCanvas = event.target === stage.element || event.target === document.body;
  const arrow = ARROWS[event.key];
  if (event.key === 'Escape') {
    if (!pen) setTool(app, stage, 'select');
    // Escape gives up a path that cannot be stored.
    else if (!finishPen(app, false)) pen = undefined;
    cursor = undefined;
    repaint(app);
    return true;
  }
  // While a path is open these keys are its own, whatever has the focus: they
  // must never fall through to removing a layer.
  if (app.tool === 'pen' && /^(Backspace|Delete)$/u.test(event.key)) {
    // A key held past the last point stops there too.
    if (!pen) return event.repeat;
    takeBack(app);
    return true;
  }
  if (!onCanvas) return false;
  if (arrow) {
    const by = event.shiftKey ? 10 : 1;
    const from = cursor ?? centre(app, stage);
    cursor = { x: from.x + arrow.x * by, y: from.y + arrow.y * by };
  } else if (event.key === 'Enter') {
    const at = cursor ?? centre(app, stage);
    const shape = shapeOf(app.tool);
    if (shape) {
      const parent = holderAt(app, at);
      const local = tidy(into(app, parent, at));
      cursor = undefined;
      insert(app, stage, shape, parent, {
        ...local,
        width: SIZE,
        height: SIZE,
        flipX: false,
        flipY: false,
      });
      return true;
    }
    if (event.shiftKey) finishPen(app, false);
    else if (nearFirst(app, toScreen(app.view, at))) finishPen(app, true);
    else {
      pen ??= { parent: holderAt(app, at), points: [] };
      pen.points.push(tidy(into(app, pen.parent, at)));
      cursor = at;
    }
  } else if (app.tool === 'pen' && event.key.toLowerCase() === 'c' && pen) finishPen(app, true);
  else return false;
  repaint(app);
  return true;
}

export function drawOverlay(app: App, layer: SVGGElement): void {
  if (!drawing(app)) return;
  if (pen) {
    const map = onStage(app, pen.parent);
    const sub: Subpath[] = mapSubpaths([{ closed: false, points: pen.points }], map);
    layer.append(s('path', { class: 'path-line draft', d: formatPathData(sub) }));
    for (const point of sub[0]?.points ?? []) {
      for (const handle of [point.in, point.out]) {
        if (!handle) continue;
        layer.append(
          s('line', { class: 'stem', x1: point.x, y1: point.y, x2: handle.x, y2: handle.y }),
          s('circle', { class: 'path-handle', cx: handle.x, cy: handle.y, r: 3 }),
        );
      }
      layer.append(
        s('rect', { class: 'anchor', x: point.x - 4, y: point.y - 4, width: 8, height: 8 }),
      );
    }
  }
  if (cursor) {
    const { x, y } = toScreen(app.view, cursor);
    layer.append(s('path', { class: 'crosshair', d: `M${x - 8} ${y}h16M${x} ${y - 8}v16` }));
  }
}

export function mountDraw(app: App, stage: Stage): void {
  canvas = stage;
  stage.element.addEventListener('dblclick', (event) => {
    if (app.tool !== 'pen') return;
    // Ending the path must not also open it for editing.
    event.stopImmediatePropagation();
    finishPen(app, false);
  });
  // Before the design is saved or left, its path is committed to it.
  app.settle = () => finishPen(app, false);
  app.draft = {
    open: () => pen !== undefined,
    keeps: () => pen !== undefined && distinct(pen.points).length >= 2,
    takeBack: () => takeBack(app),
    discard: () => {
      pen = undefined;
      cursor = undefined;
      repaint(app);
    },
  };
  let session = app.session;
  app.on((change) => {
    // A path belongs to the design it was drawn in, never to the next one.
    if (app.session !== session) {
      session = app.session;
      pen = undefined;
      cursor = undefined;
    }
    if (!pen) said = 0;
    stage.element.classList.toggle('drawing', drawing(app));
    // Picking another tool ends the path that was being drawn.
    if (change === 'ui' && pen && app.tool !== 'pen') finishPen(app, false);
    if (change === 'document' && pen && pen.parent !== null && !app.node(pen.parent))
      pen = undefined;
  });
}
