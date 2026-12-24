/** A pinned copy draws what the design draws, and carries nothing the drawing does not need. */
import { describe, expect, it } from 'vitest';
import { assertSameDrawing } from '../../src/canvas/bridge/same-drawing.js';
import { extractSnapshot, parseSnapshot } from '../../src/canvas/bridge/snapshot.js';
import { resolveScene } from '../../src/canvas/render/resolved.js';
import { createFontRegistry, documentFonts } from '../../src/canvas/text/fonts.js';
import { nodeDecompressors } from '../../src/canvas/text/node-fonts.js';
import type { DesignDocument } from '../../src/design/index.js';
import { board, fontAsset, text } from './canvas-export-fixtures.js';

type Layer = Record<string, unknown> & { id: string };

/** Where every layer a reader can see sits, and the lines of its words. */
function picture(document: DesignDocument, frameId = 'board') {
  const fonts = documentFonts(document, nodeDecompressors).faces;
  const scene = resolveScene(document, createFontRegistry(fonts));
  const out: unknown[] = [];
  const walk = (key: string, depth: number) => {
    const item = scene.items.get(key);
    if (!item || item.node.hidden === true || item.node.opacity === 0) return;
    const { x, y, width, height } = item.shown;
    out.push([
      depth,
      // The frame's own place on the canvas is not part of the drawing.
      depth === 0 ? [width, height] : [x, y, width, height],
      item.text?.lines.map((line) => line.fragments.map((f) => [f.start, f.end])),
    ]);
    for (const child of item.shown.children) walk(child, depth + 1);
  };
  walk(frameId, 0);
  return out;
}

const pin = (source: DesignDocument) => extractSnapshot(source, 'board', nodeDecompressors);
const same = (source: DesignDocument) => {
  const { document, text: written } = pin(source);
  expect(picture(document)).toEqual(picture(source));
  return written;
};

const hug = { width: 'hug', height: 'hug' };
const words = (id: string, value: string, more: Record<string, unknown> = {}) =>
  text(id, value, { layoutItem: hug, ...more });
const square = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  type: 'shape',
  shape: 'rectangle',
  x: 0,
  y: 0,
  width: 20,
  height: 20,
  fills: [{ kind: 'solid', color: '#dc2626' }],
  ...more,
});

/** A row component of a label and a mark, used by two instances. */
const rows = (first: Record<string, unknown>, label: Record<string, unknown> = {}, wrap = false) =>
  board(
    [
      {
        id: 'one',
        type: 'instance',
        x: 10,
        y: 10,
        width: 300,
        height: 60,
        component: 'row',
        ...first,
      },
      { id: 'two', type: 'instance', x: 10, y: 100, width: 300, height: 60, component: 'row' },
      {
        id: 'row',
        type: 'component',
        x: 900,
        y: 0,
        width: 300,
        height: 60,
        layout: { mode: 'row', gap: 8, wrap },
        children: ['label', 'mark'],
      },
      words('label', 'label', label),
      wrap ? words('mark', 'Hi') : square('mark'),
    ],
    {},
    { width: 420, height: 200 },
  ) as DesignDocument;

/** `board` lists a component among the frame's layers; a definition sits beside it. */
const beside = (document: DesignDocument, ...ids: string[]): DesignDocument => {
  const frame = document.nodes.board as unknown as { children: string[] };
  return {
    ...document,
    children: [...document.children, ...ids],
    nodes: {
      ...document.nodes,
      board: { ...document.nodes.board, children: frame.children.filter((c) => !ids.includes(c)) },
    } as DesignDocument['nodes'],
  };
};

describe('a transparent layer keeps the size it has in each place', () => {
  it('holds the width an instance gave a transparent price', () => {
    const long = 'Placeholder that keeps the width of a very long price';
    const source = beside(rows({ overrides: { label: { opacity: 0, text: long } } }), 'row');
    const written = same(source);
    expect(written).not.toContain('Placeholder');
  });

  it('keeps a sibling wrapped by words nobody sees', () => {
    const source = beside(
      rows({ overrides: { label: { opacity: 0, text: 'A much longer label here' } } }, {}, true),
      'row',
    );
    const narrow = structuredClone(source) as unknown as { nodes: Record<string, Layer> };
    for (const id of ['one', 'two', 'row']) (narrow.nodes[id] as Layer).width = 160;
    const written = same(narrow as unknown as DesignDocument);
    expect(written).not.toContain('longer');
  });

  it('holds each size when the definition itself is transparent', () => {
    const source = beside(
      rows({ overrides: { label: { text: 'a secret far longer label' } } }, { opacity: 0 }),
      'row',
    );
    const written = same(source);
    expect(written).not.toContain('secret');
  });

  it('keeps the layer ids when no size depends on the place', () => {
    const source = beside(rows({}, { opacity: 0 }), 'row');
    const { document } = pin(source);
    expect(Object.keys(document.nodes).sort()).toEqual([
      'board',
      'label',
      'mark',
      'one',
      'row',
      'two',
    ]);
  });
});

/** A small seeded generator, so that a failing case can be run again. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T,
    int: (low: number, high: number) => low + Math.floor(next() * (high - low + 1)),
  };
}

/** A frame of instances and loose layers, some transparent or hidden, with marked words. */
function made(seed: number): { source: DesignDocument; secrets: string[] } {
  const r = random(seed);
  const secrets: string[] = [];
  let count = 0;
  const say = (unseen: boolean) => {
    const value = Array.from({ length: r.int(1, 6) }, () => r.pick(['a', 'bb', 'word', 'longer']));
    count += 1;
    if (!unseen) return value.join(' ');
    secrets.push(`zz${count}zz`);
    return [`zz${count}zz`, ...value].join(' ');
  };
  const layout = () => ({
    mode: r.pick(['row', 'column']),
    gap: r.int(0, 10),
    wrap: r.chance(0.3),
    align: r.pick(['start', 'center', 'end', 'stretch']),
    justify: r.pick(['start', 'center', 'end', 'space-between']),
  });
  const leaf = (id: string) => {
    const clear = r.chance(0.3);
    const more = { ...(clear ? { opacity: 0 } : {}) };
    return r.chance(0.7)
      ? { layer: words(id, say(clear), more), clear }
      : { layer: square(id, more), clear };
  };
  const leaves = ['a', 'b', 'c'].map(leaf);
  const instances: Layer[] = ['i', 'j', 'k'].map((id, at) => {
    const overrides: Record<string, unknown> = {};
    for (const { layer, clear } of leaves) {
      if (!r.chance(0.5)) continue;
      const unseen = r.chance(0.5);
      const patch: Record<string, unknown> = {};
      if (unseen) patch.opacity = 0;
      else if (clear && r.chance(0.3)) patch.opacity = 1;
      if (layer.type === 'text' && r.chance(0.7))
        patch.text = say(unseen || (clear && patch.opacity !== 1));
      // A visible override of a transparent layer shows the definition's words.
      if (patch.opacity === 1 && patch.text === undefined) delete patch.opacity;
      if (Object.keys(patch).length) overrides[layer.id] = patch;
    }
    return {
      id,
      type: 'instance',
      x: 5,
      y: 5 + at * 100,
      width: r.int(80, 300),
      height: r.int(40, 90),
      component: 'card',
      overrides,
    };
  });
  const loose = ['p', 'q'].map((id) => leaf(id).layer);
  const source = beside(
    board(
      [
        ...instances,
        {
          id: 'stack',
          type: 'frame',
          x: 5,
          y: 320,
          width: r.int(80, 300),
          height: 70,
          layoutItem: r.chance(0.5) ? { width: 'hug' } : {},
          layout: layout(),
          children: loose.map((l) => l.id),
        },
        ...loose,
        {
          id: 'card',
          type: 'component',
          x: 900,
          y: 0,
          width: 200,
          height: 60,
          layout: layout(),
          layoutItem: r.chance(0.3) ? { width: 'hug' } : {},
          children: leaves.map((l) => l.layer.id),
        },
        ...leaves.map((l) => l.layer),
      ],
      {},
      { width: 420, height: 420 },
    ),
    'card',
  );
  return { source, secrets };
}

describe('frames made from a seed', () => {
  it('draw the same from the pin, with no unseen words in it', () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      const { source, secrets } = made(seed);
      const { document, text: written } = pin(source);
      expect(picture(document), `seed ${seed}`).toEqual(picture(source));
      // A word a layer shows anywhere is carried; the others are not.
      const seen = JSON.stringify(picture(source));
      for (const secret of secrets)
        if (!seen.includes(secret)) expect(written, `seed ${seed}`).not.toContain(secret);
    }
  });
});

describe('a copy that would not draw like the design', () => {
  it('is refused with the layer and what to do', () => {
    const source = beside(rows({}), 'row');
    const { document } = parseSnapshot(pin(source).text);
    (document.nodes.mark as { width: number }).width = 55;
    expect(() => assertSameDrawing(source, 'board', document, nodeDecompressors)).toThrow(
      /layer "mark".*pin it again/,
    );
  });
});

describe('what a pinned copy carries', () => {
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
  const image = (more: Record<string, unknown> = {}) => ({
    mime: 'image/png',
    sha256: '5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5ac5',
    size: Buffer.from(png, 'base64').length,
    data: png,
    ...more,
  });

  it('takes no asset because a layer or a word has its name', async () => {
    const { createHash } = await import('node:crypto');
    const sha256 = createHash('sha256').update(Buffer.from(png, 'base64')).digest('hex');
    const source = board(
      [
        square('logo'),
        text('words', 'logo'),
        { id: 'gone', type: 'image', x: 0, y: 0, width: 9, height: 9, asset: 'logo', hidden: true },
      ],
      { assets: { logo: image({ sha256 }) } },
    ) as DesignDocument;
    expect(pin(source).document.assets).toBeUndefined();
  });

  it('keeps only known fields at every depth', async () => {
    const { createHash } = await import('node:crypto');
    const sha256 = createHash('sha256').update(Buffer.from(png, 'base64')).digest('hex');
    const mark = 'MARKER';
    const paint = (kind: string) =>
      kind === 'solid'
        ? { kind, color: '#000000', [mark]: mark }
        : {
            kind,
            stops: [
              { at: 0, color: '#000000', note: mark },
              { at: 1, color: '#ffffff' },
            ],
            from: { x: 0, y: 0, note: mark },
            to: { x: 1, y: 1 },
          };
    const style = { fontSize: 14, note: mark };
    const source = board(
      [
        square('box', {
          fills: [paint('solid'), paint('linear')],
          strokes: [{ paint: paint('solid'), width: 2, note: mark }],
          shadows: [{ x: 1, y: 1, blur: 2, color: '#000000', note: mark }],
          constraints: { horizontal: 'left', note: mark },
          layoutItem: { width: 'fixed', note: mark },
        }),
        {
          id: 'row',
          type: 'frame',
          x: 0,
          y: 40,
          width: 100,
          height: 40,
          layout: { mode: 'row', note: mark },
          children: ['say'],
        },
        text('say', 'hello', {
          textStyle: style,
          runs: [{ start: 0, end: 5, textStyle: style, href: '#a', note: mark }],
        }),
        {
          id: 'pic',
          type: 'image',
          x: 0,
          y: 90,
          width: 20,
          height: 20,
          asset: 'logo',
          crop: { x: 0, y: 0, width: 1, height: 1, note: mark },
        },
        {
          id: 'line',
          type: 'path',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          subpaths: [
            {
              closed: false,
              note: mark,
              points: [
                { x: 0, y: 0, out: { x: 1, y: 1, note: mark }, note: mark },
                { x: 9, y: 9 },
              ],
            },
          ],
        },
      ],
      { assets: { logo: image({ sha256, originalPath: mark, description: mark }) } },
    ) as DesignDocument;
    const written = same(source);
    expect(written).not.toContain(mark);
    expect(written).toContain('"logo"');
  });

  it('drops the runs and links of words that no place shows', () => {
    const definition = beside(
      rows({
        overrides: {
          label: {
            hidden: true,
            runs: [{ start: 0, end: 5, textStyle: {}, href: 'https://example.com/unseen' }],
          },
        },
      }),
      'row',
    );
    expect(pin(definition).text).not.toContain('unseen');
  });

  it('keeps a font that a shown run names, and the one that stands for the default', () => {
    const source = board(
      [
        text('say', 'abab', {
          runs: [{ start: 0, end: 2, textStyle: { fontFamily: 'Mine' } }],
        }),
      ],
      { assets: { mine: fontAsset(0), spare: { ...fontAsset(8), family: 'Other' } } },
    ) as DesignDocument;
    expect(Object.keys(pin(source).document.assets ?? {})).toEqual(['mine']);
  });
});
