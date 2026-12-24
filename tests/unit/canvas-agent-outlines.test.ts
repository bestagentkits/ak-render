/** What a granted layer certainly painted before, against all it may paint now. */
import { afterEach, describe, expect, it } from 'vitest';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { cardCalls, cardDesign, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace | undefined;
afterEach(() => ws?.close());
const { preview, reasons } = cardCalls(() => ws as Workspace);

const fill = (color: string) => [{ kind: 'solid' as const, color }];
const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const node = (id: string, x: number, y: number, width: number, height: number, more = {}) =>
  ({
    id,
    type: 'shape',
    shape: 'rectangle',
    x,
    y,
    width,
    height,
    fills: fill('#336699'),
    ...more,
  }) as DesignNode;
const words = (id: string, x: number, y: number) =>
  ({ id, type: 'text', text: 'Outside words', x, y, width: 200, height: 24 }) as DesignNode;

/** The card design with these layers added to the board, back to front. */
function use(top: DesignNode[], held: DesignNode[] = []) {
  const document: DesignDocument = cardDesign();
  for (const layer of [...top, ...held]) document.nodes[layer.id] = layer;
  (document.nodes.board as unknown as { children: string[] }).children.push(
    ...top.map((layer) => layer.id),
  );
  ws?.close();
  ws = workspace(document);
}

const soft = [{ x: 0, y: 4, blur: 8, color: '#00000040' }];
const stroke = [{ paint: { kind: 'solid' as const, color: '#111111' }, width: 4 }];
const frame = (id: string, shadows: unknown[], children: string[], more = {}) =>
  ({
    id,
    type: 'frame',
    x: 600,
    y: 400,
    width: 400,
    height: 250,
    fills: [],
    shadows,
    children,
    ...more,
  }) as unknown as DesignNode;

describe('a shadow cast from what a frame holds', () => {
  it('exempts only what each held box cast it on', async () => {
    use(
      [words('under', 700, 500), frame('over', soft, ['one', 'two'])],
      [node('one', 0, 0, 8, 8), node('two', 392, 242, 8, 8)],
    );
    ws!.grant(['over']);
    const answer = await preview([set('over', { fills: fill('#000000') })]);
    expect(reasons(answer)).toEqual(['over:covers']);
  });
});

describe.each([
  ['ellipse', { shape: 'ellipse' }],
  ['star', { shape: 'star', sides: 5, ratio: 0.5 }],
])('an unfilled %s around a layer outside', (_name, more) => {
  const around = () => [node('ring', 20, 370, 300, 90, { ...more, fills: [], strokes: stroke })];

  it('does not exempt its inside', async () => {
    use(around());
    ws!.grant(['ring']);
    const answer = await preview([set('ring', { fills: fill('#000000') })]);
    expect(reasons(answer)).toEqual(['ring:covers']);
  });

  it('can be recoloured', async () => {
    use(around());
    ws!.grant(['ring']);
    const colour = [{ ...stroke[0], paint: { kind: 'solid', color: '#ff0000' } }];
    expect(await preview([set('ring', { strokes: colour })])).toMatchObject({ ok: true });
  });
});

describe('a filled ellipse', () => {
  it('that turns into a rectangle covers its corners', async () => {
    use([node('dot', 20, 380, 100, 90, { shape: 'ellipse' }), words('late', 40, 800)]);
    ws!.grant(['dot']);
    expect(reasons(await preview([set('dot', { shape: 'rectangle' })]))).toEqual(['dot:covers']);
  });
});

describe('a gradient that fades out', () => {
  it('does not exempt what it left clear', async () => {
    const fade = [
      {
        kind: 'linear',
        stops: [
          { at: 0, color: '#00000000' },
          { at: 1, color: '#000000' },
        ],
      },
    ];
    use([node('veil', 40, 396, 240, 32, { fills: fade })]);
    ws!.grant(['veil']);
    const answer = await preview([set('veil', { fills: fill('#000000') })]);
    expect(reasons(answer)).toEqual(['veil:covers']);
  });
});

describe('ordinary edits of layers over layers outside the grant', () => {
  // Each lies over the outside `note` already, and changes without spreading.
  const cases: Array<[string, DesignNode, Record<string, unknown>]> = [
    [
      'recolour a filled ring',
      node('a', 20, 370, 300, 90, { shape: 'ellipse', strokes: stroke }),
      { fills: fill('#000000') },
    ],
    [
      'recolour a star',
      node('a', 20, 370, 300, 90, { shape: 'star', sides: 5 }),
      { fills: fill('#000000') },
    ],
    [
      'recolour a turned box',
      node('a', 20, 370, 300, 90, { rotation: 20 }),
      { fills: fill('#000000') },
    ],
    [
      'recolour a rounded box',
      node('a', 20, 370, 300, 90, { radius: 24 }),
      { fills: fill('#000000') },
    ],
    [
      'shrink a rounded box',
      node('a', 20, 370, 300, 90, { radius: 24 }),
      { width: 292, height: 86 },
    ],
    [
      'shrink a box with a soft shadow',
      node('a', 20, 370, 300, 90, { shadows: soft }),
      { width: 292, height: 86 },
    ],
    ['round the corners more', node('a', 20, 370, 300, 90, { radius: 8 }), { radius: 16 }],
    [
      'recolour a box with a soft shadow',
      node('a', 40, 370, 240, 28, { shadows: soft }),
      { fills: fill('#000000') },
    ],
    ['shrink an outlined box', node('a', 20, 370, 300, 90, { strokes: stroke }), { width: 296 }],
    [
      'recolour a dashed outline',
      node('a', 20, 370, 300, 90, { fills: [], strokes: [{ ...stroke[0], dash: [4, 4] }] }),
      { opacity: 0.8 },
    ],
  ];
  it.each(cases)('%s', async (_name, layer, props) => {
    use([layer]);
    ws!.grant(['a']);
    expect(await preview([set('a', props)])).toMatchObject({ ok: true });
  });

  it('retitle and recolour a card that casts from what it holds', async () => {
    use(
      [frame('over', soft, ['one', 'label'], { x: 30, y: 380, width: 300, height: 80 })],
      [
        node('one', 0, 0, 300, 80),
        {
          id: 'label',
          type: 'text',
          text: 'Sale',
          x: 10,
          y: 20,
          width: 200,
          height: 24,
        } as DesignNode,
      ],
    );
    ws!.grant(['over']);
    for (const op of [set('label', { text: 'Sale!' }), set('one', { fills: fill('#000000') })])
      expect(await preview([op])).toMatchObject({ ok: true });
  });

  it('grow an empty ring that only passes around a layer', async () => {
    use([node('ring', 20, 360, 300, 90, { shape: 'ellipse', fills: [], strokes: stroke })]);
    ws!.grant(['ring']);
    expect(await preview([set('ring', { x: 16, width: 308 })])).toMatchObject({ ok: true });
  });
});
