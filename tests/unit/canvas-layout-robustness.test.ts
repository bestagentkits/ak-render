import { describe, expect, it } from 'vitest';
import {
  boxFromMatrix,
  boxMatrix,
  invert,
  multiply,
  rotatedSize,
} from '../../src/canvas/geometry/index.js';
import { layerCss, resolveLayout } from '../../src/canvas/layout/index.js';
import type { DesignDocument } from '../../src/design/types.js';
import { design, fakeMeasure, random, randomDesign, type Spec } from './canvas-layout-support.js';

const allFinite = (doc: DesignDocument, measure = fakeMeasure) => {
  const layout = resolveLayout(doc, measure);
  for (const node of layout.nodes.values()) {
    for (const value of [node.x, node.y, node.width, node.height, ...node.matrix])
      expect(Number.isFinite(value)).toBe(true);
    expect(node.width).toBeGreaterThanOrEqual(0);
    expect(node.height).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(layerCss(layout, node.key))).not.toMatch(/NaN|Infinity/);
  }
  return layout;
};

describe('matrices', () => {
  it('invert and decompose a box placement', () => {
    const r = random(3);
    for (let i = 0; i < 500; i += 1) {
      const box = {
        x: r.int(-1000, 1000),
        y: r.int(-1000, 1000),
        width: r.int(0, 500),
        height: r.int(0, 500),
        rotation: r.int(-179, 180),
        flipX: r.chance(0.5),
        flipY: r.chance(0.5),
      };
      const m = boxMatrix(box);
      const identity = multiply(m, invert(m) as never);
      [1, 0, 0, 1, 0, 0].forEach((v, k) => {
        expect(identity[k]).toBeCloseTo(v, 8);
      });
      const back = boxFromMatrix(m, box);
      expect(back?.x).toBeCloseTo(box.x, 8);
      expect(back?.y).toBeCloseTo(box.y, 8);
      expect(Math.cos(((back?.rotation ?? 0) - box.rotation) * (Math.PI / 180))).toBeCloseTo(1, 8);
    }
    expect(invert([0, 0, 0, 0, 0, 0])).toBeUndefined();
    expect(boxFromMatrix([1, 0, 0, 1, 0, 0], { width: 1, height: 1, flipX: true })).toBeUndefined();
    expect(rotatedSize(40, 10, 270)).toEqual({ width: 10, height: 40 });
    expect(rotatedSize(40, 10, -180)).toEqual({ width: 40, height: 10 });
  });
});

describe('hostile and extreme input', () => {
  it('stays finite for numbers a validated file cannot hold', () => {
    const doc = design({
      id: 'root',
      x: Number.NaN,
      width: Number.POSITIVE_INFINITY,
      height: -50,
      rotation: Number.NaN,
      layout: { mode: 'row', gap: Number.NaN, padding: -4, wrap: true },
      layoutItem: { minWidth: Number.NaN, maxHeight: -1 },
      kids: [
        { id: 'a', width: 1e308, height: 1e308, layoutItem: { width: 'fill', minHeight: 1e308 } },
        { id: 'b', width: -1, x: Number.NEGATIVE_INFINITY, layoutItem: { absolute: true } },
      ],
    });
    expect(allFinite(doc).diagnostics.map((d) => d.code)).toContain('LAYOUT_TOKEN');
  });

  it('survives cycles, missing references and self instances', () => {
    const doc = design(
      { id: 'loop', kids: [{ id: 'in', kids: [] }] },
      { id: 'self', type: 'component', kids: [{ id: 'own', type: 'instance', component: 'self' }] },
      { id: 'lost', type: 'instance', component: 'nowhere' },
    );
    (doc.nodes.in as { children: string[] }).children.push('loop', 'missing', 'in');
    allFinite(doc);
    doc.tokens = { a: { type: 'number', value: { token: 'a' } } };
    (doc.nodes.loop as { layout?: unknown }).layout = { mode: 'row', gap: { token: 'a' } };
    allFinite(doc);
  });

  it('stops at the depth limit and caps diagnostics', () => {
    let deep: Spec = { id: 'n200' };
    for (let i = 199; i >= 0; i -= 1) deep = { id: `n${i}`, kids: [deep] };
    const layout = resolveLayout(design(deep), fakeMeasure);
    expect(layout.diagnostics).toMatchObject([{ code: 'LAYOUT_BOUNDS' }]);

    const noisy = design({
      id: 'root',
      kids: Array.from({ length: 150 }, (_, i) => ({ id: `f${i}`, layoutItem: { width: 'fill' } })),
    });
    const capped = resolveLayout(noisy, fakeMeasure);
    expect(capped.diagnostics).toHaveLength(100);
    expect(capped.droppedDiagnostics).toBe(50);
  });

  it('lays out 120 levels of rotated hugging containers without exponential work', () => {
    let deep: Spec = { id: 'leaf', type: 'text', text: 'a b', layoutItem: { width: 'hug' } };
    for (let i = 0; i < 120; i += 1)
      deep = {
        id: `d${i}`,
        rotation: 90,
        layout: { mode: i % 2 ? 'row' : 'column', wrap: i % 3 === 0 },
        layoutItem: { width: 'hug', height: 'hug' },
        kids: [deep],
      };
    let calls = 0;
    allFinite(design(deep), (node, max) => {
      calls += 1;
      return fakeMeasure(node, max);
    });
    expect(calls).toBeLessThan(10);
  });

  it('keeps the authored size when measuring fails', () => {
    const doc = design({
      id: 't',
      type: 'text',
      text: 'x',
      width: 33,
      height: 7,
      layoutItem: {
        width: 'hug',
        height: 'hug',
      },
    });
    for (const measure of [
      () => {
        throw new Error('no font');
      },
      () => ({ width: Number.NaN, height: -1 }),
    ]) {
      const layout = allFinite(doc, measure);
      expect(layout.nodes.get('t')).toMatchObject({ width: 33, height: 7 });
      expect(layout.diagnostics[0]?.code).toBe('LAYOUT_MEASURE');
    }
  });

  it('resolves random designs the same way every time', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const doc = randomDesign(seed);
      const first = allFinite(doc);
      expect(JSON.stringify([...resolveLayout(structuredClone(doc), fakeMeasure).nodes])).toBe(
        JSON.stringify([...first.nodes]),
      );
    }
  });
});
