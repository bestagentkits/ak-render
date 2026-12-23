import { describe, expect, it } from 'vitest';
import { boxMatrix } from '../../src/canvas/geometry/affine.js';
import { layoutMatches } from '../../src/canvas/layout/locks.js';
import { resolveLayout } from '../../src/canvas/layout/resolve.js';
import type { ResolvedLayout } from '../../src/canvas/layout/types.js';
import {
  alignCommands,
  detachManyCommands,
  distributeCommands,
  groupCommands,
  moveCommands,
  restackCommands,
  ungroupCommands,
} from '../../src/canvas/studio/model/arrange.js';
import { normalizeSelection } from '../../src/canvas/studio/model/selection.js';
import { snapBounds, snapTargets } from '../../src/canvas/studio/model/snap.js';
import { HANDLES, resizeBox, rotationFor } from '../../src/canvas/studio/model/transform.js';
import {
  fit as fitView,
  rulerStep,
  toScreen,
  toWorld,
  zoomAt,
} from '../../src/canvas/studio/model/view.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import type { Command } from '../../src/design/commands/types.js';
import { apply } from '../../src/design/geometry.js';
import type { DesignDocument } from '../../src/design/types.js';
import { design, fakeMeasure, random, type Spec } from './canvas-layout-support.js';

const layoutOf = (doc: DesignDocument) => resolveLayout(doc, fakeMeasure);
const run = (doc: DesignDocument, commands: Command[]) => {
  const result = applyCommands(doc, commands);
  if (!result.ok) throw new Error(result.message);
  return result.document;
};
const picture = (layout: ResolvedLayout, ids: string[]) =>
  ids.map((id) => {
    const node = layout.nodes.get(id);
    if (!node) throw new Error(`no ${id}`);
    return [...node.matrix, node.width, node.height].map((v) => Math.round(v * 100) / 100);
  });
const bounds = (doc: DesignDocument, id: string) => layoutOf(doc).nodes.get(id)?.bounds;

const three = () =>
  design({
    id: 'f',
    width: 400,
    height: 300,
    kids: [
      { id: 'a', x: 10, y: 20, width: 20, height: 20 },
      { id: 'b', x: 50, y: 90, width: 40, height: 10, rotation: 90 },
      { id: 'c', x: 300, y: 40, width: 30, height: 30 },
    ],
  });

describe('moving and arranging layers', () => {
  it('moves by a canvas distance inside a rotated parent', () => {
    const doc = design({
      id: 'f',
      width: 100,
      height: 100,
      rotation: 90,
      kids: [{ id: 'a', x: 10, y: 10 }],
    });
    const layout = layoutOf(doc);
    const before = bounds(doc, 'a');
    const result = moveCommands(doc, layout, [['a', { x: 7, y: 3 }]], fakeMeasure);
    if (!result.ok) throw new Error(result.message);
    const after = bounds(run(doc, result.commands), 'a');
    expect(after?.x).toBeCloseTo((before?.x ?? 0) + 7);
    expect(after?.y).toBeCloseTo((before?.y ?? 0) + 3);
  });

  it('refuses to move a layer that auto layout places', () => {
    const doc = design({ id: 'f', layout: { mode: 'row' }, width: 100, kids: [{ id: 'a' }] });
    const result = moveCommands(doc, layoutOf(doc), [['a', { x: 5, y: 0 }]], fakeMeasure);
    expect(result).toEqual({ ok: false, message: 'inFlow' });
  });

  it('refuses the whole batch when one layer is geometry locked', () => {
    const doc = design({ id: 'a' }, { id: 'b', locks: { geometry: true } });
    const moves = [
      ['a', { x: 5, y: 0 }],
      ['b', { x: 5, y: 0 }],
    ] as const;
    expect(moveCommands(doc, layoutOf(doc), moves, fakeMeasure).ok).toBe(false);
  });

  it.each([
    ['left', 'x', 0],
    ['centre', 'x', 0.5],
    ['right', 'x', 1],
    ['top', 'y', 0],
    ['middle', 'y', 0.5],
    ['bottom', 'y', 1],
  ] as const)('aligns %s edges of rotated and plain layers', (edge, axis, f) => {
    const doc = three();
    const result = alignCommands(doc, layoutOf(doc), ['a', 'b', 'c'], edge, fakeMeasure);
    if (!result.ok) throw new Error(result.message);
    const next = run(doc, result.commands);
    const size = axis === 'x' ? 'width' : 'height';
    const lines = ['a', 'b', 'c'].map((id) => {
      const box = bounds(next, id);
      return (box?.[axis] ?? 0) + (box?.[size] ?? 0) * f;
    });
    expect(lines[1]).toBeCloseTo(lines[0] as number, 2);
    expect(lines[2]).toBeCloseTo(lines[0] as number, 2);
  });

  it('aligns a single layer to its parent', () => {
    const doc = three();
    const result = alignCommands(doc, layoutOf(doc), ['a'], 'right', fakeMeasure);
    if (!result.ok) throw new Error(result.message);
    expect(run(doc, result.commands).nodes.a?.x).toBe(380);
  });

  it('distributes three layers with equal gaps and keeps the outer two', () => {
    const doc = three();
    const result = distributeCommands(doc, layoutOf(doc), ['c', 'a', 'b'], 'x', fakeMeasure);
    if (!result.ok) throw new Error(result.message);
    const next = run(doc, result.commands);
    const [a, b, c] = ['a', 'b', 'c'].map((id) => bounds(next, id) as { x: number; width: number });
    expect(a?.x).toBe(10);
    expect(c?.x).toBeCloseTo(300);
    expect((b?.x ?? 0) - ((a?.x ?? 0) + (a?.width ?? 0))).toBeCloseTo(
      (c?.x ?? 0) - ((b?.x ?? 0) + (b?.width ?? 0)),
      2,
    );
    expect(distributeCommands(doc, layoutOf(doc), ['a', 'b'], 'x', fakeMeasure).ok).toBe(false);
  });

  it('restacks several layers keeping their order', () => {
    const doc = design({ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' });
    const order = (how: 'front' | 'forward' | 'backward' | 'back', ids: string[]) => {
      const result = restackCommands(doc, ids, how);
      if (!result.ok) throw new Error(result.message);
      return run(doc, result.commands).children.join('');
    };
    expect(order('front', ['a', 'c'])).toBe('bdac');
    expect(order('back', ['b', 'd'])).toBe('bdac');
    expect(order('forward', ['a', 'b'])).toBe('cabd');
    expect(order('backward', ['c', 'd'])).toBe('acdb');
    expect(order('forward', ['d'])).toBe('abcd');
    expect(order('backward', ['a'])).toBe('abcd');
  });
});

describe('grouping', () => {
  it('keeps every layer in place through group, turn and ungroup', () => {
    const { next } = random(7);
    for (let round = 0; round < 25; round += 1) {
      const kid = (id: string): Spec => ({
        id,
        x: Math.round(next() * 400 - 200),
        y: Math.round(next() * 400 - 200),
        width: 10 + Math.round(next() * 80),
        height: 10 + Math.round(next() * 80),
        rotation: Math.round(next() * 360),
        flipX: next() < 0.3,
        flipY: next() < 0.3,
      });
      const doc = design({
        id: 'f',
        x: -50,
        y: 30,
        width: 500,
        height: 500,
        kids: [kid('a'), kid('b')],
      });
      const before = picture(layoutOf(doc), ['a', 'b']);
      const grouped = groupCommands(doc, layoutOf(doc), ['a', 'b'], fakeMeasure);
      if (!grouped.ok || !grouped.id) throw new Error('group refused');
      const inGroup = run(doc, grouped.commands);
      expect(picture(layoutOf(inGroup), ['a', 'b'])).toEqual(before);

      // Turn and mirror the group, then dissolve it.
      const turned = run(inGroup, [
        {
          type: 'set',
          id: grouped.id,
          props: { rotation: Math.round(next() * 360), flipX: next() < 0.5 },
        },
      ]);
      const shown = picture(layoutOf(turned), ['a', 'b']);
      const apart = ungroupCommands(turned, layoutOf(turned), grouped.id, fakeMeasure);
      if (!apart.ok) throw new Error(apart.message);
      const flat = run(turned, apart.commands);
      expect(flat.nodes[grouped.id]).toBeUndefined();
      const after = picture(layoutOf(flat), ['a', 'b']);
      for (const [i, row] of after.entries())
        for (const [j, value] of row.entries()) expect(value).toBeCloseTo(shown[i]?.[j] ?? 0, 1);
    }
  });

  it('refuses layers of different parents and layers in a flow', () => {
    const doc = design(
      { id: 'f', width: 100, layout: { mode: 'row' }, kids: [{ id: 'a' }, { id: 'b' }] },
      { id: 'c' },
    );
    const layout = layoutOf(doc);
    expect(groupCommands(doc, layout, ['a', 'c'], fakeMeasure)).toEqual({
      ok: false,
      message: 'differentParents',
    });
    expect(groupCommands(doc, layout, ['a', 'b'], fakeMeasure)).toEqual({
      ok: false,
      message: 'inFlow',
    });
  });
});

describe('detaching several layers from their auto layout', () => {
  it('keeps the picture where one by one would move siblings', () => {
    const doc = design({
      id: 'f',
      layout: { mode: 'row', gap: 10, padding: 4 },
      layoutItem: { width: 'hug', height: 'hug' },
      kids: [
        { id: 'a', width: 20, height: 20 },
        { id: 'b', width: 30, height: 40 },
        { id: 'c', width: 10, height: 10 },
      ],
    });
    const before = picture(layoutOf(doc), ['f', 'a', 'b', 'c']);
    const result = detachManyCommands(doc, layoutOf(doc), ['a', 'b'], fakeMeasure);
    if (!result.ok) throw new Error(result.message);
    const next = run(doc, result.commands);
    // `c` moves up into the space: only the layers that left, and the frame, stay.
    expect(picture(layoutOf(next), ['f', 'a', 'b'])).toEqual(before.slice(0, 3));
    expect(next.nodes.a?.layoutItem?.absolute).toBe(true);
  });
});

describe('selection', () => {
  it('drops unknown layers, repeats and descendants of selected layers', () => {
    const doc = design({ id: 'f', kids: [{ id: 'a' }] }, { id: 'b' });
    expect(normalizeSelection(doc, ['a', 'f', 'f', 'b', 'gone'])).toEqual(['f', 'b']);
    expect(normalizeSelection(doc, ['a', 'b'])).toEqual(['a', 'b']);
  });
});

describe('view, snapping and handles', () => {
  it('keeps the point under the cursor while zooming', () => {
    const view = { zoom: 1, panX: 10, panY: -5 };
    const at = { x: 300, y: 200 };
    const world = toWorld(view, at);
    const zoomed = zoomAt(view, at, 4);
    expect(toScreen(zoomed, world).x).toBeCloseTo(at.x);
    expect(toScreen(zoomed, world).y).toBeCloseTo(at.y);
    expect(zoomAt(view, at, 1e9).zoom).toBe(64);
  });

  it('centres a box with negative coordinates', () => {
    const view = fitView({ x: -500, y: -300, width: 100, height: 100 }, 800, 600);
    expect(toScreen(view, { x: -450, y: -250 })).toEqual({ x: 400, y: 300 });
    expect(rulerStep(1)).toBe(100);
    expect(rulerStep(0.25)).toBe(500);
    expect(rulerStep(4)).toBe(20);
  });

  it('snaps the nearest edge or centre within the threshold only', () => {
    const targets = snapTargets([{ x: 100, y: 0, width: 50, height: 50 }], { x: [13], y: [] });
    const box = { x: 147, y: 200, width: 20, height: 20 };
    expect(snapBounds(box, targets, 6)).toMatchObject({ dx: 3, dy: 0, lines: { x: [150] } });
    expect(snapBounds(box, targets, 2).lines.x).toEqual([]);
    expect(snapBounds({ ...box, x: 15 }, targets, 6).dx).toBe(-2);
  });

  it('keeps the opposite corner still while resizing a rotated, mirrored box', () => {
    const box = { x: 10, y: 20, width: 100, height: 50, rotation: 30, flipX: true };
    const corner = (b: typeof box, x: number, y: number) => apply(boxMatrix(b), { x, y });
    const pointer = corner(box, 160, 90);
    const next = { ...box, ...resizeBox(box, HANDLES.se as never, pointer) };
    expect(next.width).toBeCloseTo(160, 2);
    expect(next.height).toBeCloseTo(90, 2);
    expect(corner(next, 0, 0).x).toBeCloseTo(corner(box, 0, 0).x, 2);
    expect(corner(next, 0, 0).y).toBeCloseTo(corner(box, 0, 0).y, 2);
    const square = resizeBox(box, HANDLES.se as never, pointer, { keepAspect: true });
    expect(square.width / square.height).toBeCloseTo(2, 3);
    const centred = resizeBox(box, HANDLES.se as never, pointer, { centred: true });
    expect(centred.x + centred.width / 2).toBeCloseTo(60, 2);
  });

  it('turns with the pointer and steps when asked', () => {
    const centre = { x: 0, y: 0 };
    expect(rotationFor(centre, { x: 1, y: 0 }, { x: 0, y: 1 }, 0)).toBe(90);
    expect(rotationFor(centre, { x: 1, y: 0 }, { x: -1, y: -0.01 }, 0)).toBeLessThan(0);
    expect(rotationFor(centre, { x: 1, y: 0 }, { x: 1, y: 0.3 }, 0, 15)).toBe(15);
  });
});

describe('a layout and the design it was resolved from', () => {
  it('no longer matches once a font of the design changes, and still does for a picture', () => {
    const doc = design({ id: 'a', locks: { geometry: true } });
    const asset = { mime: 'font/woff2', sha256: 'a'.repeat(64), size: 4, family: 'Own' };
    doc.assets = { f: asset };
    const layout = layoutOf(doc);
    const other = { ...doc, assets: { f: { ...asset, sha256: 'b'.repeat(64) } } };
    expect(layoutMatches(other, layout, 'a')).toBe(false);
    const picture = { mime: 'image/png', sha256: 'c'.repeat(64), size: 4 };
    expect(layoutMatches({ ...doc, assets: { f: asset, p: picture } }, layout, 'a')).toBe(true);
  });
});

it('keeps a flat box flat until its flat side is dragged open', () => {
  const box = { x: 0, y: 0, width: 100, height: 0 };
  const corner = (y: number) => resizeBox(box, HANDLES.se as never, { x: 120, y });
  expect(corner(0)).toMatchObject({ width: 120, height: 0 });
  expect(corner(30)).toMatchObject({ width: 120, height: 30 });
});
