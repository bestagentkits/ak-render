import { describe, expect, it } from 'vitest';
import { apply } from '../../src/canvas/geometry/index.js';
import { hitTest, resolveLayout } from '../../src/canvas/layout/index.js';
import {
  convertToPathCommands,
  createPathCommands,
  editPathCommands,
  followBoxCommands,
  hitPathEditor,
  insertShapeCommands,
  layerPaint,
  setPathCommands,
  setStyleCommands,
  toPathPoint,
  transformCommands,
  unsupportedFeatures,
  type VectorEditResult,
  vectorContains,
  vectorSvg,
} from '../../src/canvas/vector/index.js';
import {
  applyCommands,
  createDesignSession,
  type DesignDocument,
  parseDesign,
  serializeDesign,
  validateDesign,
} from '../../src/design/index.js';
import { fakeMeasure } from './canvas-layout-support.js';

const paint = { kind: 'solid', color: '#000000' };
/** A path inside a turned group inside a mirrored, turned group. */
const nested = (): DesignDocument =>
  ({
    format: 'akdesign',
    version: 1,
    id: 'd',
    children: ['outer'],
    nodes: {
      outer: {
        id: 'outer',
        type: 'group',
        x: 100,
        y: 50,
        width: 300,
        height: 200,
        rotation: 25,
        flipX: true,
        children: ['inner'],
      },
      inner: {
        id: 'inner',
        type: 'group',
        x: 40,
        y: 30,
        width: 200,
        height: 120,
        rotation: -40,
        flipY: true,
        children: ['p'],
      },
      p: {
        id: 'p',
        type: 'path',
        x: 20,
        y: 10,
        width: 80,
        height: 60,
        rotation: 15,
        fills: [paint],
        subpaths: [
          {
            closed: true,
            points: [
              { x: 0, y: 0 },
              { x: 80, y: 0 },
              { x: 0, y: 60 },
            ],
          },
        ],
      },
    },
  }) as unknown as DesignDocument;
const layoutOf = (doc: DesignDocument) => resolveLayout(doc, fakeMeasure);
/** Canvas position of each anchor of `p`. */
const world = (doc: DesignDocument) => {
  const shown = layoutOf(doc).nodes.get('p') as any;
  return shown.node.subpaths[0].points.map((q: any) => apply(shown.matrix, q));
};
const close = (a: any, b: any) => {
  expect(a.x).toBeCloseTo(b.x, 2);
  expect(a.y).toBeCloseTo(b.y, 2);
};
const run = (doc: DesignDocument, result: VectorEditResult) => {
  if (!result.ok) throw new Error(result.message);
  const applied = applyCommands(doc, result.commands);
  if (!applied.ok) throw new Error(applied.message);
  return applied.document;
};

describe('editing under nested transforms', () => {
  it('moves only the dragged point, also when the box has to be refitted', () => {
    const doc = nested();
    const before = world(doc);
    const target = { x: before[1].x + 30, y: before[1].y - 17 };
    const to = toPathPoint(layoutOf(doc), 'p', target);
    const next = run(
      doc,
      editPathCommands(
        doc,
        'p',
        {
          kind: 'move-point',
          at: { subpath: 0, point: 1 },
          to: to as never,
        },
        layoutOf(doc),
      ),
    );
    const after = world(next);
    close(after[0], before[0]);
    close(after[1], target);
    close(after[2], before[2]);
    expect(validateDesign(next)).toEqual([]);
    expect(next.nodes.p?.width).not.toBe(80);
  });

  it('is one undo step and survives the native round trip', () => {
    const session = createDesignSession(nested());
    const start = serializeDesign(session.document);
    const added = editPathCommands(
      session.document,
      'p',
      {
        kind: 'add-point',
        at: { subpath: 0, segment: 1 },
        t: 0.5,
      },
      layoutOf(session.document),
    );
    if (!added.ok) throw new Error(added.message);
    expect(session.apply(added.commands).ok).toBe(true);
    const edited = serializeDesign(session.document);
    expect(edited).not.toBe(start);
    const parsed = parseDesign(edited);
    expect(parsed.ok && serializeDesign(parsed.document)).toBe(edited);
    session.undo();
    expect(serializeDesign(session.document)).toBe(start);
  });

  it('refits a box that grows up and to the left without moving the rest', () => {
    const doc = nested();
    const before = world(doc);
    const to = { x: -30, y: -20 };
    const target = apply((layoutOf(doc).nodes.get('p') as any).matrix, to);
    const next = run(
      doc,
      editPathCommands(
        doc,
        'p',
        { kind: 'move-point', at: { subpath: 0, point: 0 }, to },
        layoutOf(doc),
      ),
    );
    const after = world(next);
    close(after[0], target);
    close(after[1], before[1]);
    close(after[2], before[2]);
    expect(next.nodes.p).toMatchObject({ width: 110, height: 80 });
  });

  it('keeps the box of a locked geometry, and refuses locked content', () => {
    const doc = nested();
    const lock = (aspect: string) => {
      const next = structuredClone(doc) as any;
      next.nodes.p.locks = { [aspect]: true };
      return next as DesignDocument;
    };
    const edit = {
      kind: 'move-point',
      at: { subpath: 0, point: 1 },
      to: { x: 200, y: 0 },
    } as const;
    const content = lock('content');
    expect(editPathCommands(content, 'p', edit, layoutOf(content))).toMatchObject({
      ok: false,
      code: 'VECTOR_LOCKED',
    });
    const held = lock('geometry');
    const next = run(held, editPathCommands(held, 'p', edit, layoutOf(held)));
    expect(next.nodes.p).toMatchObject({ x: 20, width: 80 });
  });

  it('leaves the box of a layer shown at another size', () => {
    const doc = nested();
    const layout = layoutOf(doc);
    const shown = layout.nodes.get('p') as any;
    shown.width = 160;
    const result = setPathCommands(doc, 'p', (doc.nodes.p as any).subpaths, layout);
    expect(result).toMatchObject({ ok: true, notes: ['the layer box was left as it is'] });
  });
});

describe('hit testing', () => {
  it('picks the fill, not the empty corner of the box', () => {
    const doc = nested();
    const layout = layoutOf(doc);
    const shown = layout.nodes.get('p') as any;
    const hit = (local: { x: number; y: number }) =>
      hitTest(layout, apply(shown.matrix, local), { contains: vectorContains(doc) })?.leaf;
    expect(hit({ x: 10, y: 10 })).toBe('p');
    expect(hit({ x: 70, y: 50 })).not.toBe('p');
  });

  it('picks a stroke on its painted side', () => {
    const square = (align: string) => {
      const doc = run(
        { format: 'akdesign', version: 1, id: 'd', children: [], nodes: {} },
        insertShapeCommands(
          { format: 'akdesign', version: 1, id: 'd', children: [], nodes: {} },
          {
            id: 's',
            shape: 'rectangle',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            strokes: [{ paint: paint as never, width: 10, align: align as never }],
          },
        ),
      );
      const layout = layoutOf(doc);
      return (x: number) =>
        hitTest(layout, { x, y: 50 }, { contains: vectorContains(doc) })?.leaf === 's';
    };
    // At x: -8, -3, 3, 8, 50.
    const at = (align: string) => [-8, -3, 3, 8, 50].map(square(align));
    expect(at('center')).toEqual([false, true, true, false, false]);
    expect(at('inside')).toEqual([false, false, true, true, false]);
    expect(at('outside')).toEqual([true, true, false, false, false]);
  });

  it('finds handles of a selected point before anchors and segments', () => {
    const subpaths = [
      {
        closed: false,
        points: [
          { x: 0, y: 0, out: { x: 10, y: 0 } },
          { x: 50, y: 0 },
        ],
      },
    ];
    expect(hitPathEditor(subpaths, { x: 10, y: 1 }, 3, [{ subpath: 0, point: 0 }])).toMatchObject({
      part: 'out',
    });
    expect(hitPathEditor(subpaths, { x: 10, y: 1 }, 3)).toMatchObject({ part: 'segment' });
    expect(hitPathEditor(subpaths, { x: 49, y: 1 }, 3)).toMatchObject({ part: 'anchor', point: 1 });
  });
});

describe('commands', () => {
  const empty: DesignDocument = {
    format: 'akdesign',
    version: 1,
    id: 'd',
    children: [],
    nodes: {},
  };

  it('draws a path in parent space and converts a shape in place', () => {
    let doc = run(
      empty,
      createPathCommands(empty, {
        subpaths: [
          {
            closed: false,
            points: [
              { x: 30, y: 40 },
              { x: 90, y: 10 },
            ],
          },
        ],
      }),
    );
    expect(doc.nodes.path).toMatchObject({ x: 30, y: 10, width: 60, height: 30 });
    doc = run(
      doc,
      insertShapeCommands(doc, {
        id: 's',
        shape: 'star',
        x: 0,
        y: 0,
        width: 40,
        height: 40,
        index: 0,
      }),
    );
    const drawn = vectorSvg(
      doc,
      doc.nodes.s as never,
      { width: 40, height: 40 },
      { idPrefix: 'k' },
    );
    const next = run(doc, convertToPathCommands(doc, 's', layoutOf(doc)));
    expect(next.nodes.s?.type).toBe('path');
    expect(next.children).toEqual(doc.children);
    const d = (svg: typeof drawn) => /d="([^"]+)"/.exec(svg?.body ?? '')?.[1];
    expect(
      d(vectorSvg(next, next.nodes.s as never, { width: 40, height: 40 }, { idPrefix: 'k' })),
    ).toBe(d(drawn));
  });

  it('scales path points with a resize in the same batch', () => {
    const doc = nested();
    const next = run(
      doc,
      followBoxCommands(doc, [{ type: 'set', id: 'p', props: { width: 160 } }]),
    );
    expect((next.nodes.p as any).subpaths[0].points[1]).toEqual({ x: 160, y: 0 });
  });

  it('sets style and transform through the same commands', () => {
    let doc = nested();
    doc = run(
      doc,
      setStyleCommands(doc, 'p', {
        opacity: 0.5,
        shadows: [{ x: 2, y: 2, blur: 4, color: '#00000080' }] as never,
      }),
    );
    doc = run(doc, transformCommands(doc, 'p', { rotation: 90, flipX: true }));
    expect(doc.nodes.p).toMatchObject({ opacity: 0.5, rotation: 90, flipX: true });
    expect(layerPaint(doc, doc.nodes.p as never).shadows).toHaveLength(1);
    expect(setStyleCommands(doc, 'nobody', {})).toMatchObject({ ok: false, code: 'VECTOR_TARGET' });
    expect(setPathCommands(doc, 'outer/x', [], layoutOf(doc))).toMatchObject({ ok: false });
  });

  it('names masks and effects by layer id', () => {
    const doc = nested() as any;
    doc.nodes.p.mask = { id: 'm' };
    doc.nodes.inner.effects = [{}];
    expect(
      unsupportedFeatures(doc)
        .map((f) => f.nodeId)
        .sort(),
    ).toEqual(['inner', 'p']);
  });

  it('never writes unchecked strings into markup', () => {
    const doc = nested() as any;
    doc.nodes.p.strokes = [
      { paint: { kind: 'solid', color: '"><script>' }, width: 2 },
      { paint, width: 2, cap: '"><x', join: '"><y' },
    ];
    doc.nodes.p.fills = [{ kind: 'solid', color: 'url(https://example.invalid)' }];
    const svg = vectorSvg(doc, doc.nodes.p, doc.nodes.p, { idPrefix: '"><z' });
    expect(`${svg?.defs}${svg?.body}`).not.toMatch(/script|example|"><[xyz]/);
  });
});

describe('a path with no width or height of its own', () => {
  it('draws a point moved away from the line', () => {
    const doc: DesignDocument = {
      format: 'akdesign',
      version: 1,
      id: 'd',
      children: ['row'],
      nodes: {
        row: {
          id: 'row',
          type: 'frame',
          x: 0,
          y: 0,
          width: 300,
          height: 200,
          layout: { mode: 'row', gap: 0 },
          children: [],
        } as never,
      },
    };
    const ends = [
      { x: 10, y: 0 },
      { x: 10, y: 100 },
    ];
    const made = createPathCommands(doc, {
      subpaths: [{ closed: false, points: ends }],
      id: 'p',
      parent: 'row',
      strokes: [{ paint: paint as never, width: 2 }],
    });
    const first = run(doc, made);
    expect((layoutOf(first).nodes.get('p') as any).width).toBe(0);
    const move = {
      kind: 'move-point',
      at: { subpath: 0, point: 1 },
      to: { x: 80, y: 100 },
    } as const;
    const next = run(first, editPathCommands(first, 'p', move, layoutOf(first)));
    const node = next.nodes.p as never;
    const shown = layoutOf(next).nodes.get('p') as any;
    const drawn = vectorSvg(next, node, shown, { idPrefix: 'p' });
    expect(drawn?.body).toContain('L80 100');
    expect(vectorContains(next)(shown, { x: 40, y: 50 }, 1)).toBe(true);
  });
});
