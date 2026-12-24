/** A granted layer may change where it painted already, never hide more of a layer outside. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { cardCalls, cardDesign, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace;
beforeEach(() => {
  ws = workspace();
});
afterEach(() => ws.close());

const { preview, apply, variants, reasons } = cardCalls(() => ws);
const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const fill = (color: string) => [{ kind: 'solid' as const, color }];
const shape = (id: string, x: number, y: number, width: number, height: number, more = {}) =>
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

function use(change: (document: DesignDocument) => void) {
  const document = cardDesign();
  change(document);
  ws.close();
  ws = workspace(document);
}
/** Put layers on the board, on top or underneath. */
function add(document: DesignDocument, nodes: DesignNode[], where: 'top' | 'bottom' = 'top') {
  const board = document.nodes.board as unknown as { children: string[] };
  for (const node of nodes) document.nodes[node.id] = node;
  board.children[where === 'top' ? 'push' : 'unshift'](...nodes.map((node) => node.id));
}
const cast = (x: number) => [{ x, y: 0, blur: 0, spread: 40, color: '#000000' }];

describe('a shadow', () => {
  it('counts when a frame without a fill casts it from what it holds', async () => {
    ws.grant(['stack']);
    const answer = await preview([set('stack', { fills: [], shadows: cast(-360) })]);
    expect(reasons(answer)).toContain('stack:covers');
  });

  it('counts for a new frame without a fill', async () => {
    ws.grant(['stack']);
    const answer = await preview([
      {
        type: 'insert',
        parent: 'stack',
        nodes: [
          {
            id: 'ghost',
            type: 'frame',
            x: 0,
            y: 0,
            width: 100,
            height: 40,
            shadows: cast(-360),
            children: ['inner'],
          } as DesignNode,
          shape('inner', 0, 0, 100, 40),
        ],
      },
    ]);
    expect(reasons(answer)).toContain('ghost:covers');
  });

  it('is something to cover, when a lower layer paints nothing else', async () => {
    use((d) => {
      d.nodes.dot = shape('dot', 0, 0, 40, 40);
      add(d, [
        {
          id: 'halo',
          type: 'frame',
          x: 700,
          y: 500,
          width: 40,
          height: 40,
          shadows: [{ x: 100, y: 0, blur: 0, color: '#000000' }],
          children: ['dot'],
        } as DesignNode,
        shape('mover', 700, 700, 40, 40),
      ]);
    });
    ws.grant(['mover']);
    expect(reasons(await preview([set('mover', { x: 800, y: 500 })]))).toContain('mover:covers');
  });
});

describe('newly covered area', () => {
  it('counts even when the layer touched the one outside before', async () => {
    use((d) => add(d, [shape('tag', 21, 400, 20, 24)]));
    ws.grant(['tag']);
    expect(reasons(await preview([set('tag', { width: 280 })]))).toEqual(['tag:covers']);
    expect(await preview([set('tag', { fills: fill('#000000') })])).toMatchObject({ ok: true });
  });

  it('counts when a fill appears on a layer that had none', async () => {
    use((d) => add(d, [shape('lid', 40, 400, 240, 24, { fills: [] })]));
    ws.grant(['lid']);
    expect(reasons(await preview([set('lid', { fills: fill('#000000') })]))).toEqual([
      'lid:covers',
    ]);
  });

  it('counts when a layer that could not be seen is shown', async () => {
    use((d) => add(d, [shape('lid', 40, 400, 240, 24, { opacity: 0.001 })]));
    ws.grant(['lid']);
    expect(reasons(await preview([set('lid', { opacity: 1 })]))).toEqual(['lid:covers']);
  });

  it('counts when clipping is switched off', async () => {
    use((d) => {
      add(d, [
        {
          id: 'win',
          type: 'frame',
          x: 40,
          y: 424,
          width: 240,
          height: 30,
          clip: true,
          children: ['big'],
        } as DesignNode,
      ]);
      d.nodes.big = shape('big', 0, -34, 240, 84);
    });
    ws.grant(['win']);
    expect(reasons(await preview([set('win', { clip: false })]))).toContain('big:covers');
  });
});

describe('ordinary edits', () => {
  it('retitle, recolour and move over free space', async () => {
    use((d) => add(d, [shape('tag', 700, 700, 40, 24)]));
    ws.grant(['card', 'tag']);
    for (const op of [
      set('title', { text: 'Spring sale, all week long' }),
      set('card', { fills: fill('#fef3c7') }),
      set('tag', { x: 900, y: 600 }),
    ])
      expect(await preview([op])).toMatchObject({ ok: true });
  });

  it('change a card that lies on a backdrop', async () => {
    use((d) => {
      delete (d.nodes.rule as { locks?: unknown }).locks;
      add(d, [shape('bg', 0, 0, 1600, 900, { fills: fill('#eeeeee') })], 'bottom');
    });
    ws.grant(['card']);
    for (const op of [
      set('title', { text: 'Spring sale, all week long' }),
      set('card', { width: 300 }),
      set('card', { x: 700, y: 500 }),
    ])
      expect(await preview([op])).toMatchObject({ ok: true });
    // Hiding the backdrop altogether is not the same as lying on it.
    expect(
      reasons(await preview([set('card', { x: 0, y: 0, width: 1600, height: 900 })])).join(),
    ).toContain('covers');
  });

  it('retitle text that stays clear although its box reaches a layer outside', async () => {
    use((d) => add(d, [shape('tag', 40, 700, 200, 24)]));
    const document = ws.read();
    document.nodes.label = {
      id: 'label',
      type: 'text',
      text: 'Hi',
      textStyle: { fontSize: 16 },
      x: 300,
      y: 700,
      width: 300,
      height: 24,
    } as DesignNode;
    (document.nodes.board as unknown as { children: string[] }).children.push('label');
    ws.write(document);
    ws.grant(['label']);
    expect(await preview([set('label', { x: 230 })])).toMatchObject({ ok: false });
    expect(await preview([set('label', { width: 600 })])).toMatchObject({ ok: true });
  });
});

describe('variants on a backdrop', () => {
  const retitle = (text: string) => ({ edits: [{ id: 'title', props: { text } }] });

  it('go beside their source and stay on the backdrop', async () => {
    use((d) => {
      Object.assign(d.nodes.board as object, { width: 2000, height: 2000, children: ['card'] });
      for (const id of ['note', 'other-chip', 'stack', 'heading', 'caption']) delete d.nodes[id];
      add(d, [shape('bg', 0, 0, 2000, 2000, { fills: fill('#eeeeee') })], 'bottom');
    });
    ws.grant(['card']);
    const answer = await variants([retitle('One'), retitle('Two')]);
    expect(answer).toMatchObject({ ok: true });
    expect(await apply(answer)).toMatchObject({ ok: true });
    expect(ws.read().nodes['card-c1']).toMatchObject({ x: 360, y: 40 });
  });

  it('never leave a backdrop that covers part of the frame', async () => {
    use((d) => add(d, [shape('panel', 20, 20, 340, 860, { fills: fill('#eeeeee') })], 'bottom'));
    const document = ws.read();
    (document.nodes.board as unknown as { children: string[] }).children = ['panel', 'card'];
    for (const id of ['note', 'other-chip', 'stack', 'heading', 'caption'])
      delete document.nodes[id];
    ws.write(document);
    ws.grant(['card']);
    const answer = await variants([retitle('One'), retitle('Two')]);
    expect(await apply(answer)).toMatchObject({ ok: true });
    expect(ws.read().nodes['card-c1']).toMatchObject({ x: 40 });
    expect(ws.read().nodes['card-c2']).toMatchObject({ x: 40 });
  });

  it('name a step that works when there is no room', async () => {
    use((d) => Object.assign(d.nodes.board as object, { width: 1000, height: 600 }));
    ws.grant(['card']);
    const eight = await variants(Array.from({ length: 8 }, () => retitle('x')));
    const count = Number(/at most (\d+) variant/u.exec(eight.message)?.[1]);
    expect(count).toBeGreaterThan(0);
    expect(await variants(Array.from({ length: count }, () => retitle('x')))).toMatchObject({
      ok: true,
    });
    use((d) => Object.assign(d.nodes.board as object, { width: 330, height: 300 }));
    ws.grant(['card']);
    expect((await variants([retitle('x')])).message).toMatch(/enlarge board/u);
  });
});
