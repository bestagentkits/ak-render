/**
 * Layers that each pass alone may not add up over a layer outside the grant,
 * and what a granted component or token newly hides is refused when it is
 * locked and named when it is not.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { cardCalls, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace | undefined;
afterEach(() => ws?.close());
const { preview, apply, reasons } = cardCalls(() => ws as Workspace);

type More = Record<string, unknown>;
const solid = (color: string | { token: string }) => [{ kind: 'solid' as const, color }];
const set = (id: string, props: More): Command => ({ type: 'set', id, props });
const copy = (id: string): Command => ({ type: 'duplicate', id });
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
const photo = (more: More = { locks: { content: true, style: true, geometry: true } }) =>
  shape('photo', 100, 100, 400, 300, more);

/** An artboard with these layers, back to front. */
function use(
  top: DesignNode[],
  held: DesignNode[] = [],
  more: More = {},
  loose: DesignNode[] = [],
) {
  const board = holder(
    'board',
    'artboard',
    top.map((node) => node.id),
    { width: 1600, height: 900, fills: solid('#ffffff') },
  );
  const document = {
    format: 'akdesign',
    version: 1,
    id: 'design-stack',
    name: 'Stack',
    children: ['board', ...loose.map((node) => node.id)],
    nodes: Object.fromEntries([board, ...top, ...held, ...loose].map((node) => [node.id, node])),
    ...more,
  } as unknown as DesignDocument;
  ws?.close();
  ws = workspace(document);
}

describe('paint of several layers together', () => {
  const scrim = () => shape('scrim', 100, 100, 400, 300, { fills: solid('#ffffff4d') });

  it.each([1, 12])('is not made stronger by %i copies in place', async (count) => {
    use([photo(), scrim()]);
    ws!.grant(['scrim']);
    const answer = await preview(Array.from({ length: count }, () => copy('scrim')));
    expect(reasons(answer).join()).toContain(':covers');
  });

  it('is not made stronger by layers inserted into a translucent frame', async () => {
    use([photo(), holder('veil', 'frame', [], { x: 100, y: 100, fills: solid('#ffffff4d') })]);
    ws!.grant(['veil']);
    const answer = await preview([
      {
        type: 'insert',
        parent: 'veil',
        nodes: [shape('more', 0, 0, 400, 300, { fills: solid('#ffffff4d') })],
      },
    ]);
    expect(reasons(answer).join()).toContain(':covers');
  });

  const badge = () => shape('badge', 100, 100, 20, 20);

  it('does not cover a whole layer in halves', async () => {
    use([photo(), badge()]);
    ws!.grant(['badge']);
    expect(reasons(await preview([set('badge', { width: 400, height: 300 })]))).not.toEqual([]);
    expect(await preview([set('badge', { width: 400, height: 150 })])).toMatchObject({ ok: true });
    const answer = await preview([
      set('badge', { width: 400, height: 150 }),
      copy('badge'),
      set('badge-c1', { y: 250 }),
    ]);
    expect(reasons(answer).join()).toContain(':covers');
  });

  it('allows a copy in free space, and one in place of an opaque layer', async () => {
    use([photo(), badge()]);
    ws!.grant(['badge']);
    expect(await preview([copy('badge'), set('badge-c1', { x: 900 })])).toMatchObject({ ok: true });
    expect(await preview([copy('badge')])).toMatchObject({ ok: true });
  });
});

describe('copies that multiply', () => {
  it.each<[string, Command]>([
    ['a group into itself', { type: 'duplicate', id: 'group', parent: 'group' }],
    ['a group beside itself', { type: 'duplicate', id: 'board-group' }],
  ])('are refused before they are made: %s', async (_name, op) => {
    const leaves = Array.from({ length: 400 }, (_, at) => shape(`leaf-${at}`, at, 0, 1, 1));
    use(
      [
        holder('group', 'frame', ['leaf'], {}),
        holder(
          'board-group',
          'frame',
          leaves.map((node) => node.id),
          {},
        ),
      ],
      [shape('leaf', 0, 0, 1, 1), ...leaves],
    );
    ws!.grant(['group', 'board-group']);
    const started = performance.now();
    const answer = await preview(Array.from({ length: 100 }, () => op));
    expect(answer).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    expect(answer.message).toContain('at most 25000 layers');
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe('what a granted definition hides', () => {
  const chip = () =>
    holder('chip', 'component', ['chip-label'], {
      x: 1700,
      width: 120,
      height: 32,
      fills: solid('#1d4ed8'),
    });
  const other = { id: 'other', type: 'instance', component: 'chip', x: 40, y: 40 };
  const widen: Command = {
    type: 'insert',
    parent: 'chip',
    nodes: [shape('wide', 0, 0, 500, 32, { fills: solid('#000000') })],
  };
  const chips = (locks: More) =>
    use(
      [
        { ...other, width: 120, height: 32 } as unknown as DesignNode,
        shape('note', 300, 40, 100, 24, locks),
      ].reverse(),
      [shape('chip-label', 8, 4, 100, 24, { fills: solid('#ffffff') })],
      {},
      [chip()],
    );

  it('is refused when it is locked', async () => {
    chips({ locks: { content: true } });
    ws!.grant([], { sharedDefinitions: ['chip'] });
    const answer = await preview([widen]);
    expect(answer).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    expect(reasons(answer)).toEqual(['note:locked']);
  });

  it('is named in the preview and the result when it is not', async () => {
    chips({});
    ws!.grant([], { sharedDefinitions: ['chip'] });
    const answer = await preview([widen]);
    expect(answer).toMatchObject({ ok: true, hidden: ['note'] });
    expect(answer.alsoChanges).toContain('other/wide');
    expect(await apply(answer)).toMatchObject({ ok: true, hidden: ['note'] });
  });

  it('is nothing for a change that stays within the instances', async () => {
    chips({});
    ws!.grant([], { sharedDefinitions: ['chip'] });
    const answer = await preview([set('chip-label', { fills: solid('#000000') })]);
    expect(answer).toMatchObject({ ok: true });
    expect(answer.hidden).toBeUndefined();
  });

  const veiled = (locks: More) =>
    use(
      [photo(locks), shape('veil', 100, 100, 400, 300, { fills: solid({ token: 'veil' }) })],
      [],
      { tokens: { veil: { type: 'color', value: '#00000000', modes: { dark: '#00000000' } } } },
    );
  const opaque = (mode?: string): Command => ({
    type: 'setToken',
    name: 'veil',
    token: {
      type: 'color',
      value: mode ? '#00000000' : '#000000',
      modes: { dark: mode ? '#000000' : '#00000000' },
    },
  });

  it.each([undefined, 'dark'])('counts for a token, in the %s mode too', async (mode) => {
    veiled({});
    ws!.grant([], { sharedDefinitions: ['token:veil'] });
    expect(await preview([opaque(mode)])).toMatchObject({ ok: true, hidden: ['photo'] });
    veiled({ locks: { style: true } });
    ws!.grant([], { sharedDefinitions: ['token:veil'] });
    expect(reasons(await preview([opaque(mode)]))).toEqual(['photo:locked']);
  });
});
