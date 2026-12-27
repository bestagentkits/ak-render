import { describe, expect, it } from 'vitest';
import { hitTest } from '../../src/canvas/layout/index.js';
import { resolveScene } from '../../src/canvas/render/resolved.js';
import { pick } from '../../src/canvas/studio/model/pick.js';
import { sameTree } from '../../src/canvas/studio/model/redraw.js';
import { createFontRegistry } from '../../src/canvas/text/fonts.js';
import { vectorContains } from '../../src/canvas/vector/bounds-hit.js';
import {
  applyCommands,
  emptyDesign,
  parseDesign,
  serializeDesign,
} from '../../src/design/index.js';

function board() {
  const doc = emptyDesign('pick');
  const paint = { kind: 'solid' as const, color: '#884422' };
  doc.children = ['board', 'line'];
  const children: string[] = [];
  doc.nodes.board = {
    id: 'board',
    type: 'artboard',
    x: -40,
    y: -20,
    width: 210,
    height: 160,
    clip: true,
    children,
  };
  for (let i = 0; i < 30; i++) {
    const id = `shape-${i}`;
    children.push(id);
    doc.nodes[id] = {
      type: 'shape',
      shape: i % 2 ? 'ellipse' : 'rectangle',
      id,
      width: 45,
      height: 38,
      x: (i % 6) * 33,
      y: Math.floor(i / 6) * 30,
      rotation: i * 11,
      flipX: i % 3 === 0,
      flipY: i % 4 === 0,
      hidden: i % 7 === 0,
      ...(i % 5 === 0 ? { locks: { geometry: true as const } } : {}),
      fills: [paint],
      strokes: [{ paint, width: 8, align: 'outside' }],
    };
  }
  doc.nodes.line = {
    id: 'line',
    type: 'path',
    x: 240,
    y: 20,
    width: 30,
    height: 40,
    subpaths: [
      {
        closed: false,
        points: [
          { x: 0, y: 20 },
          { x: 80, y: 20 },
        ],
      },
    ],
    strokes: [{ paint, width: 20, cap: 'square' }],
  };
  return doc;
}

describe('Studio scene picking', () => {
  it('keeps clipping, depth, transformed shapes and locks identical to the exhaustive picker', () => {
    const doc = board();
    const scene = resolveScene(doc, createFontRegistry());
    const contains = vectorContains(doc);
    for (let i = 0; i < 640; i++) {
      const point = { x: -60 + ((i * 17) % 250), y: -40 + ((i * 59) % 200) };
      const options = {
        tolerance: i % 4,
        includeLocked: i % 5 === 0,
        ...(i % 3 === 0 ? {} : { scope: i % 3 === 1 ? null : 'board' }),
      };
      expect(pick(scene, point, options)).toEqual(
        hitTest(scene.layout, point, { ...options, contains }),
      );
    }
    expect(pick(scene, { x: 175, y: 100 })).toBeUndefined();
  });
  it.each([
    { name: 'no subpaths', width: 40, subpaths: [] },
    { name: 'no points', width: 40, subpaths: [{ closed: false, points: [] }] },
    {
      name: 'an overflowing scale',
      width: 1e-310,
      subpaths: [{ closed: true, points: [{ x: 0, y: 0 }] }],
    },
    { name: 'a single point', width: 40, subpaths: [{ closed: true, points: [{ x: 0, y: 0 }] }] },
  ])('keeps the index usable after reopening a path with $name', ({ subpaths, width }) => {
    const doc = emptyDesign('reopen');
    doc.children = ['path'];
    doc.nodes.path = {
      id: 'path',
      type: 'path',
      x: 0,
      y: 0,
      width,
      height: 40,
      layoutItem: { minWidth: 40 },
      subpaths,
    };
    // Thirteen entries force a branch in the index on the second query.
    for (let i = 1; i <= 12; i++) {
      const id = `box-${i}`;
      doc.children.push(id);
      doc.nodes[id] = {
        id,
        type: 'shape',
        shape: 'rectangle',
        x: i * 80,
        y: 0,
        width: 40,
        height: 40,
        fills: [{ kind: 'solid', color: '#252525' }],
      };
    }
    const opened = parseDesign(serializeDesign(doc));
    if (!opened.ok) throw new Error(opened.diagnostics[0]?.message);
    const scene = resolveScene(opened.document, createFontRegistry());
    for (const x of [90, 90, 90, 970, 60, 970]) {
      const point = { x, y: 10 };
      const direct = hitTest(scene.layout, point, { contains: vectorContains(opened.document) });
      expect(direct?.key).toBe(x === 60 ? undefined : x === 90 ? 'box-1' : 'box-12');
      expect(pick(scene, point)).toEqual(direct);
    }
  });

  it('finds a square cap beyond the path box and drops it on the next revision', () => {
    const doc = board();
    const old = resolveScene(doc, createFontRegistry());
    const point = { x: 328, y: 48 };
    expect(pick(old, point)?.key).toBe('line');
    expect(pick(old, point)?.key).toBe('line');
    const moved = applyCommands(doc, [{ type: 'set', id: 'line', props: { x: 400 } }]);
    if (!moved.ok) throw new Error(moved.message);
    const next = resolveScene(moved.document, createFontRegistry());
    expect(pick(next, point)).toBeUndefined();
    expect(pick(next, { x: 488, y: 48 })?.key).toBe('line');
    expect(pick(old, point)?.key).toBe('line');
  });
  it('reuses only shared trees with no external dependencies', () => {
    const doc = board();
    const moved = applyCommands(doc, [{ type: 'set', id: 'shape-2', props: { x: 40 } }]);
    if (!moved.ok) throw new Error(moved.message);
    expect(sameTree(doc, moved.document, 'line')).toBe(true);
    expect(sameTree(doc, moved.document, 'board')).toBe(false);
    expect(sameTree(undefined, doc, 'board')).toBe(false);
    for (const changes of [{ assets: {} }, { tokens: {} }, { mode: 'dark' }, { libraries: [] }]) {
      expect(sameTree(doc, { ...doc, ...changes }, 'board')).toBe(false);
    }
    doc.nodes['shape-1'] = {
      type: 'instance',
      id: 'shape-1',
      component: 'master',
      x: 0,
      y: 0,
      width: 100,
      height: 20,
    };
    expect(sameTree(doc, doc, 'board')).toBe(false);
  });
});
