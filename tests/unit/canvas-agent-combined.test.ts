/**
 * The paint of everything above a layer outside the grant, taken together before
 * and after one change: it may not newly hide that layer, and coverage that was
 * there before the change does not count against it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { cardCalls, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace | undefined;
afterEach(() => ws?.close());
const { preview, variants, reasons } = cardCalls(() => ws as Workspace);

type More = Record<string, unknown>;
const solid = (color: string | { token: string }) => [{ kind: 'solid' as const, color }];
const set = (id: string, props: More): Command => ({ type: 'set', id, props });
const insert = (parent: string, ...nodes: DesignNode[]): Command => ({
  type: 'insert',
  parent,
  nodes,
});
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
const holder = (id: string, type: string, children: string[], more: More) =>
  ({ id, type, x: 0, y: 0, width: 400, height: 300, children, ...more }) as unknown as DesignNode;
const words = (id: string, text: string, x: number, y: number, width: number, height: number) =>
  ({
    id,
    type: 'text',
    text,
    textStyle: { fontSize: 8 },
    x,
    y,
    width,
    height,
  }) as unknown as DesignNode;
const locks = { content: true, style: true, geometry: true };
const photo = (more: More = { locks }) => shape('photo', 100, 100, 400, 300, more);
const many = (count: number, make: (at: number) => DesignNode) =>
  Array.from({ length: count }, (_, at) => make(at));
const ids = (nodes: DesignNode[]) => nodes.map((node) => node.id);

/** An artboard with these layers, back to front. */
function use(
  top: DesignNode[],
  held: DesignNode[] = [],
  more: More = {},
  loose: DesignNode[] = [],
) {
  const board = holder('board', 'artboard', ids(top), {
    width: 2400,
    height: 900,
    fills: solid('#ffffff'),
  });
  const document = {
    format: 'akdesign',
    version: 1,
    id: 'design-combined',
    name: 'Combined',
    children: ['board', ...ids(loose)],
    nodes: Object.fromEntries([board, ...top, ...held, ...loose].map((node) => [node.id, node])),
    ...more,
  } as unknown as DesignDocument;
  ws?.close();
  ws = workspace(document);
}

/** A component and one instance of it, laid over the photo. */
const chip = (children: DesignNode[], more: More = {}) =>
  holder('chip', 'component', ids(children), { x: 3000, ...more });
const instance = () =>
  ({
    id: 'inst',
    type: 'instance',
    component: 'chip',
    x: 100,
    y: 100,
    width: 400,
    height: 300,
  }) as unknown as DesignNode;

describe('a locked layer under paint that was moved, faint or copied', () => {
  it('counts veils moved from below it into a frame above it', async () => {
    const veils = many(4, (at) =>
      shape(`v${at}`, 100, 100, 400, 300, { fills: solid('#0000004d') }),
    );
    const frame = holder('veil', 'frame', [], { x: 100, y: 100, fills: solid('#0000004d') });
    use([holder('low', 'group', ids(veils), { width: 2400, height: 900 }), photo(), frame], veils);
    ws!.grant(['low', 'veil']);
    const answer = await preview(
      ids(veils).flatMap((id): Command[] => [
        { type: 'move', id, parent: 'veil' } as unknown as Command,
        set(id, { x: 0, y: 0 }),
      ]),
    );
    expect(reasons(answer).join()).toContain(':covers');
  });

  it('credits the old positions of faint layers that leave as others arrive', async () => {
    const coats = many(4, (at) =>
      shape(`coat${at}`, at < 2 ? 100 : 700, 100, 400, 300, { opacity: 0.019 }),
    );
    use([photo(), ...coats]);
    (ws as Workspace).grant(ids(coats));
    const arrive = [set('coat2', { x: 100 }), set('coat3', { x: 100 })];
    const leave = [set('coat0', { x: 700 }), set('coat1', { x: 700 })];
    expect(reasons(await preview([...leave, ...arrive]))).toEqual([]);
    expect(reasons(await preview([leave[0] as Command, ...arrive])).join()).toContain(':covers');
  });

  it('adds up paint that is too faint to see alone', async () => {
    use([photo(), holder('veil', 'frame', [], { x: 100, y: 100 })]);
    ws!.grant(['veil']);
    const leaves = many(300, (at) =>
      shape(`f${at}`, 0, 0, 400, 300, { fills: solid('#00000005') }),
    );
    const group = holder('mist', 'group', ids(leaves), {});
    const answer = await preview([insert('veil', group, ...leaves)]);
    expect(reasons(answer).join()).toContain(':covers');
  });

  it('gives variants no room over it', async () => {
    use([photo(), shape('badge', 100, 100, 400, 150)]);
    ws!.grant(['badge']);
    const lower = [{ edits: [{ id: 'badge', props: { x: 100, y: 250 } }] }];
    expect(reasons(await variants(lower, 'badge')).join()).toContain(':covers');
  });

  it('counts the paint a shared component had when a veil is added to it', async () => {
    use([photo(), instance()], [], {}, [chip([], { fills: solid('#0000004d') })]);
    ws!.grant([], { sharedDefinitions: ['chip'] });
    const answer = await preview([
      insert('chip', shape('more', 0, 0, 400, 300, { fills: solid('#0000004d') })),
    ]);
    expect(reasons(answer)).toContain('photo:locked');
  });

  it('is judged when a token also recolours its outline', async () => {
    const stroked = photo({
      locks: { geometry: true },
      strokes: [{ paint: { kind: 'solid', color: { token: 'line' } }, width: 4, align: 'inside' }],
    });
    use([stroked, instance()], [], { tokens: { line: { type: 'color', value: '#111111' } } }, [
      chip([]),
    ]);
    ws!.grant([], { sharedDefinitions: ['chip', 'token:line'] });
    const leaves = many(300, (at) =>
      shape(`f${at}`, 0, 0, 400, 300, { fills: solid('#00000005') }),
    );
    const answer = await preview([
      { type: 'setToken', name: 'line', token: { type: 'color', value: '#222222' } } as Command,
      insert('chip', holder('mist', 'group', ids(leaves), {}), ...leaves),
    ]);
    expect(reasons(answer)).toContain('photo:locked');
  });
});

describe('a change too large to add up', () => {
  const veiled = (count: number) => {
    const veils = many(count, (at) =>
      shape(`f${at}`, at / 10, 0, 100, 300, { fills: solid({ token: 'veil' }) }),
    );
    const walls = many(3, (at) =>
      shape(`wall${at}`, 100, 100, 400, 300, { fills: solid('#33669980') }),
    );
    use(
      [...walls, photo(), instance()],
      veils,
      { tokens: { veil: { type: 'color', value: '#00000000' } } },
      [chip(veils)],
    );
    ws!.grant([], { sharedDefinitions: ['token:veil'] });
    return preview([
      { type: 'setToken', name: 'veil', token: { type: 'color', value: '#00000005' } } as Command,
    ]);
  };

  it('still judges the locked layer above the others', async () => {
    const answer = await veiled(1000);
    expect(answer).toMatchObject({ ok: false });
    expect(reasons(answer).join()).toMatch(/photo:locked|:too-large/u);
  }, 60_000);

  it('says so, and does not claim that it covers something', async () => {
    const answer = await veiled(4000);
    expect(answer).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    expect(answer.message).toContain('too large to check');
    expect(reasons(answer).join()).toContain(':too-large');
  }, 60_000);
});

describe('coverage that was there before the change', () => {
  const backdrop = (id: string, x: number) =>
    shape(id, x, 0, 400, 400, { fills: solid('#eeeeee') });

  it('does not stop a card on a mostly covered backdrop from growing a little', async () => {
    const cards = [
      shape('a', 10, 10, 172, 172),
      shape('b', 210, 10, 172, 172),
      shape('c', 10, 210, 172, 172),
      shape('d', 210, 210, 172, 172),
    ];
    use([backdrop('bg', 0), ...cards]);
    ws!.grant(ids(cards));
    expect(await preview([set('a', { width: 180 })])).toMatchObject({ ok: true });
  });

  const crowd = (backdrops: number) => {
    const each = 1990 / backdrops;
    const columns = backdrops === 1 ? 45 : 20;
    const cell = backdrops === 1 ? 8 : 19;
    const leaves = many(1990, (at) => {
      const on = Math.floor(at / each);
      const place = at % each;
      const x = on * 440 + 5 + (place % columns) * cell;
      const y = 5 + Math.floor(place / columns) * cell;
      return at === 0
        ? words('l0', 'ab', x, y, cell - 1, cell - 1)
        : shape(`l${at}`, x, y, cell - 1, cell - 1);
    });
    use(
      [
        ...many(backdrops, (at) => backdrop(`bg${at}`, at * 440)),
        holder('crowd', 'group', ids(leaves), { width: 2400, height: 400 }),
      ],
      leaves,
    );
    ws!.grant(['crowd']);
  };

  it('does not stop a label among many layers from being retitled', async () => {
    crowd(5);
    expect(await preview([set('l0', { text: 'abc' })])).toMatchObject({ ok: true });
  }, 60_000);

  it('does not stop many layers from moving a little on a backdrop', async () => {
    crowd(1);
    expect(await preview([set('crowd', { x: 3 })])).toMatchObject({ ok: true });
  }, 60_000);
});

describe('the painted area of a layer', () => {
  it('is what half of it means, so four bars cannot hide a locked outline', async () => {
    const outline = shape('outline', 100, 100, 200, 200, {
      locks,
      fills: [],
      strokes: [{ paint: { kind: 'solid', color: '#111111' }, width: 8, align: 'inside' }],
    });
    const bars = [
      shape('top', 100, 100, 8, 8),
      shape('right', 292, 100, 8, 8),
      shape('bottom', 292, 292, 8, 8),
      shape('left', 100, 292, 8, 8),
    ];
    use([outline, ...bars]);
    ws!.grant(ids(bars));
    const answer = await preview([
      set('top', { width: 192 }),
      set('right', { height: 192 }),
      set('bottom', { x: 108, width: 192 }),
      set('left', { y: 108, height: 192 }),
    ]);
    expect(reasons(answer).join()).toContain(':covers');
  });

  it.each<[string, More]>([
    ['locked', { locks }],
    ['unlocked', {}],
  ])('leaves a component free over its own %s background', async (_name, more) => {
    const ground = shape('ground', 0, 0, 400, 300, { fills: solid('#eeeeee'), ...more });
    use([instance()], [ground], {}, [chip([ground])]);
    ws!.grant([], { sharedDefinitions: ['chip'] });
    const card = holder('card', 'frame', ['name'], { fills: solid('#ffffff') });
    const answer = await preview([insert('chip', card, words('name', 'New', 8, 8, 100, 16))]);
    expect(answer).toMatchObject({ ok: true });
    expect(answer.hidden).toBeUndefined();
  });
});
