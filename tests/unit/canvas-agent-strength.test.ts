/**
 * Covering is about how much paint newly lands on a layer outside the grant:
 * where, and how strongly. Both what must be refused and what must not.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { cardCalls, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace | undefined;
afterEach(() => ws?.close());
const { preview, apply, reasons } = cardCalls(() => ws as Workspace);

type More = Record<string, unknown>;
const solid = (color: string) => [{ kind: 'solid' as const, color }];
const set = (id: string, props: More): Command => ({ type: 'set', id, props });
const shape = (id: string, x: number, y: number, width: number, height: number, more: More = {}) =>
  ({
    id,
    type: 'shape',
    shape: 'rectangle',
    x,
    y,
    width,
    height,
    fills: solid('#336699'),
    ...more,
  }) as unknown as DesignNode;
const words = (id: string, x: number, y: number, width: number, height: number, more: More = {}) =>
  ({
    id,
    type: 'text',
    text: 'Outside words',
    x,
    y,
    width,
    height,
    ...more,
  }) as unknown as DesignNode;

/** An artboard with these layers, back to front, and what frames among them hold. */
function use(
  top: DesignNode[],
  held: DesignNode[] = [],
  { width = 1200, height = 900, more = {} }: { width?: number; height?: number; more?: More } = {},
) {
  const board = {
    id: 'board',
    type: 'artboard',
    x: 0,
    y: 0,
    width,
    height,
    fills: solid('#ffffff'),
    children: top.map((node) => node.id),
  } as unknown as DesignNode;
  const document: DesignDocument = {
    format: 'akdesign',
    version: 1,
    id: 'design-strength',
    name: 'Strength',
    children: ['board'],
    nodes: Object.fromEntries([board, ...top, ...held].map((node) => [node.id, node])),
    ...more,
  };
  ws?.close();
  ws = workspace(document);
}

const refused = async (op: Command, id: string) =>
  expect(reasons(await preview([op]))).toContain(`${id}:covers`);
const accepted = async (...ops: Command[]) =>
  expect(await preview(ops)).toMatchObject({ ok: true });

describe('letters', () => {
  const head = () =>
    words('head', 600, 500, 400, 60, { text: 'SUMMER SALE', textStyle: { fontSize: 48 } });

  it.each([
    [620, 512, 90, 20],
    [605, 540, 90, 16],
  ])('do not excuse a fill behind them over text at %i, %i', async (x, y, width, height) => {
    use([words('under', x, y, width, height), head()]);
    ws!.grant(['head']);
    await refused(set('head', { fills: solid('#ffffff') }), 'head');
    await accepted(set('head', { text: 'SUMMER DEAL' }));
    await accepted(set('head', { textStyle: { fontSize: 48, color: '#b91c1c' } }));
  });
});

describe('paint that grows stronger where it was', () => {
  const under = () => words('under', 620, 510, 160, 24);

  it.each<[string, More, More]>([
    ['a fill alpha', { fills: solid('#0000000d') }, { fills: solid('#000000') }],
    ['an opacity', { fills: solid('#000000'), opacity: 0.05 }, { opacity: 1 }],
    [
      'a gradient end',
      {
        fills: [
          {
            kind: 'linear',
            stops: [
              { at: 0, color: '#000000' },
              { at: 1, color: '#00000008' },
            ],
          },
        ],
      },
      {
        fills: [
          {
            kind: 'linear',
            stops: [
              { at: 0, color: '#00000008' },
              { at: 1, color: '#000000' },
            ],
          },
        ],
      },
    ],
  ])('is new: %s', async (_name, before, props) => {
    use([under(), shape('veil', 600, 500, 300, 60, before)]);
    ws!.grant(['veil']);
    await refused(set('veil', props), 'veil');
  });

  it('is not new within one step, is new past it, and fading is never new', async () => {
    use([under(), shape('veil', 600, 500, 300, 60, { opacity: 0.97 })]);
    ws!.grant(['veil']);
    await accepted(set('veil', { opacity: 1 }));
    await accepted(set('veil', { opacity: 0.3 }));
    use([under(), shape('veil', 600, 500, 300, 60, { opacity: 0.9 })]);
    ws!.grant(['veil']);
    await refused(set('veil', { opacity: 1 }), 'veil');
  });

  it('counts an ancestor’s opacity', async () => {
    const group = {
      id: 'faint',
      type: 'frame',
      x: 600,
      y: 500,
      width: 300,
      height: 60,
      opacity: 0.05,
      children: ['veil'],
    } as unknown as DesignNode;
    use([under(), group], [shape('veil', 0, 0, 300, 60)]);
    ws!.grant(['faint']);
    await refused(set('faint', { opacity: 1 }), 'veil');
  });

  it('is judged in every token mode', async () => {
    const tokens = { veil: { type: 'color', value: '#00000000', modes: { dark: '#000000' } } };
    use([under(), shape('lid', 600, 500, 300, 60, { fills: [] })], [], { more: { tokens } });
    ws!.grant(['lid']);
    await refused(set('lid', { fills: [{ kind: 'solid', color: { token: 'veil' } }] }), 'lid');
  });
});

describe('small steps', () => {
  it('cannot add up into cover', async () => {
    use([words('under', 620, 510, 90, 24), shape('bar', 500, 500, 119, 60)]);
    ws!.grant(['bar']);
    let width = 119;
    for (let step = 0; step < 12; step += 1) {
      const answer = await preview([set('bar', { width: width + 0.5 })]);
      if (!answer.ok) break;
      expect(await apply(answer)).toMatchObject({ ok: true });
      width += 0.5;
    }
    expect(width).toBeGreaterThanOrEqual(120);
    expect(width).toBeLessThanOrEqual(120.5);
  });
});

describe('a shape shrunk about its centre', () => {
  const card = () => shape('card', 100, 100, 300, 300, { fills: solid('#eeeeee') });
  const smaller = { x: 330, y: 70, width: 120, height: 120 };

  it.each<[string, More]>([
    ['an ellipse', { shape: 'ellipse' }],
    ['a star', { shape: 'star' }],
    ['a polygon', { shape: 'polygon', sides: 6 }],
    [
      'an outlined ellipse',
      {
        shape: 'ellipse',
        strokes: [{ paint: { kind: 'solid', color: '#111111' }, width: 6, align: 'inside' }],
      },
    ],
  ])('is not new: %s', async (_name, more) => {
    use([card(), shape('dot', 320, 60, 140, 140, more)]);
    ws!.grant(['dot']);
    await accepted(set('dot', smaller));
    await refused(set('dot', { ...smaller, x: 300 }), 'dot');
  });

  it('is new for a star whose points grow', async () => {
    use([card(), shape('dot', 320, 60, 140, 140, { shape: 'star', ratio: 0.2 })]);
    ws!.grant(['dot']);
    await refused(set('dot', { ratio: 0.9 }), 'dot');
  });

  it('is new for corners that change places', async () => {
    use([words('under', 601, 501, 40, 20), shape('box', 600, 500, 300, 90, { radius: 30 })]);
    ws!.grant(['box']);
    await refused(set('box', { radius: [0, 30, 30, 30] }), 'box');
  });
});

/** Shadow cards in a row, each with a title it holds. */
function cards(count: number, gap: number, blur: number, y: number, shadow = true) {
  const names = ['a', 'b', 'c'].slice(0, count);
  const frames = names.map(
    (name, at) =>
      ({
        id: name,
        type: 'frame',
        x: 40 + at * (240 + gap),
        y: 60,
        width: 240,
        height: 240,
        fills: solid('#ffffff'),
        ...(shadow ? { shadows: [{ x: 0, y, blur, color: '#00000026' }] } : {}),
        children: [`${name}-title`],
      }) as unknown as DesignNode,
  );
  const titles = names.map((name) =>
    words(`${name}-title`, 24, 24, 192, 32, { text: 'Team plan', textStyle: { fontSize: 24 } }),
  );
  use(frames, titles, { width: 900, height: 500 });
}

const retitle = (id: string) => set(`${id}-title`, { text: 'Team plan for us all' });
const addLine = (id: string): Command => ({
  type: 'insert',
  parent: id,
  nodes: [
    words('extra', 24, 72, 192, 16, { text: 'One more feature', textStyle: { fontSize: 12 } }),
  ],
});

/** How far past its edge a shadow of this colour still shows. */
const shows = (blur: number) => (1.107 * blur) / 2;

describe('cards with soft shadows', () => {
  const rows = [16, 24, 32, 40, 48].flatMap((gap) =>
    [16, 24, 32, 40].map((blur) => [gap, blur] as const),
  );

  it.each(rows)('gap %i, blur %i: what lies inside changes no shadow', async (gap, blur) => {
    cards(2, gap, blur, 4);
    ws!.grant(['b']);
    await accepted(retitle('b'));
    await accepted(addLine('b'));
    const taller = await preview([set('b', { height: 270 })]);
    expect(taller.ok).toBe(shows(blur) <= gap);
  });

  it('a row of three: the middle one can change', async () => {
    cards(3, 32, 24, 8);
    ws!.grant(['b']);
    await accepted(retitle('b'));
    await accepted(addLine('b'));
    await accepted(set('b', { height: 270 }));
  });

  it.each([
    [8, 24, 12],
    [16, 40, 24],
  ])(
    'gap %i: a shadow of blur %i reaches a neighbour, one of %i does not',
    async (gap, far, near) => {
      cards(2, gap, far, 4, false);
      ws!.grant(['b']);
      const shadowed = (blur: number) =>
        set('b', { shadows: [{ x: 0, y: 4, blur, color: '#00000026' }] });
      await accepted(shadowed(near));
      await refused(shadowed(far), 'b');
    },
  );
});
