/**
 * What every layout edit guarantees, over random designs with instances,
 * constraints, wrapping, rotation, groups and geometry locks.
 */
import { describe, expect, it } from 'vitest';
import {
  attachCommands,
  detachCommands,
  type EditResult,
  type ResolvedLayout,
  type ResolvedNode,
  reorderCommands,
  resetLayoutCommands,
  resizeCommands,
  resolveLayout,
} from '../../src/canvas/layout/index.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import { createDesignSession, serializeDesign, validateDesign } from '../../src/design/index.js';
import type { DesignDocument } from '../../src/design/types.js';
import { design, fakeMeasure, random, richDesign } from './canvas-layout-support.js';

const SEEDS = 600;
const resolve = (doc: DesignDocument) => resolveLayout(doc, fakeMeasure);
const BOX = ['x', 'y', 'width', 'height'] as const;

const show = (n: ResolvedNode) => BOX.map((f) => Math.round(n[f] * 100) / 100).join(',');
const same = (a: ResolvedNode, b: ResolvedNode) => BOX.every((f) => Math.abs(a[f] - b[f]) < 0.01);

/** Canvas placement inside the top-level layer. */
function place(layout: ResolvedLayout, node: ResolvedNode): number[] {
  let root = node;
  while (root.parent !== null) root = layout.nodes.get(root.parent) as ResolvedNode;
  const shift = root === node ? [0, 0] : [root.matrix[4], root.matrix[5]];
  const [a, b, c, d, e, f] = node.matrix;
  return [a, b, c, d, e - (shift[0] as number), f - (shift[1] as number), node.width, node.height];
}

const subtree = (layout: ResolvedLayout, key: string): string[] => [
  key,
  ...(layout.nodes.get(key)?.children ?? []).flatMap((c) => subtree(layout, c)),
];

/** Layers of the subtree not shown where they were, the target compared on the canvas. */
function moved(before: ResolvedLayout, after: ResolvedLayout, id: string): string[] {
  const out: string[] = [];
  for (const key of subtree(before, id)) {
    const was = before.nodes.get(key) as ResolvedNode;
    const is = after.nodes.get(key);
    if (!is) out.push(`${key} is gone`);
    else if (key === id) {
      const then = place(before, was);
      if (place(after, is).some((v, i) => Math.abs(v - (then[i] as number)) >= 0.011))
        out.push(
          `${key} ${place(before, was).map(Math.round)} -> ${place(after, is).map(Math.round)}`,
        );
    } else if (!same(was, is)) out.push(`${key} ${show(was)} -> ${show(is)}`);
  }
  return out;
}

interface Edit {
  name: string;
  id: string;
  doc: DesignDocument;
  before: ResolvedLayout;
  result: EditResult;
}

let refusedForLocks = 0;

/** Apply through a session, check the guarantees that hold for every edit, and undo. */
function apply(edit: Edit, failures: string[]): DesignDocument | undefined {
  const { name, id, doc, before, result } = edit;
  if (!result.ok) {
    const code = result.diagnostics[0]?.code;
    if (code === 'LAYOUT_LOCKED') refusedForLocks += 1;
    if (code !== 'LAYOUT_LOCKED' && code !== 'LAYOUT_TARGET' && code !== 'LAYOUT_BOUNDS')
      failures.push(`${name}: refused with ${code}`);
    return undefined;
  }
  if (result.commands.length === 0) return doc;
  const session = createDesignSession(doc);
  const bytes = serializeDesign(session.document);
  const applied = session.apply(result.commands);
  if (!applied.ok) {
    failures.push(`${name}: ${applied.code} ${applied.message}`);
    return undefined;
  }
  const next = session.document;
  const errors = validateDesign(next).filter((d) => d.severity === 'error');
  if (errors.length > 0) failures.push(`${name}: invalid: ${errors[0]?.message}`);
  const after = resolve(next);
  for (const [key, was] of before.nodes) {
    if (key === id || !was.locks.has('geometry') || was.hidden) continue;
    const is = after.nodes.get(key);
    const then = place(before, was);
    if (!is || place(after, is).some((v, i) => Math.abs(v - (then[i] as number)) >= 0.011))
      failures.push(`${name}: moved the locked layer ${key}`);
  }
  session.undo();
  if (serializeDesign(session.document) !== bytes) failures.push(`${name}: undo differs`);
  return next;
}

/** Up to `count` layers of the document that the layout shows. */
function targets(doc: DesignDocument, layout: ResolvedLayout, seed: number, count: number) {
  const r = random(seed * 7919);
  const all = [...layout.nodes.values()].filter((n) => !n.key.includes('/') && doc.nodes[n.key]);
  return Array.from({ length: count }, () => r.pick(all));
}

function over(check: (seed: number, doc: DesignDocument, layout: ResolvedLayout) => void) {
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const doc = richDesign(seed);
    check(seed, doc, resolve(doc));
  }
}

describe('layout edits on random designs', { timeout: 120_000 }, () => {
  it('writes nothing for a move to where the layer already is', () => {
    const failures: string[] = [];
    over((seed, doc, layout) => {
      for (const node of targets(doc, layout, seed, 6)) {
        const { x, y, width, height } = node;
        const result = resizeCommands(doc, layout, node.key, { x, y, width, height }, fakeMeasure);
        if (result.ok && result.commands.length > 0) failures.push(`seed ${seed} ${node.key}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it('shows exactly the requested box after a move or resize', () => {
    const failures: string[] = [];
    let done = 0;
    over((seed, doc, layout) => {
      const r = random(seed + 1);
      for (const node of targets(doc, layout, seed, 3)) {
        const size = (axis: 'width' | 'height') =>
          Math.max(node.limits[axis].min, Math.min(node.limits[axis].max, r.int(5, 150)));
        const all = {
          x: r.int(-20, 200),
          y: r.int(-20, 200),
          width: size('width'),
          height: size('height'),
        };
        const fields = r.pick([['x', 'y'], ['width'], ['height'], [...BOX]] as const);
        const box = Object.fromEntries(fields.map((f) => [f, all[f]]));
        const name = `seed ${seed} ${node.key} ${JSON.stringify(box)}`;
        const result = resizeCommands(doc, layout, node.key, box, fakeMeasure);
        const next = apply({ name, id: node.key, doc, before: layout, result }, failures);
        if (!next) continue;
        const is = resolve(next).nodes.get(node.key) as ResolvedNode;
        for (const field of fields) {
          if (node.inFlow && (field === 'x' || field === 'y')) continue;
          if (Math.abs(is[field] - all[field]) >= 0.01)
            failures.push(`${name}: ${field} is ${is[field]}`);
        }
        done += 1;
      }
    });
    expect(failures).toEqual([]);
    expect(done).toBeGreaterThan(SEEDS);
  });

  it('keeps the picture on detach, and on attach right after it', () => {
    const failures: string[] = [];
    let done = 0;
    over((seed, doc, layout) => {
      const flow = targets(doc, layout, seed, 12).filter((n) => n.inFlow);
      for (const node of flow.slice(0, 3)) {
        const id = node.key;
        const name = `seed ${seed} detach ${id}`;
        const result = detachCommands(doc, id, fakeMeasure);
        const next = apply({ name, id, doc, before: layout, result }, failures);
        if (!next || !result.ok) continue;
        const detached = resolve(next);
        // Layers of a component cannot be rewritten; a warning says so.
        const told = result.diagnostics.some((d) => d.message.includes('drawn by the component'));
        const off = moved(layout, detached, id).filter((line) => !(told && line.includes('/')));
        if (off.length > 0) failures.push(`${name}: ${off[0]}`);
        const back = attachCommands(next, id, fakeMeasure);
        const again = apply(
          { name: `${name} attach`, id, doc: next, before: detached, result: back },
          failures,
        );
        if (!again || !back.ok) continue;
        const attached = resolve(again);
        const inside = back.diagnostics.some((d) => d.message.includes('drawn by the component'));
        // Every layer is back where it was before the detach. Instances show a
        // layer of a component at their own size, from the committed one, so
        // for such a layer only the component itself is compared.
        let top = id;
        while (layout.nodes.get(top)?.parent) top = layout.nodes.get(top)?.parent as string;
        const shared = doc.nodes[top]?.type === 'component';
        const keys = shared ? subtree(layout, top) : [...layout.nodes.keys()];
        const drift = keys.filter((key) => {
          const is = attached.nodes.get(key) as ResolvedNode;
          return !same(layout.nodes.get(key) as ResolvedNode, is) && !(inside && key.includes('/'));
        });
        const sizes = drift.map((key) => {
          const is = attached.nodes.get(key) as ResolvedNode;
          return `${key} ${show(layout.nodes.get(key) as ResolvedNode)} -> ${show(is)}`;
        });
        if (drift.length > 0) failures.push(`${name} attach: ${sizes[0]}`);
        done += 1;
      }
    });
    expect(failures).toEqual([]);
    expect(done).toBeGreaterThan(SEEDS);
  });

  it('writes nothing for a drag onto a layer’s own centre', () => {
    const failures: string[] = [];
    over((seed, doc, layout) => {
      for (const node of layout.nodes.values()) {
        if (!node.inFlow || node.key.includes('/') || !doc.nodes[node.key]) continue;
        const own = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
        const result = reorderCommands(doc, layout, node.key, own, fakeMeasure);
        if (result.ok && result.commands.length > 0) failures.push(`seed ${seed} ${node.key}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it('never moves a locked layer by reordering or resetting, and undoes exactly', () => {
    const failures: string[] = [];
    over((seed, doc, layout) => {
      const r = random(seed + 2);
      for (const node of targets(doc, layout, seed, 4)) {
        const id = node.key;
        const point = { x: r.int(-20, 400), y: r.int(-20, 400) };
        const reorder = reorderCommands(doc, layout, id, point, fakeMeasure);
        apply(
          { name: `seed ${seed} reorder ${id}`, id, doc, before: layout, result: reorder },
          failures,
        );
        const reset = resetLayoutCommands(doc, id, fakeMeasure);
        apply(
          { name: `seed ${seed} reset ${id}`, id, doc, before: layout, result: reset },
          failures,
        );
      }
    });
    expect(failures).toEqual([]);
    expect(refusedForLocks).toBeGreaterThan(20);
  });

  it('refuses for locks exactly what checking the whole design refuses', () => {
    const failures: string[] = [];
    const seen = { allowed: 0, refused: 0 };
    over((seed) => {
      const r = random(seed + 3);
      const bare = richDesign(seed, false);
      // A second board, so that a lock can lie where an edit cannot reach it.
      bare.nodes.board = design({
        id: 'board',
        x: 900,
        width: 80,
        height: 40,
        kids: [{ id: 'mark' }],
      }).nodes.board as never;
      bare.nodes.mark = design({ id: 'mark' }).nodes.mark as never;
      bare.children.push('board');
      const free = resolve(bare);
      const doc = structuredClone(bare);
      const ids = Object.keys(doc.nodes);
      for (const locked of [r.pick(ids), ...(r.chance(0.3) ? ['mark'] : [])])
        (doc.nodes[locked] as { locks?: object }).locks = { geometry: true };
      const layout = resolve(doc);
      const shown = [...layout.nodes.values()].filter(
        (n) => doc.nodes[n.key] && !n.locks.has('geometry'),
      );
      if (shown.length === 0) return;
      const loose = shown.filter((n) => !n.inFlow);
      for (const node of [r.pick(shown), r.pick(shown), ...(loose.length ? [r.pick(loose)] : [])]) {
        const id = node.key;
        const box = r.pick([
          { x: r.int(-20, 200), y: r.int(-20, 200) },
          { width: r.int(5, 150) },
          { height: r.int(5, 150) },
        ]);
        const edits: Array<[string, (d: DesignDocument, l: ResolvedLayout) => EditResult]> = [
          [`resize ${JSON.stringify(box)}`, (d, l) => resizeCommands(d, l, id, box, fakeMeasure)],
          ['detach', (d) => detachCommands(d, id, fakeMeasure)],
          ['reset', (d) => resetLayoutCommands(d, id, fakeMeasure)],
        ];
        for (const [name, edit] of edits) {
          const plain = edit(bare, free);
          if (!plain.ok || plain.commands.length === 0) continue;
          const moved = applyCommands(bare, plain.commands);
          if (!moved.ok) continue;
          const after = resolve(moved.document);
          const disturbed = [...layout.nodes.values()].some((was) => {
            if (was.key === id || !was.locks.has('geometry')) return false;
            const is = after.nodes.get(was.key);
            if (!is) return true;
            if (was.hidden && is.hidden) return false;
            const then = place(layout, was);
            return place(after, is).some((v, i) => Math.abs(v - (then[i] as number)) >= 0.01);
          });
          const stored = applyCommands(doc, plain.commands);
          const expected = disturbed || (!stored.ok && stored.code === 'LOCKED');
          const got = edit(doc, layout);
          const refused = !got.ok && got.diagnostics[0]?.code === 'LAYOUT_LOCKED';
          if (refused !== expected)
            failures.push(`seed ${seed} ${id} ${name}: full ${expected}, edit ${refused}`);
          seen[refused ? 'refused' : 'allowed'] += 1;
        }
      }
    });
    expect(failures.slice(0, 20)).toEqual([]);
    expect(seen.refused).toBeGreaterThan(SEEDS / 10);
    expect(seen.allowed).toBeGreaterThan(SEEDS);
  });
});
