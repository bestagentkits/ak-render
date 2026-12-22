import { describe, expect, it } from 'vitest';
import {
  attachCommands,
  detachCommands,
  type EditResult,
  reorderCommands,
  reorderTarget,
  resetLayoutCommands,
  resizeCommands,
  resolveLayout,
} from '../../src/canvas/layout/index.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import { createDesignSession } from '../../src/design/commands/session.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument } from '../../src/design/types.js';
import { validateDesign } from '../../src/design/validate.js';
import { design, fakeMeasure, random, randomDesign } from './canvas-layout-support.js';

const resolve = (doc: DesignDocument) => resolveLayout(doc, fakeMeasure);

function commandsOf(result: EditResult): Command[] {
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.commands;
}

function run(doc: DesignDocument, result: EditResult): DesignDocument {
  const applied = applyCommands(doc, commandsOf(result));
  if (!applied.ok) throw new Error(`${applied.code} ${applied.message}`);
  return applied.document;
}

const shown = (doc: DesignDocument, id: string) => {
  const node = resolve(doc).nodes.get(id);
  if (!node) throw new Error(`no ${id}`);
  return node;
};

/** World matrix and size of every layer, rounded to what counts as unchanged. */
function differences(a: DesignDocument, b: DesignDocument, ids: string[]): string[] {
  const one = resolve(a).nodes;
  const two = resolve(b).nodes;
  return ids.flatMap((id) => {
    const x = one.get(id);
    const y = two.get(id);
    if (!x || !y) return [`${id} missing`];
    const values = [...x.matrix, x.width, x.height];
    const others = [...y.matrix, y.width, y.height];
    return values.some((v, i) => Math.abs(v - (others[i] as number)) > 0.01)
      ? [`${id} ${values.map((v) => +v.toFixed(3))} -> ${others.map((v) => +v.toFixed(3))}`]
      : [];
  });
}

const subtree = (doc: DesignDocument, id: string): string[] => [
  id,
  ...((doc.nodes[id] as { children?: string[] }).children ?? []).flatMap((c) => subtree(doc, c)),
];

describe('detach and reattach', () => {
  it('keeps every detached layer and its contents where they were shown', () => {
    let checked = 0;
    const failures: string[] = [];
    for (let seed = 1; seed <= 300; seed += 1) {
      const doc = randomDesign(seed);
      const flow = [...resolve(doc).nodes.values()].filter((n) => n.inFlow);
      const r = random(seed);
      for (let k = 0; k < 3 && flow.length > 0; k += 1) {
        const target = r.pick(flow);
        const constraints = {
          horizontal: r.pick(['left', 'right', 'left-right', 'center', 'scale']),
          vertical: r.pick(['top', 'bottom', 'top-bottom', 'center', 'scale']),
        };
        const set = applyCommands(doc, [{ type: 'set', id: target.key, props: { constraints } }]);
        if (!set.ok) throw new Error(set.message);
        const detached = run(set.document, detachCommands(set.document, target.key, fakeMeasure));
        const moved = differences(set.document, detached, subtree(doc, target.key));
        if (moved.length > 0) failures.push(`seed ${seed} ${target.key}: ${moved[0]}`);
        checked += 1;
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThan(600);
  });

  it('does not drift over repeated cycles', () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= 120; seed += 1) {
      let doc = randomDesign(seed);
      const flow = [...resolve(doc).nodes.values()].filter((n) => n.inFlow);
      if (flow.length === 0) continue;
      const id = random(seed).pick(flow).key;
      const original = doc;
      let first: DesignDocument | undefined;
      for (let cycle = 0; cycle < 8; cycle += 1) {
        doc = run(doc, detachCommands(doc, id, fakeMeasure));
        doc = run(doc, attachCommands(doc, id, fakeMeasure));
        first ??= doc;
      }
      if (JSON.stringify(doc) !== JSON.stringify(first)) failures.push(`seed ${seed} drifts`);
      const moved = differences(original, doc, Object.keys(doc.nodes));
      if (moved.length > 0) failures.push(`seed ${seed} ${id}: ${moved[0]}`);
    }
    expect(failures).toEqual([]);
  });

  it('solves a right-anchored layer in a rotated parent that shrinks when it leaves', () => {
    const doc = design({
      id: 'box',
      x: 100,
      y: 50,
      rotation: 30,
      layout: { mode: 'row', gap: 10 },
      layoutItem: { width: 'hug', height: 'hug' },
      kids: [
        { id: 'a', width: 50, height: 20 },
        { id: 'b', width: 40, height: 30, constraints: { horizontal: 'right' } },
      ],
    });
    const detached = run(doc, detachCommands(doc, 'b', fakeMeasure));
    expect(shown(detached, 'box').width).toBe(50);
    expect(differences(doc, detached, ['b'])).toEqual([]);
  });

  it('is one undo step and respects the geometry lock', () => {
    const doc = design({
      id: 'box',
      width: 100,
      height: 40,
      layout: { mode: 'row' },
      kids: [{ id: 'a' }, { id: 'b', locks: { geometry: true } }],
    });
    for (const result of [
      detachCommands(doc, 'b', fakeMeasure),
      reorderCommands(doc, resolve(doc), 'b', { x: 0, y: 0 }, fakeMeasure),
      resizeCommands(doc, resolve(doc), 'b', { width: 50 }, fakeMeasure),
      resetLayoutCommands(doc, 'b', fakeMeasure),
    ])
      expect(result).toMatchObject({ ok: false, diagnostics: [{ code: 'LAYOUT_LOCKED' }] });
    // Taking a sibling out of the flow would move the locked layer.
    expect(detachCommands(doc, 'a', fakeMeasure)).toMatchObject({
      ok: false,
      diagnostics: [{ code: 'LAYOUT_LOCKED' }],
    });
  });

  it('is one undo step', () => {
    const doc = design({
      id: 'box',
      width: 100,
      height: 40,
      layout: { mode: 'row' },
      kids: [{ id: 'a' }, { id: 'b' }],
    });
    const session = createDesignSession(doc);
    expect(session.apply(commandsOf(detachCommands(doc, 'a', fakeMeasure))).ok).toBe(true);
    session.undo();
    expect(session.document).toEqual(doc);
  });

  it('refuses layers outside a flow and layers an instance draws', () => {
    const doc = design({ id: 'free', kids: [{ id: 'a' }] });
    expect(detachCommands(doc, 'a', fakeMeasure).ok).toBe(false);
    expect(detachCommands(doc, 'free/a', fakeMeasure).ok).toBe(false);
    expect(commandsOf(attachCommands(doc, 'a', fakeMeasure))).toEqual([]);
  });
});

describe('dragging in flow', () => {
  const row = design({
    id: 'row',
    width: 200,
    height: 40,
    layout: { mode: 'row', gap: 10 },
    kids: [
      { id: 'a', width: 40 },
      { id: 'hidden', hidden: true },
      { id: 'b', width: 40 },
      { id: 'c', width: 40 },
    ],
  });
  const order = (doc: DesignDocument) => (doc.nodes.row as { children: string[] }).children;

  it('reorders with one move command', () => {
    const layout = resolve(row);
    const toEnd = reorderCommands(row, layout, 'a', { x: 190, y: 5 }, fakeMeasure);
    expect(commandsOf(toEnd)).toHaveLength(1);
    expect(order(run(row, toEnd))).toEqual(['hidden', 'b', 'c', 'a']);
    expect(order(run(row, reorderCommands(row, layout, 'c', { x: 5, y: 5 }, fakeMeasure)))).toEqual(
      ['c', 'a', 'hidden', 'b'],
    );
    expect(commandsOf(reorderCommands(row, layout, 'b', { x: 70, y: 5 }, fakeMeasure))).toEqual([]);
    expect(reorderTarget(layout, 'a', { x: Number.NaN, y: 0 })).toBeUndefined();
  });

  it('reorders across the lines of a wrapping row and down a column', () => {
    const wrap = design({
      id: 'row',
      width: 100,
      height: 60,
      layout: { mode: 'row', gap: 10, wrap: true },
      kids: [
        { id: 'a', width: 40 },
        { id: 'b', width: 40 },
        { id: 'c', width: 40 },
      ],
    });
    const layout = resolve(wrap);
    expect(
      order(run(wrap, reorderCommands(wrap, layout, 'c', { x: 1, y: 2 }, fakeMeasure))),
    ).toEqual(['c', 'a', 'b']);
    expect(
      order(run(wrap, reorderCommands(wrap, layout, 'a', { x: 99, y: 25 }, fakeMeasure))),
    ).toEqual(['b', 'c', 'a']);
    const column = design({
      id: 'row',
      height: 100,
      layout: { mode: 'column' },
      kids: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    });
    expect(
      order(
        run(column, reorderCommands(column, resolve(column), 'a', { x: 0, y: 99 }, fakeMeasure)),
      ),
    ).toEqual(['b', 'c', 'a']);
  });
});

describe('resizing and reset', () => {
  const doc = design({
    id: 'frame',
    width: 200,
    height: 100,
    kids: [
      { id: 'end', x: 150, y: 10, width: 40, constraints: { horizontal: 'right' } },
      {
        id: 'wide',
        x: 10,
        width: 180,
        constraints: { horizontal: 'left-right' },
        kids: [{ id: 'mid', x: 85, width: 10, constraints: { horizontal: 'center' } }],
      },
      {
        id: 'auto',
        width: 100,
        height: 20,
        layout: { mode: 'row' },
        layoutItem: { width: 'hug' },
        kids: [{ id: 'flowed', width: 30 }],
      },
    ],
  });

  it('writes what constraints give, through nested frames, as one batch', () => {
    const result = resizeCommands(doc, resolve(doc), 'frame', { width: 300 }, fakeMeasure);
    const next = run(doc, result);
    expect(next.nodes.end).toMatchObject({ x: 250, width: 40 });
    expect(next.nodes.wide).toMatchObject({ x: 10, width: 280 });
    expect(next.nodes.mid).toMatchObject({ x: 135, width: 10 });
    expect(next.nodes.flowed).toEqual(doc.nodes.flowed);
    expect(validateDesign(next)).toEqual([]);
    // Resizing back restores the authored numbers exactly.
    expect(
      run(next, resizeCommands(next, resolve(next), 'frame', { width: 200 }, fakeMeasure)),
    ).toEqual(doc);
  });

  it('turns a resized hugging axis into a fixed one, and reset removes the override', () => {
    const next = run(doc, resizeCommands(doc, resolve(doc), 'auto', { width: 80 }, fakeMeasure));
    expect(next.nodes.auto?.layoutItem).toEqual({ width: 'fixed' });
    expect(shown(next, 'auto').width).toBe(80);
    const reset = run(next, resetLayoutCommands(next, 'auto', fakeMeasure));
    expect(reset.nodes.auto?.layoutItem).toBeUndefined();
    expect(commandsOf(resetLayoutCommands(reset, 'auto', fakeMeasure))).toEqual([]);
  });

  it('gives an instance back the size of its component', () => {
    const instance = design(
      { id: 'card', type: 'component', width: 80, height: 40 },
      { id: 'use', type: 'instance', component: 'card', x: 9, width: 300, height: 200 },
    );
    const next = run(instance, resetLayoutCommands(instance, 'use', fakeMeasure));
    expect(next.nodes.use).toMatchObject({ x: 9, width: 80, height: 40 });
  });

  it('refuses values past the coordinate limit and clamps negative sizes', () => {
    const layout = resolve(doc);
    expect(resizeCommands(doc, layout, 'end', { width: 1e12 }, fakeMeasure).ok).toBe(false);
    expect(resizeCommands(doc, layout, 'end', { x: Number.NaN }, fakeMeasure).ok).toBe(false);
    expect(
      run(doc, resizeCommands(doc, layout, 'end', { width: -5 }, fakeMeasure)).nodes.end?.width,
    ).toBe(0);
  });
});
