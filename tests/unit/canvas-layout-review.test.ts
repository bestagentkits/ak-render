/** Reproductions of defects in layout edits, wrapping columns and marquee selection. */
import { describe, expect, it } from 'vitest';
import {
  attachCommands,
  detachCommands,
  type EditResult,
  explainOverride,
  hitTest,
  layerCss,
  marqueeSelect,
  type ResolvedLayout,
  type ResolvedNode,
  reorderCommands,
  resetLayoutCommands,
  resizeCommands,
  resolveLayout,
} from '../../src/canvas/layout/index.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import { createDesignSession } from '../../src/design/index.js';
import { expandNode } from '../../src/design/resolve.js';
import type { DesignDocument } from '../../src/design/types.js';
import { design, fakeMeasure, random, type Spec } from './canvas-layout-support.js';

const resolve = (doc: DesignDocument) => resolveLayout(doc, fakeMeasure);

function run(doc: DesignDocument, result: EditResult): DesignDocument {
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const applied = applyCommands(doc, result.commands);
  if (!applied.ok) throw new Error(`${applied.code} ${applied.message}`);
  return applied.document;
}

const box = (doc: DesignDocument, key: string) => {
  const n = resolve(doc).nodes.get(key);
  if (!n) throw new Error(`no ${key}`);
  return [n.x, n.y, n.width, n.height];
};
const canvas = (doc: DesignDocument, key: string) => {
  const n = resolve(doc).nodes.get(key);
  if (!n) throw new Error(`no ${key}`);
  return [n.matrix[4], n.matrix[5], n.width, n.height];
};
const resize = (doc: DesignDocument, id: string, to: object) =>
  resizeCommands(doc, resolve(doc), id, to, fakeMeasure);

describe('reorder reads the real lines', () => {
  const wrap = (mode: 'row' | 'column', justify: string, align: string, sizes: number[]) =>
    design({
      id: 'w',
      width: mode === 'row' ? 100 : 300,
      height: mode === 'row' ? 300 : 100,
      layout: { mode, wrap: true, gap: 10, justify, align },
      kids: sizes.map((s, i) => ({
        id: `k${i}`,
        width: mode === 'row' ? s : 30,
        height: mode === 'row' ? 30 : s,
      })),
    });

  it('never moves a layer dragged to its own centre', () => {
    const moved: string[] = [];
    for (const mode of ['row', 'column'] as const)
      for (const justify of ['start', 'center', 'end', 'space-between'])
        for (const align of ['start', 'center', 'end', 'stretch'])
          for (const sizes of [
            [80, 70, 60],
            [60, 60, 60],
            [45, 45, 45, 20],
          ]) {
            const doc = wrap(mode, justify, align, sizes);
            const layout = resolve(doc);
            for (const node of layout.nodes.values()) {
              if (!node.inFlow) continue;
              const own = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
              const result = reorderCommands(doc, layout, node.key, own, fakeMeasure);
              if (result.ok && result.commands.length > 0)
                moved.push(`${mode} ${justify} ${align} ${sizes} ${node.key}`);
            }
          }
    expect(moved).toEqual([]);
  });

  it('drops onto another line', () => {
    const doc = wrap('row', 'start', 'start', [60, 60, 60]);
    const order = (point: { x: number; y: number }) =>
      (
        run(doc, reorderCommands(doc, resolve(doc), 'k0', point, fakeMeasure)).nodes.w as {
          children: string[];
        }
      ).children;
    expect(order({ x: 55, y: 55 })).toEqual(['k1', 'k0', 'k2']);
    expect(order({ x: 31, y: 89 })).toEqual(['k1', 'k2', 'k0']);
  });

  it('refuses a layout from before the layer moved elsewhere', () => {
    const doc = design(
      { id: 'root', width: 100, layout: { mode: 'row' }, kids: [{ id: 'a' }, { id: 'b' }] },
      { id: 'other', y: 50, kids: [] },
    );
    const stale = resolve(doc);
    const moved = applyCommands(doc, [{ type: 'move', id: 'a', parent: 'other' }]);
    if (!moved.ok) throw new Error(moved.message);
    expect(
      reorderCommands(moved.document, stale, 'a', { x: 200, y: 1 }, fakeMeasure),
    ).toMatchObject({ ok: false, diagnostics: [{ code: 'LAYOUT_TARGET' }] });
  });
});

describe('resize and move show the requested box', () => {
  const parented = (
    constraints: object,
    sizing: 'fill' | 'hug' | 'instance',
  ): [DesignDocument, string] => {
    const child: Spec = { id: 'a', x: 50, y: 5, width: 20, height: 10, constraints };
    if (sizing === 'instance')
      return [
        design(
          { id: 'c', type: 'component', width: 100, height: 40, kids: [child] },
          { id: 'i', type: 'instance', component: 'c', y: 60, width: 300, height: 80 },
        ),
        'a',
      ];
    return [
      design({
        id: 'root',
        width: 300,
        height: 50,
        layout: { mode: 'row' },
        kids: [
          sizing === 'fill'
            ? { id: 'f', width: 100, layoutItem: { width: 'fill' }, kids: [child] }
            : {
                id: 'f',
                width: 100,
                height: 40,
                layout: { mode: 'row' },
                layoutItem: { width: 'hug' },
                kids: [
                  { id: 'long', width: 260 },
                  { ...child, layoutItem: { absolute: true } },
                ],
              },
        ],
      }),
      'a',
    ];
  };

  it('for every constraint under a filled or hugging parent', () => {
    const wrong: string[] = [];
    for (const horizontal of ['left', 'right', 'left-right', 'center', 'scale'])
      for (const vertical of ['top', 'bottom', 'top-bottom', 'center', 'scale'])
        for (const sizing of ['fill', 'hug'] as const) {
          const [doc, id] = parented({ horizontal, vertical }, sizing);
          const at = `${horizontal}/${vertical} ${sizing}`;
          const [x, y, width, height] = box(doc, id) as [number, number, number, number];
          const same = resize(doc, id, { x, y, width, height });
          if (!same.ok || same.commands.length > 0) wrong.push(`${at} no-op writes`);
          for (const want of [
            { x: 100, y, width, height },
            { x, y, width: width + 7, height },
            { x, y, width, height: height + 3 },
            { x: 3, y: 4, width: 33, height: 12 },
          ]) {
            const got = box(run(doc, resize(doc, id, want)), id);
            const target = [want.x, want.y, want.width, want.height];
            if (got.some((v, i) => Math.abs(v - (target[i] as number)) > 0.01))
              wrong.push(`${at} ${target} -> ${got}`);
          }
        }
    expect(wrong).toEqual([]);
  });

  it('scales what a group holds and keeps the font size', () => {
    const doc = design({
      id: 'g',
      type: 'group',
      width: 80,
      height: 40,
      kids: [
        { id: 'k', x: 10, y: 4, width: 80, height: 20 },
        { id: 't', type: 'text', text: 'a', width: 20, height: 12, textStyle: { fontSize: 10 } },
      ],
    });
    const next = run(doc, resize(doc, 'g', { width: 160, height: 20 }));
    expect(next.nodes.k).toMatchObject({ x: 20, y: 2, width: 160, height: 10 });
    expect(next.nodes.t).toMatchObject({ width: 40, height: 6, textStyle: { fontSize: 10 } });
  });
});

describe('wrapping columns measure heights at the final width', () => {
  const doc = design({
    id: 'col',
    width: 300,
    height: 600,
    layout: { mode: 'column', wrap: true },
    kids: [
      { id: 'bar', width: 300, height: 10 },
      {
        id: 'card',
        width: 100,
        layout: { mode: 'row', wrap: true },
        layoutItem: { width: 'fill', height: 'hug' },
        kids: [1, 2, 3].map((i) => ({ id: `c${i}`, width: 40, height: 20 })),
      },
      {
        id: 'note',
        type: 'text',
        text: 'aaaa bbbb cccc dddd',
        width: 40,
        layoutItem: { width: 'fill', height: 'hug' },
      },
      { id: 'next', width: 10, height: 10 },
    ],
  });

  it('for a frame and for text', () => {
    expect(box(doc, 'card')).toEqual([0, 10, 300, 20]);
    expect(box(doc, 'note')).toEqual([0, 30, 300, 12]);
    expect(box(doc, 'next')).toEqual([0, 42, 10, 10]);
    expect(box(run(doc, detachCommands(doc, 'card', fakeMeasure)), 'card')).toEqual([
      0, 10, 300, 20,
    ]);
  });
});

describe('a wrapping column breaks at the height it is given', () => {
  const squares = ['a', 'b', 'c'].map((id) => ({ id, width: 40, height: 40 }));
  const wrapping = (item: object, row: object) =>
    design({
      id: 'row',
      width: 300,
      height: 100,
      layout: { mode: 'row', align: 'stretch' },
      ...row,
      kids: [
        {
          id: 'col',
          width: 200,
          height: 300,
          layout: { mode: 'column', wrap: true },
          layoutItem: item,
          kids: squares,
        },
      ],
    });
  const at = (doc: DesignDocument) => ['a', 'b', 'c'].map((k) => box(doc, k).slice(0, 2));
  const twoColumns = [
    [0, 0],
    [0, 40],
    [40, 0],
  ];

  it('when a row stretches it over hug', () => {
    const doc = wrapping({ height: 'hug' }, {});
    expect(box(doc, 'col')[3]).toBe(100);
    expect(at(doc)).toEqual(twoColumns);
    expect(layerCss(resolve(doc), 'col')?.style['flex-wrap']).toBe('wrap');
  });

  it('when a hugging row is held by its maximum', () => {
    const doc = wrapping({ height: 'hug' }, { layoutItem: { height: 'hug', maxHeight: 90 } });
    expect(box(doc, 'col')[3]).toBe(90);
    expect(at(doc)).toEqual(twoColumns);
  });

  it('when its minimum is above its maximum', () => {
    const doc = wrapping({ height: 'hug', minHeight: 93, maxHeight: 51 }, {});
    expect(box(doc, 'col')[3]).toBe(93);
    expect(at(doc)).toEqual(twoColumns);
  });
});

describe('a hugging wrapped column never wraps because of its own hug', () => {
  const label = (id: string, text: string, width?: 'fill') => ({
    id,
    type: 'text',
    text,
    width: 10,
    layoutItem: { height: 'hug', ...(width && { width }) },
  });
  const column = (align: string, width: 'fill' | undefined, item: object = {}) =>
    design({
      id: 'col',
      width: 200,
      layout: { mode: 'column', wrap: true, align },
      layoutItem: { height: 'hug', ...item },
      kids: [
        label('k0', 'abc abc ab ab a', width),
        { id: 'k1', width: 35, height: 30 },
        label('k2', 'abc a ab ab abc', width),
      ],
    });
  const oneLine = [
    [0, 0, 35, 24],
    [0, 24, 35, 30],
    [0, 54, 35, 24],
  ];

  it.each([
    ['stretched text', column('stretch', undefined)],
    ['filling text', column('start', 'fill')],
    ['a maximum above its content', column('stretch', undefined, { maxHeight: 100 })],
    ['a minimum above its content', column('stretch', undefined, { minHeight: 120 })],
  ])('with %s', (_, doc) => {
    expect(['k0', 'k1', 'k2'].map((k) => box(doc, k))).toEqual(oneLine);
    expect(box(doc, 'col')[3]).toBeGreaterThanOrEqual(78);
  });
});

describe('the lines of a hugging wrapped column', () => {
  const column = (seed: number) => {
    const r = random(seed);
    let count = 0;
    const node = (depth: number): Spec => {
      const id = `n${count++}`;
      if (depth < 2 && r.chance(0.25)) return wrapped(id, depth + 1);
      const fill = r.chance(0.2) ? { width: 'fill' } : {};
      if (r.chance(0.5)) return { id, width: r.int(5, 60), height: r.int(5, 60), layoutItem: fill };
      return {
        id,
        type: 'text',
        text: Array.from({ length: r.int(1, 8) }, () => 'abc'.slice(0, r.int(1, 3))).join(' '),
        width: 10,
        layoutItem: { height: 'hug', ...fill },
      };
    };
    const wrapped = (id: string, depth: number): Spec => ({
      id,
      width: r.int(40, 220),
      layout: {
        mode: 'column',
        wrap: true,
        gap: r.int(0, 8),
        padding: r.int(0, 6),
        align: r.pick(['start', 'center', 'end', 'stretch']),
      },
      layoutItem: {
        height: 'hug',
        ...(r.chance(0.3) && { minHeight: r.int(10, 200) }),
        ...(r.chance(0.3) && { maxHeight: r.int(60, 400) }),
      },
      kids: Array.from({ length: r.int(1, 5) }, () => node(depth)),
    });
    return design(wrapped('col', 0));
  };

  it('are the ones that gave its height', () => {
    const failures: string[] = [];
    let several = 0;
    for (let seed = 1; seed <= 1500; seed += 1) {
      const layout = resolve(column(seed));
      for (const col of layout.nodes.values()) {
        if (!col.layout?.wrap) continue;
        const kids = col.children.map((key) => layout.nodes.get(key) as ResolvedNode);
        const { padding, gap } = col.layout;
        const lines: number[] = [];
        for (const kid of kids)
          lines[kid.line as number] = (lines[kid.line as number] ?? -gap) + gap + kid.height;
        const { min, max } = col.limits.height;
        const longest = Math.max(...lines) + padding.top + padding.bottom;
        const hugged = Math.max(min, Math.min(max, longest));
        if (Math.abs(col.height - hugged) > 0.01)
          failures.push(`seed ${seed} ${col.key}: ${col.height} tall, lines need ${hugged}`);
        if (lines.length > 1) {
          several += 1;
          const all = kids.reduce((sum, kid) => sum + kid.height + gap, -gap);
          if (all + padding.top + padding.bottom <= Math.max(min, max) + 0.01)
            failures.push(`seed ${seed} ${col.key}: ${lines.length} lines though one fits`);
        }
      }
    }
    expect(failures.slice(0, 10)).toEqual([]);
    expect(several).toBeGreaterThan(50);
  });
});

describe('a bad top-level layer', () => {
  const chain = (of: string, depth: number): Spec =>
    depth === 0
      ? { id: `${of}end` }
      : { id: `${of}${depth}`, type: 'group', kids: [chain(of, depth - 1)] };

  it.each([126, 127, 128, 129])('agrees with the expansion at a chain of %i', (length) => {
    const doc = design(
      { id: 'c', type: 'component', kids: [chain('deep', length - 1)] },
      { id: 'i', type: 'instance', component: 'c' },
      chain('own', length),
    );
    // A second board reaching the same chain one level further down.
    doc.nodes.wrap = { ...doc.nodes.c, id: 'wrap', type: 'group', children: ['i'] } as never;
    doc.children = ['i', 'wrap', `own${length}`];
    const wanted = doc.children.filter((id) => expandNode(doc, id).ok);
    expect(resolve(doc).roots).toEqual(wanted);
  });

  // Never validated: two components that are made of instances of each other, or nine.
  it.each([
    [2, 400],
    [9, 8],
  ])('keeps a plain layer after loops of %i components', (count, each) => {
    const name = (n: number) => `loop${n % count}`;
    const components = Array.from({ length: count }, (_, n) => ({
      id: name(n),
      type: 'component',
      kids: Array.from({ length: count === 2 ? each : each * (count - 1) }, (_, i) => ({
        id: `${name(n)}i${i}`,
        type: 'instance',
        component: name(n + 1 + (i % (count - 1))),
      })),
    }));
    const doc = design(...components, { id: 'ok', width: 50, kids: [{ id: 'inside' }] });
    const tops = Array.from({ length: 8 }, (_, i) => `top${i}`);
    for (const top of tops)
      doc.nodes[top] = { id: top, type: 'instance', component: name(0) } as never;
    doc.children = [...tops, 'ok', name(0), name(1)];
    const layout = resolve(doc);
    expect(layout.roots).toContain('ok');
    expect(layout.nodes.has('inside')).toBe(true);
  });

  it('does not blank the ordinary ones after it', () => {
    const kids = (of: string) =>
      Array.from({ length: 20 }, (_, i) => ({ id: `${of}i${i}`, type: 'instance', component: of }));
    // Never validated: a chain past the depth limit and instances past the layer limit.
    const doc = design(
      { id: 'c0', type: 'component', kids: [{ id: 'leaf' }] },
      ...[1, 2, 3, 4].map((n) => ({ id: `c${n}`, type: 'component', kids: kids(`c${n - 1}`) })),
      chain('deep', 140),
      { id: 'ok', width: 50, kids: [{ id: 'inside' }] },
    );
    const bad = ['deep140'];
    for (let i = 0; i < 30; i += 1) {
      doc.nodes[`top${i}`] = { ...doc.nodes.c0i0, id: `top${i}`, component: 'c4' } as never;
      bad.push(`top${i}`);
    }
    doc.children = [...bad, 'ok'];
    const layout = resolve(doc);
    expect(layout.roots).toEqual(['ok']);
    expect(layout.nodes.has('inside')).toBe(true);
    expect(layout.diagnostics.map((d) => d.nodeId)).toEqual(bad);
  });
});

describe('a gesture layout older than the design', () => {
  const locked = (id: string) => {
    const done = applyCommands(board(), [{ type: 'setLocks', id, locks: { geometry: true } }]);
    if (!done.ok) throw new Error(done.message);
    return done.document;
  };
  const board = () =>
    design(
      {
        id: 'c',
        type: 'component',
        x: 900,
        width: 40,
        height: 20,
        layout: { mode: 'row' },
        layoutItem: { width: 'hug' },
        kids: [{ id: 'leaf', width: 40, height: 20 }],
      },
      {
        id: 'board',
        width: 400,
        height: 100,
        layout: { mode: 'row' },
        kids: [
          { id: 'i', type: 'instance', component: 'c', layoutItem: { width: 'hug' } },
          { id: 'lk', width: 40, height: 20 },
        ],
      },
      { id: 'other', y: 300, width: 400, height: 100, kids: [{ id: 'far', x: 100 }] },
    );

  it('does not hide a lock added on another artboard', () => {
    const stale = resolve(board());
    expect(resizeCommands(locked('lk'), stale, 'leaf', { width: 90 }, fakeMeasure)).toMatchObject({
      ok: false,
      diagnostics: [{ code: 'LAYOUT_LOCKED', nodeId: 'lk' }],
    });
  });

  it('does not refuse for a locked layer someone moved on another artboard', () => {
    const doc = locked('far');
    const stale = resolve(doc);
    const moved = structuredClone(doc);
    (moved.nodes.far as { x: number }).x = 200;
    expect(resizeCommands(moved, stale, 'leaf', { width: 90 }, fakeMeasure)).toMatchObject({
      ok: true,
    });
  });

  it('is taken when only the order of stored keys differs', () => {
    const doc = design({ id: 'root', width: 300, height: 100, kids: [{ id: 'k', x: 10 }] });
    const layout = resolve(doc);
    const node = doc.nodes.k as unknown as Record<string, unknown>;
    const reversed = Object.fromEntries(Object.entries(node).reverse());
    const other = { ...doc, nodes: { ...doc.nodes, k: reversed as never } };
    expect(resizeCommands(other, layout, 'k', { x: 80 }, fakeMeasure)).toMatchObject({ ok: true });
  });

  it('is taken again after the change to it is undone', () => {
    const doc = design({
      id: 'root',
      width: 300,
      height: 100,
      kids: [{ id: 'k', x: 10, width: 40, constraints: { horizontal: 'left' }, name: 'K' }],
    });
    const layout = resolve(doc);
    const session = createDesignSession(doc);
    const reset = resetLayoutCommands(session.document, 'k', fakeMeasure);
    if (!reset.ok) throw new Error('refused');
    expect(session.apply(reset.commands).ok).toBe(true);
    session.undo();
    const next = run(
      session.document,
      resizeCommands(session.document, layout, 'k', { x: 80 }, fakeMeasure),
    );
    expect(box(next, 'k')[0]).toBe(80);
  });
});

describe('a resize refuses a layout that is not of the document', () => {
  const doc = design({
    id: 'f',
    width: 300,
    height: 100,
    kids: [{ id: 'k', x: 250, width: 40, constraints: { horizontal: 'right' } }],
  });
  const refused = { ok: false, diagnostics: [{ code: 'LAYOUT_TARGET', nodeId: 'k' }] };

  it('after the parent or the layer changed', () => {
    const stale = resolve(doc);
    const narrower = run(doc, resize(doc, 'f', { width: 200 }));
    expect(resizeCommands(narrower, stale, 'k', { x: 100 }, fakeMeasure)).toMatchObject(refused);
    const moved = run(doc, resize(doc, 'k', { x: 10 }));
    expect(resizeCommands(moved, stale, 'k', { x: 250 }, fakeMeasure)).toMatchObject(refused);
  });

  it('but takes the pair a gesture starts with, copied or not', () => {
    const layout = resolve(doc);
    for (const same of [doc, structuredClone(doc)]) {
      const next = run(same, resizeCommands(same, layout, 'k', { x: 100 }, fakeMeasure));
      expect(box(next, 'k')[0]).toBe(100);
    }
  });
});

describe('a copied layout no longer says what it was resolved from', () => {
  const doc = design(
    {
      id: 'c',
      type: 'component',
      x: 900,
      width: 40,
      height: 20,
      layout: { mode: 'row' },
      layoutItem: { width: 'hug' },
      kids: [{ id: 'leaf', width: 40, height: 20 }],
    },
    {
      id: 'board',
      width: 400,
      height: 100,
      layout: { mode: 'row' },
      kids: [{ id: 'i', type: 'instance', component: 'c', layoutItem: { width: 'hug' } }],
    },
  );
  const padded = design({ id: 'f', width: 100, layout: { mode: 'row' }, kids: [{ id: 'k' }] });
  Object.assign(padded, { tokens: { space: { type: 'dimension', value: 0 } } });
  Object.assign(padded.nodes.f as object, {
    layout: { mode: 'row', padding: { token: 'space' } },
    layoutItem: { height: 'hug' },
  });
  const refused = (nodeId: string) => ({
    ok: false,
    diagnostics: [
      { code: 'LAYOUT_TARGET', nodeId, message: expect.stringContaining('resolveLayout returned') },
    ],
  });
  const wider = () => {
    const next = structuredClone(doc);
    (next.nodes.leaf as { width: number }).width = 90;
    return next;
  };
  const repadded = () => {
    const next = structuredClone(padded);
    Object.assign(next, { tokens: { space: { type: 'dimension', value: 10 } } });
    return next;
  };

  it.each([
    ['cloned', (l: ResolvedLayout) => structuredClone(l)],
    ['spread', (l: ResolvedLayout) => ({ ...l })],
  ])('so a %s one is refused after a component or a token change', (_, copy) => {
    const layout = copy(resolve(doc));
    expect(resizeCommands(wider(), layout, 'i', { width: 40 }, fakeMeasure)).toMatchObject(
      refused('i'),
    );
    expect(reorderCommands(wider(), layout, 'i', { x: 5, y: 5 }, fakeMeasure)).toMatchObject(
      refused('i'),
    );
    const tokens = copy(resolve(padded));
    expect(resizeCommands(repadded(), tokens, 'k', { height: 20 }, fakeMeasure)).toMatchObject(
      refused('k'),
    );
  });
});

describe('a reset', () => {
  it('returns a detached layer to the flow', () => {
    const doc = design({
      id: 'root',
      width: 300,
      height: 100,
      layout: { mode: 'row' },
      kids: [
        { id: 'a', width: 40 },
        { id: 'b', x: 200, y: 50, width: 40, layoutItem: { absolute: true } },
      ],
    });
    const next = run(doc, resetLayoutCommands(doc, 'b', fakeMeasure));
    expect(box(next, 'b').slice(0, 2)).toEqual([40, 0]);
  });
});

describe('detach keeps the picture', () => {
  it('for a stretched wrapping column that hugs', () => {
    const doc = design({
      id: 'row',
      width: 300,
      height: 30,
      layout: { mode: 'row', align: 'stretch' },
      kids: [
        {
          id: 'w',
          width: 33,
          height: 81,
          layout: { mode: 'column', wrap: true, gap: 9, padding: [8, 6, 10, 0] },
          layoutItem: { width: 'hug', height: 'hug' },
          kids: [
            { id: 'p', width: 120, height: 63 },
            { id: 'q', width: 104, height: 80 },
          ],
        },
      ],
    });
    const next = run(doc, detachCommands(doc, 'w', fakeMeasure));
    for (const key of ['w', 'p', 'q']) expect(box(next, key), key).toEqual(box(doc, key));
  });

  it('for constrained contents of a constrained container', () => {
    const doc = design({
      id: 'top',
      width: 300,
      height: 100,
      layout: { mode: 'row' },
      kids: [
        {
          id: 'col',
          width: 100,
          height: 100,
          layout: { mode: 'column', align: 'stretch' },
          layoutItem: { width: 'fill' },
          kids: [
            {
              id: 'card',
              width: 80,
              height: 30,
              constraints: { horizontal: 'left-right' },
              kids: [{ id: 'dot', x: 60, width: 10, constraints: { horizontal: 'right' } }],
            },
          ],
        },
      ],
    });
    const next = run(doc, detachCommands(doc, 'card', fakeMeasure));
    expect(canvas(next, 'dot')).toEqual(canvas(doc, 'dot'));
  });

  it('keeps hug on a paragraph that fills the width', () => {
    const doc = design({
      id: 'col',
      width: 200,
      height: 200,
      layout: { mode: 'column' },
      kids: [
        {
          id: 't',
          type: 'text',
          text: 'aaaa bbbb cccc dddd eeee ffff',
          width: 30,
          layoutItem: { width: 'fill', height: 'hug' },
        },
      ],
    });
    const result = detachCommands(doc, 't', fakeMeasure);
    expect(result).toMatchObject({ ok: true, diagnostics: [] });
    expect(run(doc, result).nodes.t?.layoutItem).toEqual({
      width: 'fill',
      height: 'hug',
      absolute: true,
    });
  });

  it.each([
    ['a stretch constraint', { horizontal: 'left-right' }, {}],
    ['a fill inside a hugging parent', { horizontal: 'left-right' }, { width: 'fill' }],
  ])('and reattaching leaves it unchanged with %s', (_, constraints, layoutItem) => {
    const doc = design({
      id: 'root',
      width: 300,
      height: 60,
      layout: { mode: 'row' },
      kids: [
        {
          id: 'f',
          width: 100,
          height: 40,
          layout: { mode: 'row' },
          layoutItem: { width: 'fill' },
          kids: [{ id: 'a', width: 250, height: 10, constraints, layoutItem }],
        },
      ],
    });
    const detached = run(doc, detachCommands(doc, 'a', fakeMeasure));
    expect(box(detached, 'a')).toEqual(box(doc, 'a'));
    const back = run(detached, attachCommands(detached, 'a', fakeMeasure));
    expect(box(back, 'a')).toEqual(box(doc, 'a'));
  });

  it('and reattaching leaves a hugging wrapped column around it unchanged', () => {
    // The column hugs as many lines as its stored height breaks into.
    const doc = design({
      id: 'r',
      width: 400,
      height: 200,
      layout: { mode: 'row', align: 'start' },
      kids: [
        {
          id: 'w',
          width: 40,
          height: 34,
          layout: { mode: 'column', wrap: true, align: 'stretch' },
          layoutItem: { width: 'hug', height: 'fill' },
          kids: [
            { id: 'a', width: 100, height: 13 },
            { id: 'b', width: 30, height: 30 },
            { id: 'c', width: 70, height: 20, layoutItem: { width: 'fill' } },
          ],
        },
        { id: 'next', width: 10, height: 10 },
      ],
    });
    const detached = run(doc, detachCommands(doc, 'c', fakeMeasure));
    expect(box(detached, 'c')).toEqual(box(doc, 'c'));
    const back = run(detached, attachCommands(detached, 'c', fakeMeasure));
    for (const key of ['w', 'a', 'b', 'c', 'next'])
      expect([key, ...box(back, key)]).toEqual([key, ...box(doc, key)]);
  });
});

describe('edits refuse to move a geometry-locked layer', () => {
  const doc = design({
    id: 'root',
    width: 400,
    height: 100,
    layout: { mode: 'row' },
    kids: [
      {
        id: 'group',
        layout: { mode: 'row' },
        layoutItem: { width: 'hug', height: 'hug' },
        kids: [
          { id: 'a', width: 40 },
          { id: 'b', width: 40 },
        ],
      },
      { id: 'locked', width: 30, locks: { geometry: true } },
    ],
  });
  const refused = { ok: false, diagnostics: [{ code: 'LAYOUT_LOCKED', nodeId: 'locked' }] };

  it('when a hugging neighbour changes size', () => {
    expect(detachCommands(doc, 'a', fakeMeasure)).toMatchObject(refused);
    expect(resize(doc, 'a', { width: 100 })).toMatchObject(refused);
  });

  it('when an anchored sibling inside a hugging parent follows it', () => {
    const badge = design({
      id: 'root',
      width: 400,
      height: 100,
      layout: { mode: 'row' },
      layoutItem: { width: 'hug' },
      kids: [
        { id: 'a', width: 40 },
        { id: 'b', width: 40 },
        {
          id: 'locked',
          x: 70,
          constraints: { horizontal: 'right' },
          layoutItem: { absolute: true },
          locks: { geometry: true },
        },
      ],
    });
    expect(detachCommands(badge, 'a', fakeMeasure)).toMatchObject(refused);
  });
});

describe('the lock check', () => {
  it('names the locked layer a command lock refuses for', () => {
    const doc = design({
      id: 'root',
      width: 400,
      height: 100,
      layout: { mode: 'row' },
      kids: [
        { id: 'locked', width: 40, locks: { geometry: true } },
        { id: 'a', width: 40 },
      ],
    });
    expect(resize(doc, 'a', { width: 80 })).toMatchObject({
      ok: false,
      diagnostics: [{ code: 'LAYOUT_LOCKED', nodeId: 'locked' }],
    });
  });

  /** An artboard with a text row and a detached layer, and another with a locked one. */
  const boards = (lock: 'mine' | 'theirs') => {
    const locks = { geometry: true };
    const label = (id: string) => ({
      id,
      type: 'text',
      text: 'one two',
      layoutItem: { width: 'hug', height: 'hug' },
    });
    return design(
      {
        id: 'mine',
        type: 'artboard',
        width: 400,
        height: 200,
        layout: { mode: 'row' },
        kids: [
          { ...label('t'), ...(lock === 'mine' ? { locks } : {}) },
          { id: 'bar', width: 100, height: 20, layout: { mode: 'row' }, kids: [{ id: 'a' }] },
          { id: 'free', x: 100, y: 100, layoutItem: { absolute: true } },
        ],
      },
      {
        id: 'theirs',
        type: 'artboard',
        x: 500,
        width: 400,
        height: 200,
        layout: { mode: 'row' },
        kids: [{ ...label('u'), ...(lock === 'theirs' ? { locks } : {}) }],
      },
    );
  };
  const measured = (doc: DesignDocument, id: string, to: object) => {
    const layout = resolve(doc);
    let calls = 0;
    const result = resizeCommands(doc, layout, id, to, (node, width) => {
      calls += 1;
      return fakeMeasure(node, width);
    });
    expect(result.ok).toBe(true);
    return calls;
  };

  it('resolves nothing for an edit no locked layer can feel', () => {
    expect(measured(boards('theirs'), 'a', { width: 60 })).toBe(0);
    expect(measured(boards('theirs'), 'free', { x: 5 })).toBe(0);
    expect(measured(boards('mine'), 'free', { x: 5 })).toBe(0);
  });

  it('resolves the result once, and not the start of the gesture, when one can', () => {
    let once = 0;
    resolveLayout({ ...boards('mine'), children: ['mine'] }, (node, width) => {
      once += 1;
      return fakeMeasure(node, width);
    });
    expect(once).toBeGreaterThan(0);
    expect(measured(boards('mine'), 'a', { width: 60 })).toBe(once);
  });
});

describe('marquee agrees with clicking', () => {
  const doc = design(
    { id: 'g', type: 'group', width: 10, height: 10, kids: [{ id: 'far', x: 100 }] },
    {
      id: 'art',
      type: 'artboard',
      y: 200,
      width: 100,
      height: 100,
      clip: true,
      kids: [{ id: 'out', x: 500 }],
    },
  );
  const layout = resolve(doc);

  it('counts what overflows a group and not what is clipped away', () => {
    expect(hitTest(layout, { x: 105, y: 5 }, { scope: null })?.key).toBe('g');
    expect(marqueeSelect(layout, { x: 95, y: 0, width: 40, height: 10 })).toEqual(['g']);
    const over = { x: 495, y: 195, width: 30, height: 30 };
    expect(marqueeSelect(layout, over, { scope: 'art' })).toEqual([]);
    expect(marqueeSelect(layout, over)).toEqual([]);
  });
});

describe('a stretch over hug is explained', () => {
  it('names the sizing it overrides', () => {
    const doc = design({
      id: 'col',
      width: 300,
      layout: { mode: 'column', align: 'stretch' },
      kids: [
        {
          id: 'button',
          layout: { mode: 'row' },
          layoutItem: { width: 'hug' },
          kids: [{ id: 'label', width: 40 }],
        },
      ],
    });
    expect(resolve(doc).nodes.get('button')?.overrides.map(explainOverride)).toEqual([
      'width is 300, not 10: its parent stretches it, which overrides hug; set it to fixed to keep its size',
    ]);
  });
});
