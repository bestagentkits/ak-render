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
  nodeOutline,
  type Outline,
  PICTURE_SPREAD_LIMIT,
  pathBounds,
  SHADOW_SPREAD_LIMIT,
  unsupportedFeatures,
  type VectorEditResult,
  vectorContains,
  vectorSvg,
} from '../../src/canvas/vector/index.js';
import { parsePathData } from '../../src/canvas/vector/path-data.js';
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
  const resize = (from: DesignDocument, props: object) =>
    run(from, followBoxCommands(from, [{ type: 'set', id: 'p', props: props as never }]));
  const points = (doc: DesignDocument) => (doc.nodes.p as any).subpaths[0].points;
  const inner = [
    { x: 10, y: 10 },
    { x: 40, y: 40 },
  ];

  it('does not resize a drawing to nothing, which could not be told apart later', () => {
    const doc = design({ p: path('p', inner) });
    for (const props of [{ width: 0 }, { height: 0 }, { width: 0, height: 0 }]) {
      const result = followBoxCommands(doc, [{ type: 'set', id: 'p', props: props as never }]);
      expect(result).toMatchObject({ ok: false, code: 'VECTOR_BOUNDS' });
      expect((result as { message: string }).message).toContain('of zero');
    }
  });

  it('resizes a straight line across the axis it has no extent on', () => {
    const flat = [
      { x: 0, y: 10 },
      { x: 0, y: 40 },
    ];
    const doc = design({ p: path('p', flat) });
    const back = resize(resize(doc, { width: 0 }), { width: 100 });
    expect(points(back)).toEqual(flat);
  });

  it('collapses a path shown with no width when it was authored with one', () => {
    const doc = design({
      p: path('p', inner, { strokes: [{ paint: black, width: 2 }] }),
    });
    const shown = { ...(layoutOf(doc).nodes.get('p') as any), width: 0 };
    const outline = nodeOutline(doc, doc.nodes.p as never, shown) as Outline;
    expect(pathBounds(outline.subpaths)).toEqual({ x: 0, y: 10, width: 0, height: 30 });
    expect(vectorSvg(doc, doc.nodes.p as never, shown, { idPrefix: 'k' })?.body).toContain(
      'M0 10L0 40',
    );
    const contains = vectorContains(doc);
    expect(contains(shown, { x: 0, y: 25 }, 0)).toBe(true);
    expect(contains(shown, { x: 25, y: 25 }, 0)).toBe(false);
  });

  it('draws a path authored with no width as its points are', () => {
    const doc = design({
      p: path('p', inner, { width: 0, strokes: [{ paint: black, width: 2 }] }),
    });
    const shown = layoutOf(doc).nodes.get('p') as any;
    const outline = nodeOutline(doc, doc.nodes.p as never, shown) as Outline;
    expect(pathBounds(outline.subpaths)).toEqual({ x: 10, y: 10, width: 30, height: 30 });
    expect(vectorContains(doc)(shown, { x: 25, y: 25 }, 0)).toBe(true);
  });

  it('converts a layer shown at no size at its authored size', () => {
    const doc = design({
      f: {
        id: 'f',
        type: 'frame',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        layout: { mode: 'row' },
        children: ['wide', 's'],
      },
      wide: { id: 'wide', type: 'shape', shape: 'rectangle', x: 0, y: 0, width: 100, height: 10 },
      s: {
        id: 's',
        type: 'shape',
        shape: 'ellipse',
        x: 0,
        y: 0,
        width: 50,
        height: 20,
        layoutItem: { width: 'fill' },
      },
    });
    const layout = layoutOf(doc);
    expect(layout.nodes.get('s')?.width).toBe(0);
    const next = run(doc, convertToPathCommands(doc, 's', layout));
    expect(pathBounds((next.nodes.s as any).subpaths)).toMatchObject({ width: 50, height: 20 });
  });
});

describe('joins with no turn', () => {
  const stroke = (width: number, more: object = {}) =>
    ({
      fills: [],
      strokes: [{ width, align: 'center', dash: [], cap: 'butt', join: 'miter', ...more }],
    }) as unknown as Pick<LayerPaint, 'fills' | 'strokes'>;
  const open = (d: string): Outline => ({
    fillRule: 'nonzero',
    subpaths: parsePathData(d, { points: 20, subpaths: 2 }).subpaths,
  });

  it.each(['miter', 'bevel'])('picks nothing far from a straight run, %s', (join) => {
    const line = open('M0 50L50 50L100 50');
    expect(hitOutline(line, stroke(4, { join }), { x: 50, y: -1000 })).toBe(false);
    expect(hitOutline(line, stroke(4, { join }), { x: 1000, y: 50 })).toBe(false);
  });

  it.each(['miter', 'bevel'])('adds nothing where a path turns back, %s', (join) => {
    const line = open('M0 50L100 50L40 50');
    expect(hitOutline(line, stroke(10, { join }), { x: 101, y: 50 })).toBe(false);
    expect(hitOutline(line, stroke(10, { join }), { x: 50, y: -1000 })).toBe(false);
    expect(hitOutline(line, stroke(10, { join: 'round' }), { x: 104, y: 50 })).toBe(true);
  });

  it.each([
    ['ellipse', { shape: 'ellipse' }],
    ['rounded rectangle', { shape: 'rectangle', radius: 20 }],
  ])('selects what lies under the middle of a %s ring', (_, shape) => {
    const doc = design(
      {
        under: {
          id: 'under',
          type: 'shape',
          shape: 'rectangle',
          x: 150,
          y: 150,
          width: 100,
          height: 100,
          fills: [black],
        },
        ring: {
          id: 'ring',
          type: 'shape',
          x: 0,
          y: 0,
          width: 400,
          height: 400,
          strokes: [{ paint: black, width: 4 }],
          ...shape,
        },
      },
      ['under', 'ring'],
    );
    const layout = layoutOf(doc);
    const contains = vectorContains(doc);
    for (const [x, y] of [
      [200, 200],
      [200, 160],
      [160, 200],
    ] as const)
      expect(hitTest(layout, { x, y }, { contains, tolerance: 4 })?.key).toBe('under');
    expect(contains(layout.nodes.get('ring') as never, { x: 20, y: 150 }, 0)).toBe(false);
  });
});

describe('strokes of tight curves', () => {
  const stroke = (width: number, join: string) =>
    ({
      fills: [],
      strokes: [{ width, align: 'center', dash: [], cap: 'butt', join }],
    }) as unknown as Pick<LayerPaint, 'fills' | 'strokes'>;
  const open = (d: string): Outline => ({
    fillRule: 'nonzero',
    subpaths: parsePathData(d, { points: 20, subpaths: 2 }).subpaths,
  });

  it.each(['miter', 'round'])('has no hole beside a sharp bend, %s', (join) => {
    const bend = open(
      'M36.72 50.68h34.7C65.84 26.18 82.45 44.65 54.43 65.73S12.27 74.67 57.66 43.13C66.97 59.8 51.83 84.94 22.78 28.62',
    );
    expect(hitOutline(bend, stroke(12.93, join), { x: 59.31, y: 42.25 })).toBe(true);
  });

  it('ends a butt cap square to the curve, not to a chord of it', () => {
    const curve = open('M4.9 93.49S88.7 11.56 60.74 16.22');
    expect(hitOutline(curve, stroke(21.78, 'miter'), { x: 55, y: 16.22 })).toBe(false);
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

  it('names a shadow spread past the limit', () => {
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
    expect(unsupportedFeatures(square(SHADOW_SPREAD_LIMIT))).toEqual([]);
    expect(unsupportedFeatures(square(-1e6))).toEqual([
      { nodeId: 's', what: `shadow spread above ${SHADOW_SPREAD_LIMIT}` },
    ]);
  });

  it('holds every layer drawn from its content to the limit for pictures', () => {
    const shadows = [{ x: 0, y: 0, blur: 0, spread: 300, color: '#000000' }];
    const box = { x: 0, y: 0, width: 10, height: 10, shadows };
    for (const type of ['group', 'artboard', 'component', 'instance', 'text'])
      expect(
        unsupportedFeatures({ nodes: { n: { id: 'n', type, ...box } } } as never),
        type,
      ).toContainEqual({ nodeId: 'n', what: `shadow spread above ${PICTURE_SPREAD_LIMIT}` });
  });

  it('says where a shrunk or inset shadow may show slits', () => {
    const slits =
      'shrunk or inset shadow may show slits where the outline crosses or overlaps itself';
    const ring = (points: [number, number][]) => ({
      closed: true,
      points: points.map(([x, y]) => ({ x, y })),
    });
    const bow = ring([
      [0, 0],
      [10, 10],
      [10, 0],
      [0, 10],
    ]);
    const square = ring([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const long = ring(Array.from({ length: 600 }, (_, i) => [i, i % 2]));
    const said = (subpaths: object[], spread: number, more: object = {}) =>
      unsupportedFeatures(
        design({
          p: {
            id: 'p',
            type: 'path',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            subpaths,
            fills: [black],
            shadows: [{ x: 0, y: 0, blur: 0, spread, color: '#000000' }],
            ...more,
          },
        }),
      ).some((entry) => entry.what === slits);
    expect(said([bow], -2)).toBe(true);
    expect(said([square, square], -2)).toBe(true);
    expect(said([long], -2)).toBe(true);
    expect(
      said([bow], 2, { shadows: [{ x: 0, y: 0, blur: 0, spread: 2, inset: true, color: '#000' }] }),
    ).toBe(true);
    expect(said([square], -2)).toBe(false);
    expect(said([bow], 2)).toBe(false);
    expect(said([bow], -2, { fillRule: 'evenodd' })).toBe(false);
    expect(said([bow], -2, { fills: [] })).toBe(false);
    for (const align of ['inside', 'outside'])
      expect(
        said([bow], -2, { fills: [], strokes: [{ paint: black, width: 4, align }] }),
        align,
      ).toBe(true);
    expect(said([bow], -2, { fills: [], strokes: [{ paint: black, width: 4 }] })).toBe(false);
    expect(
      said([{ ...bow, closed: false }], -2, {
        fills: [],
        strokes: [{ paint: black, width: 4, align: 'inside' }],
      }),
    ).toBe(false);
  });

  it('holds a frame with no paint of its own to the limit for pictures', () => {
    const frame = (more: object) =>
      design({
        f: {
          id: 'f',
          type: 'frame',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          children: [],
          shadows: [{ x: 0, y: 0, blur: 0, spread: PICTURE_SPREAD_LIMIT + 1, color: '#000000' }],
          ...more,
        },
      });
    expect(unsupportedFeatures(frame({ fills: [black] }))).toEqual([]);
    expect(unsupportedFeatures(frame({}))).toEqual([
      { nodeId: 'f', what: `shadow spread above ${PICTURE_SPREAD_LIMIT}` },
    ]);
  });

  it('names a picture spread past what one pass of its pixels draws', () => {
    const picture = (spread: number) =>
      design({
        i: {
          id: 'i',
          type: 'image',
          asset: 'a',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          shadows: [{ x: 0, y: 0, blur: 0, spread, color: '#000000' }],
        },
      });
    expect(unsupportedFeatures(picture(PICTURE_SPREAD_LIMIT))).toEqual([]);
    expect(unsupportedFeatures(picture(300))).toEqual([
      { nodeId: 'i', what: `shadow spread above ${PICTURE_SPREAD_LIMIT}` },
    ]);
  });

  it('draws the spread of a shape as geometry, never as a morphology', () => {
    for (const spread of [-300, -3, 3, 300, 1e6])
      for (const inset of [false, true]) {
        const doc = design({
          s: {
            id: 's',
            type: 'shape',
            shape: 'ellipse',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            fills: [black],
            strokes: [{ paint: black, width: 2 }],
            shadows: [{ x: 0, y: 0, blur: 4, spread, inset, color: '#000000' }],
          },
        });
        const svg = vectorSvg(
          doc,
          doc.nodes.s as never,
          { width: 10, height: 10 },
          { idPrefix: 'k' },
        );
        expect(`${svg?.defs}${svg?.body}`).not.toContain('feMorphology');
      }
  });

  it('looks into what an instance overrides', () => {
    const doc = design(
      {
        c: { id: 'c', type: 'component', x: 0, y: 0, width: 10, height: 10, children: ['t'] },
        t: { id: 't', type: 'shape', shape: 'rectangle', x: 0, y: 0, width: 10, height: 10 },
        i: {
          id: 'i',
          type: 'instance',
          component: 'c',
          x: 20,
          y: 0,
          width: 10,
          height: 10,
          overrides: {
            t: {
              fills: [{ ...black, blendMode: 'multiply' }],
              strokes: [{ paint: { kind: 'solid', color: { token: 'gone' } }, width: 1 }],
              mask: 'x',
            },
          },
        },
      },
      ['c', 'i'],
    );
    expect(unsupportedFeatures(doc)).toEqual(
      [
        'overrides.t.mask',
        'overrides.t.fills[0].blendMode',
        'overrides.t: token "gone" has no value',
      ].map((what) => ({ nodeId: 'i', what })),
    );
  });
});

describe('a layout of an earlier document', () => {
  const column = () =>
    design({
      f: {
        id: 'f',
        type: 'frame',
        x: 0,
        y: 0,
        width: 400,
        height: 200,
        layout: { mode: 'column' },
        children: ['s', 'p'],
      },
      s: {
        id: 's',
        type: 'shape',
        shape: 'ellipse',
        x: 0,
        y: 0,
        width: 100,
        height: 50,
        layoutItem: { width: 'fill' },
      },
      p: path('p', [
        { x: 0, y: 0 },
        { x: 100, y: 100 },
      ]),
    });

  it('is refused when only a parent changed', () => {
    const doc = column();
    const before = layoutOf(doc);
    const next = run(doc, {
      ok: true,
      commands: [{ type: 'set', id: 'f', props: { layout: { mode: 'row' } } }],
      notes: [],
    });
    expect(next.nodes.s).toBe(doc.nodes.s);
    expect(convertToPathCommands(next, 's', before)).toMatchObject({
      ok: false,
      code: 'VECTOR_INPUT',
    });
    const edit = {
      kind: 'move-point',
      at: { subpath: 0, point: 1 },
      to: { x: 60, y: 60 },
    } as const;
    expect(editPathCommands(next, 'p', edit, before)).toMatchObject({
      ok: false,
      code: 'VECTOR_INPUT',
    });
    expect(convertToPathCommands(next, 's', layoutOf(next)).ok).toBe(true);
  });
});
