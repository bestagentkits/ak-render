/** Commands behind the buttons and keys, so each has one implementation. */
import type { Command } from '../../../design/commands/types.js';
import { parentIndex } from '../../../design/tree.js';
import type { DesignNode } from '../../../design/types.js';
import { union } from '../../geometry/bounds.js';
import { toLocalPoint } from '../../layout/edit.js';
import {
  type AlignEdge,
  alignCommands,
  detachManyCommands,
  distributeCommands,
  groupCommands,
  HOLDERS,
  moveCommands,
  type Restack,
  restackCommands,
  ungroupCommands,
} from '../model/arrange.js';
import { toWorld } from '../model/view.js';
import type { App, Workspace } from './app.js';
import { type MessageKey, t } from './i18n.js';
import type { Stage } from './stage.js';

export const FRAME_PRESETS: Record<'design' | 'graphics', Array<[MessageKey, number, number]>> = {
  design: [
    ['phone', 390, 844],
    ['tablet', 834, 1112],
    ['desktop', 1440, 900],
  ],
  graphics: [
    ['square', 1080, 1080],
    ['story', 1080, 1920],
    ['a4', 794, 1123],
    ['wide', 1920, 1080],
  ],
};

export function addFrame(
  app: App,
  stage: Stage,
  name: string,
  width: number,
  height: number,
): void {
  const bounds = union(app.scene.roots.flatMap((k) => app.layout.nodes.get(k)?.bounds ?? []));
  const id = app.freshId('artboard');
  const node: DesignNode = {
    id,
    type: 'artboard',
    name,
    x: bounds ? Math.round(bounds.x + bounds.width + 80) : 0,
    y: bounds ? Math.round(bounds.y) : 0,
    width,
    height,
    clip: true,
    fills: [{ kind: 'solid', color: '#ffffff' }],
    children: [],
  };
  app.scope = null;
  if (!app.run([{ type: 'insert', parent: null, nodes: [node] }], { label: 'add' })) return;
  app.select([id]);
  stage.fitSelection();
}

export type Kind = 'rectangle' | 'ellipse' | 'text';

/**
 * The container the person picked for what is added next: the one selected. A
 * group that is selected only because it was just added was not picked.
 */
export function chosenHolder(app: App): string | undefined {
  const [only, ...more] = app.selection;
  if (!only || more.length || only === app.added) return undefined;
  return HOLDERS.has(app.node(only)?.type ?? '') ? only : undefined;
}

/** Put a new layer in the entered or selected container, else the screen in view. */
export function addLayer(app: App, stage: Stage, kind: Kind): string | undefined {
  const size = stage.size;
  const centre = toWorld(app.view, { x: size.width / 2, y: size.height / 2 });
  let parent = chosenHolder(app) ?? app.scope;
  parent ??=
    app.layout.roots.find((key) => {
      const node = app.layout.nodes.get(key);
      if (!node || node.node.type === 'instance' || !HOLDERS.has(node.node.type)) return false;
      const b = node.bounds;
      return (
        centre.x >= b.x &&
        centre.x <= b.x + b.width &&
        centre.y >= b.y &&
        centre.y <= b.y + b.height
      );
    }) ?? null;
  const holder = parent === null ? undefined : app.layout.nodes.get(parent);
  const width = kind === 'text' ? 200 : 120;
  const height = kind === 'text' ? 32 : 80;
  // The view centre in the parent's own space, kept inside its box.
  const local = parent === null ? undefined : toLocalPoint(app.layout, parent, centre);
  let at = { x: centre.x - width / 2, y: centre.y - height / 2 };
  if (holder && local)
    at = {
      x: Math.max(0, Math.min(holder.width - width, local.x - width / 2)),
      y: Math.max(0, Math.min(holder.height - height, local.y - height / 2)),
    };
  const id = app.freshId(kind);
  const base = { id, x: Math.round(at.x), y: Math.round(at.y), width, height };
  const node: DesignNode =
    kind === 'text'
      ? { ...base, type: 'text', text: t('newText'), textStyle: { fontSize: 24 } }
      : { ...base, type: 'shape', shape: kind, fills: [{ kind: 'solid', color: '#8b9cf9' }] };
  if (!app.run([{ type: 'insert', parent, nodes: [node] }], { label: 'add' })) return undefined;
  app.scope = parent;
  app.select([id]);
  return id;
}

export function remove(app: App): void {
  const commands = app.selection.map((id): Command => ({ type: 'delete', id }));
  if (app.run(commands, { label: 'delete' })) app.select([]);
}

export function duplicate(app: App): void {
  const chosen = app.selection;
  if (!chosen.length) return;
  const before = new Set(Object.keys(app.document.nodes));
  const gesture = 'duplicate';
  const commands = chosen.map((id): Command => ({ type: 'duplicate', id }));
  if (!app.run(commands, { gesture, label: 'duplicate' })) return;
  const parents = parentIndex(app.document);
  // The copy of a layer is the new one whose parent is not new.
  const roots = Object.keys(app.document.nodes).filter((id) => {
    const parent = parents.get(id);
    return !before.has(id) && (parent == null || before.has(parent));
  });
  // Step the copies aside, so they do not hide what they were made from.
  const moves = roots.map((id) => [id, { x: 16, y: 16 }] as const);
  const moved = moveCommands(app.document, app.layout, moves, app.measure);
  if (moved.ok) app.run(moved.commands, { gesture, label: 'duplicate' });
  app.endGesture();
  app.select(roots);
}

export function group(app: App): void {
  const made = groupCommands(app.document, app.layout, app.selection, app.measure);
  if (app.arrange(made, { label: 'group' }) && made.ok && made.id) app.select([made.id]);
}

export function ungroup(app: App): void {
  const id = app.selection[0];
  if (id === undefined || app.selection.length !== 1) {
    app.message(t('refusedNotGroup'));
    return;
  }
  const made = ungroupCommands(app.document, app.layout, id, app.measure);
  if (app.arrange(made, { label: 'ungroup' }) && made.ok) app.select(made.ids ?? []);
}

export const align = (app: App, edge: AlignEdge) =>
  app.arrange(alignCommands(app.document, app.layout, app.selection, edge, app.measure), {
    label: 'align',
  });

export const distribute = (app: App, axis: 'x' | 'y') =>
  app.arrange(distributeCommands(app.document, app.layout, app.selection, axis, app.measure), {
    label: 'distribute',
  });

export const restack = (app: App, how: Restack) =>
  app.arrange(restackCommands(app.document, app.selection, how), { label: 'order' });

export const detach = (app: App) =>
  app.arrange(detachManyCommands(app.document, app.layout, app.selection, app.measure), {
    label: 'detach',
  });

/** One press of an arrow. Presses join into one undo step until the key is let go. */
export function nudge(app: App, dx: number, dy: number): boolean {
  // The step is on the canvas, whatever the parent is turned or flipped by.
  const moves = app.selection.map((id) => [id, { x: dx, y: dy }] as const);
  if (!moves.length) return false;
  return app.arrange(moveCommands(app.document, app.layout, moves, app.measure), {
    gesture: 'nudge',
    label: 'move',
  });
}

export function setHidden(app: App, id: string, hidden: boolean): void {
  app.run([{ type: 'set', id, props: { hidden: hidden ? true : null } }], { label: 'visibility' });
}

export function setLocked(app: App, id: string, locked: boolean): void {
  const { geometry: _was, ...rest } = app.node(id)?.locks ?? {};
  const locks = locked ? { ...rest, geometry: true as const } : rest;
  app.run([{ type: 'setLocks', id, locks }], { label: 'lock' });
}

/** Hide or show the selection: shown only when all of it is hidden. */
export function toggleHidden(app: App): void {
  if (!app.selection.length) return;
  const hidden = !app.selection.every((id) => app.node(id)?.hidden === true);
  const commands = app.selection.map(
    (id): Command => ({ type: 'set', id, props: { hidden: hidden ? true : null } }),
  );
  if (app.run(commands, { label: 'visibility' })) app.message(t(hidden ? 'nowHidden' : 'nowShown'));
}

/** Lock or unlock where the selection is. */
export function toggleLocked(app: App): void {
  if (!app.selection.length) return;
  const locked = !app.selection.every((id) => app.node(id)?.locks?.geometry === true);
  const commands = app.selection.map((id): Command => {
    const { geometry: _was, ...rest } = app.node(id)?.locks ?? {};
    const locks = locked ? { ...rest, geometry: true as const } : rest;
    return { type: 'setLocks', id, locks };
  });
  if (app.run(commands, { label: 'lock' })) app.message(t(locked ? 'nowLocked' : 'nowUnlocked'));
}

export function setWorkspace(app: App, workspace: Workspace): void {
  app.workspace = workspace;
  try {
    localStorage.setItem('ak-canvas-workspace', workspace);
  } catch {
    // The choice then lasts as long as the page.
  }
  app.emit('ui');
}

export function setTool(app: App, stage: Stage, tool: App['tool']): void {
  app.tool = tool;
  stage.element.classList.toggle('panning', tool === 'hand');
  app.emit('ui');
}
