/**
 * Picking, edits of layers the layout resizes, preserved fields and what is
 * reported as not drawn.
 */
import { describe, expect, it } from 'vitest';
import { hitTest, resolveLayout } from '../../src/canvas/layout/index.js';
import {
  convertToPathCommands,
  editPathCommands,
  followBoxCommands,
  hitOutline,
  type LayerPaint,
  type Outline,
  SHADOW_SPREAD_LIMIT,
  unsupportedFeatures,
  type VectorEditResult,
  vectorContains,
  vectorSvg,
} from '../../src/canvas/vector/index.js';
import { applyCommands, type DesignDocument } from '../../src/design/index.js';
import { fakeMeasure } from './canvas-layout-support.js';

const black = { kind: 'solid' as const, color: '#000000' };
const design = (nodes: Record<string, any>, children = [Object.keys(nodes)[0] as string]) =>
  ({ format: 'akdesign', version: 1, id: 'd', children, nodes }) as unknown as DesignDocument;
const layoutOf = (doc: DesignDocument) => resolveLayout(doc, fakeMeasure);
const run = (doc: DesignDocument, result: VectorEditResult) => {
  if (!result.ok) throw new Error(result.message);
  const applied = applyCommands(doc, result.commands);
  if (!applied.ok) throw new Error(applied.message);
  return applied.document;
};
const path = (id: string, points: any[], more: object = {}) => ({
  id,
  type: 'path',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  subpaths: [{ closed: false, points }],
  strokes: [{ paint: black, width: 2 }],
  ...more,
});

describe('picking cost', () => {
  it('answers a far pointer without looking at the curves', () => {
    const points = Array.from({ length: 20_000 }, (_, i) => {
      const x = i % 500;
      const y = (i * 7) % 300;
      return { x, y, in: { x: x - 40, y: 0 }, out: { x: x + 40, y: 300 } };
    });
    const ids = Array.from({ length: 10 }, (_, i) => `p${i}`);
    const doc = design(
      Object.fromEntries(ids.map((id) => [id, path(id, points, { width: 500, height: 300 })])),
      ids,
    );
    const layout = layoutOf(doc);
    const contains = vectorContains(doc);
    const started = process.cpuUsage().user;
    for (let i = 0; i < 5; i += 1)
      expect(hitTest(layout, { x: -500, y: -500 }, { contains })).toBeUndefined();
    // Five pointer moves; flattening would take seconds.
    expect((process.cpuUsage().user - started) / 1000).toBeLessThan(500);
  });
});

describe('strokes are picked where they are painted', () => {
  const corner: Outline = {
    fillRule: 'nonzero',
    subpaths: [
      {
        closed: false,
        points: [
          { x: 0, y: 100 },
          { x: 50, y: 0 },
          { x: 100, y: 100 },
        ],
      },
    ],
  };
  const stroke = (more: object) =>
    ({
      fills: [],
      strokes: [
        { paint: black, width: 20, align: 'center', dash: [], cap: 'butt', join: 'miter', ...more },
      ],
    }) as unknown as Pick<LayerPaint, 'fills' | 'strokes'>;

  it('includes the tip of a miter, and nothing past it for a bevel or a round join', () => {
    // The miter of this corner reaches 22.4 above it, a round join 10.
    const above = { x: 50, y: -18 };
    expect(hitOutline(corner, stroke({}), above)).toBe(true);
    expect(hitOutline(corner, stroke({ join: 'bevel' }), above)).toBe(false);
    expect(hitOutline(corner, stroke({ join: 'round' }), above)).toBe(false);
    expect(hitOutline(corner, stroke({ join: 'round' }), { x: 50, y: -9 })).toBe(true);
    expect(hitOutline(corner, stroke({}), { x: 50, y: -25 })).toBe(false);
  });

  it('ends a butt cap at the point and extends a square one', () => {
    const line: Outline = {
      fillRule: 'nonzero',
      subpaths: [
        {
          closed: false,
          points: [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
          ],
        },
      ],
    };
    const past = { x: 108, y: 8 };
    expect(hitOutline(line, stroke({}), past)).toBe(false);
    expect(hitOutline(line, stroke({}), { x: 105, y: 0 })).toBe(false);
    expect(hitOutline(line, stroke({ cap: 'round' }), { x: 108, y: 0 })).toBe(true);
    expect(hitOutline(line, stroke({ cap: 'round' }), past)).toBe(false);
    expect(hitOutline(line, stroke({ cap: 'square' }), past)).toBe(true);
  });

  it('reaches a miter tip through the layer picking too', () => {
    const doc = design({
      p: path(
        'p',
        [
          { x: 0, y: 100 },
          { x: 50, y: 0 },
          { x: 100, y: 100 },
        ],
        {
          strokes: [{ paint: black, width: 20 }],
        },
      ),
    });
    const resolved = layoutOf(doc).nodes.get('p') as never;
    expect(vectorContains(doc)(resolved, { x: 50, y: -18 }, 0)).toBe(true);
  });

  it('keeps to its tolerance on a very large curve', () => {
    const r = 50_000;
    const k = r * 0.5522847498;
    const round: Outline = {
      fillRule: 'nonzero',
      subpaths: [
        {
          closed: true,
          points: [
            { x: r, y: 0, in: { x: r - k, y: 0 }, out: { x: r + k, y: 0 } },
            { x: 2 * r, y: r, in: { x: 2 * r, y: r - k }, out: { x: 2 * r, y: r + k } },
            { x: r, y: 2 * r, in: { x: r + k, y: 2 * r }, out: { x: r - k, y: 2 * r } },
            { x: 0, y: r, in: { x: 0, y: r + k }, out: { x: 0, y: r - k } },
          ],
        },
      ],
    };
    const filled = { fills: [black], strokes: [] } as unknown as Pick<
      LayerPaint,
      'fills' | 'strokes'
    >;
    // A point of the exact curve that is not the end of any coarse chord.
    const t = 65 / 128;
    const at = (p0: number, p1: number, p2: number, p3: number) =>
      (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3;
    const on = { x: at(r, r + k, 2 * r, 2 * r), y: at(0, 0, r - k, r) };
    const inward = (d: number) => ({ x: on.x - d * Math.SQRT1_2, y: on.y + d * Math.SQRT1_2 });
    expect(hitOutline(round, filled, inward(0.5))).toBe(true);
    expect(hitOutline(round, filled, inward(-0.5))).toBe(false);
  });
});

describe('a layer the layout resizes', () => {
  const column = (child: object) =>
    design({
      f: {
        id: 'f',
        type: 'frame',
        x: 0,
        y: 0,
        width: 400,
        height: 200,
        layout: { mode: 'column' },
        children: ['s'],
      },
      s: { id: 's', x: 0, y: 0, width: 100, height: 100, layoutItem: { width: 'fill' }, ...child },
    });
  const drawn = (doc: DesignDocument) => {
    const shown = layoutOf(doc).nodes.get('s') as never as {
      node: never;
      width: number;
      height: number;
    };
    return vectorSvg(doc, doc.nodes.s as never, shown, { idPrefix: 'k' })?.body;
  };

  it('keeps its round corners when it becomes a path', () => {
    const doc = column({ type: 'shape', shape: 'rectangle', radius: 30, fills: [black] });
    const next = run(doc, convertToPathCommands(doc, 's', layoutOf(doc)));
    expect(next.nodes.s?.type).toBe('path');
    expect(drawn(next)).toBe(drawn(doc));
  });

  it('keeps its authored box when its points are edited', () => {
    const doc = column(
      path(
        's',
        [
          { x: 0, y: 0 },
          { x: 50, y: 100 },
          { x: 100, y: 0 },
        ],
        {
          layoutItem: { width: 'fill' },
        },
      ),
    );
    const edit = { kind: 'move-point', at: { subpath: 0, point: 2 }, to: { x: 60, y: 0 } } as const;
    const next = run(doc, editPathCommands(doc, 's', edit, layoutOf(doc)));
    expect(next.nodes.s).toMatchObject({ width: 100, height: 100 });
    expect((next.nodes.s as any).subpaths[0].points[1]).toEqual({ x: 50, y: 100 });
  });

  it('refuses a layout of another version of the document', () => {
    const doc = column({ type: 'shape', shape: 'ellipse' });
    const stale = layoutOf(structuredClone(doc));
    expect(convertToPathCommands(doc, 's', stale)).toMatchObject({
      ok: false,
      code: 'VECTOR_INPUT',
    });
  });
});

describe('fields this version does not know', () => {
  const handle = { x: 40, y: 100, lock: 1 };
  const start = () =>
    design({
      p: path('p', [
        { x: 0, y: 0 },
        { x: 50, y: 100, pressure: 0.5, in: handle },
        { x: 100, y: 0 },
      ]),
    });
  const kept = (doc: DesignDocument) =>
    (doc.nodes.p as any).subpaths[0].points.find((q: any) => q.pressure === 0.5)?.in?.lock;

  it.each([
    { kind: 'move-point', at: { subpath: 0, point: 0 }, to: { x: -10, y: -10 } },
    { kind: 'move-point', at: { subpath: 0, point: 1 }, to: { x: 55, y: 90 } },
    { kind: 'move-handle', at: { subpath: 0, point: 1 }, which: 'in', to: { x: 30, y: 90 } },
    { kind: 'add-point', at: { subpath: 0, segment: 0 }, t: 0.5 },
    { kind: 'point-kind', at: { subpath: 0, point: 1 }, to: 'smooth' },
  ] as const)('survive $kind on a handle', (edit) => {
    const doc = start();
    expect(kept(run(doc, editPathCommands(doc, 'p', edit, layoutOf(doc))))).toBe(1);
  });

  it('survive a resize', () => {
    const doc = start();
    const next = run(
      doc,
      followBoxCommands(doc, [{ type: 'set', id: 'p', props: { width: 200 } }]),
    );
    expect(kept(next)).toBe(1);
  });
});

describe('a size of zero', () => {
  it('does not lose the drawing', () => {
    const doc = design({
      p: path(
        'p',
        [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
        ],
        { width: 10, height: 10 },
      ),
    });
    const resize = (from: DesignDocument, width: number) =>
      run(from, followBoxCommands(from, [{ type: 'set', id: 'p', props: { width } }]));
    const back = resize(resize(doc, 0), 30);
    expect((back.nodes.p as any).subpaths[0].points).toEqual([
      { x: 0, y: 0 },
      { x: 30, y: 10 },
    ]);
  });
});

describe('what is not drawn', () => {
  it('names nested paint features and unknown layer types', () => {
    const doc = design(
      {
        s: {
          id: 's',
          type: 'shape',
          shape: 'rectangle',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          fills: [{ ...black, blendMode: 'multiply' }],
          strokes: [{ paint: { ...black, effects: [1] }, width: 1, effects: [1] }],
          shadows: [{ x: 0, y: 0, blur: 0, color: '#000000', blendMode: 'screen' }],
        },
        b: { id: 'b', type: 'boolean', x: 0, y: 0, width: 1, height: 1 },
      },
      ['s', 'b'],
    );
    expect(unsupportedFeatures(doc)).toEqual(
      [
        'fills[0].blendMode',
        'strokes[0].effects',
        'strokes[0].paint.effects',
        'shadows[0].blendMode',
      ]
        .map((what) => ({ nodeId: 's', what }))
        .concat({ nodeId: 'b', what: 'unknown layer type "boolean"' }),
    );
  });

  it('draws a large shadow spread in steps and names one past the limit', () => {
    const square = (spread: number) =>
      design({
        s: {
          id: 's',
          type: 'shape',
          shape: 'rectangle',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          fills: [black],
          shadows: [{ x: 0, y: 0, blur: 0, spread, color: '#000000' }],
        },
      });
    const radii = (spread: number) => {
      const doc = square(spread);
      const svg = vectorSvg(
        doc,
        doc.nodes.s as never,
        { width: 10, height: 10 },
        { idPrefix: 'k' },
      );
      return [...(svg?.defs ?? '').matchAll(/radius="([\d.]+)"/g)].map((m) => Number(m[1]));
    };
    expect(radii(300).every((r) => r <= 64)).toBe(true);
    expect(radii(300).reduce((a, b) => a + b)).toBeCloseTo(300, 2);
    expect(radii(-300).reduce((a, b) => a + b)).toBeCloseTo(300, 2);
    expect(radii(1e6).reduce((a, b) => a + b)).toBeCloseTo(SHADOW_SPREAD_LIMIT, 2);
    expect(unsupportedFeatures(square(SHADOW_SPREAD_LIMIT))).toEqual([]);
    expect(unsupportedFeatures(square(-1e6))).toEqual([
      { nodeId: 's', what: `shadow spread above ${SHADOW_SPREAD_LIMIT}` },
    ]);
  });
});
