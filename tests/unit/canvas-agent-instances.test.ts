/** Instance overrides under a grant, locks of copies, and what a refusal names. */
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

function use(change: (document: DesignDocument) => void) {
  const document = cardDesign();
  change(document);
  ws.close();
  ws = workspace(document);
}
const lock = (id: string, locks: object) =>
  use((d) => Object.assign(d.nodes[id] as object, { locks }));
const hot = { overrides: { 'chip-label': { text: 'Hot' } } };
const badge = (overrides: object, id = 'badge-2'): DesignNode =>
  ({
    id,
    type: 'instance',
    component: 'chip',
    x: 16,
    y: 188,
    width: 120,
    height: 24,
    overrides,
  }) as DesignNode;

describe('instance overrides', () => {
  it('are set on a granted instance and written', async () => {
    ws.grant(['card']);
    const answer = await preview([set('badge', hot)]);
    expect(answer).toMatchObject({ ok: true });
    expect(await apply(answer)).toMatchObject({ ok: true });
    expect(ws.read().nodes.badge).toMatchObject(hot);
  });

  it('need the class of each field they change', async () => {
    ws.grant(['card'], { classes: ['content'] });
    expect(await preview([set('badge', hot)])).toMatchObject({ ok: true });
    const styled = { overrides: { 'chip-label': { opacity: 0.5 } } };
    expect(reasons(await preview([set('badge', styled)]))).toEqual(['badge/chip-label:class']);
    ws.close();
    ws = workspace();
    ws.grant(['card'], { classes: ['style'] });
    expect(reasons(await preview([set('badge', hot)]))).toEqual(['badge/chip-label:class']);
  });

  it('respect the locks of the instance and of the layer in the definition', async () => {
    for (const id of ['badge', 'chip-label', 'chip']) {
      lock(id, { content: true });
      ws.grant(['card']);
      expect(reasons(await preview([set('badge', hot)])).join()).toContain('locked');
    }
  });

  it('are refused outside the grant', async () => {
    ws.grant(['card']);
    expect(reasons(await preview([set('other-chip', hot)]))).toEqual(['other-chip:outside-grant']);
  });

  it('name only layers of the definition', async () => {
    ws.grant(['card']);
    const answer = await preview([set('badge', { overrides: { title: { text: 'x' } } })]);
    expect(reasons(answer)).toEqual(['badge/title:not-allowed']);
    expect(answer.rejected[0].message).toContain('chip-label');
  });

  it('follow the same rule on insert, re-insert and in variants', async () => {
    ws.grant(['card']);
    const insert = (node: DesignNode): Command => ({
      type: 'insert',
      parent: 'card',
      nodes: [node],
    });
    expect(await preview([insert(badge(hot.overrides))])).toMatchObject({ ok: true });
    expect(reasons(await preview([insert(badge({ title: { text: 'x' } }))]))).toEqual([
      'badge-2/title:not-allowed',
    ]);
    const again = await preview([
      { type: 'delete', id: 'badge' },
      insert({ ...(ws.read().nodes.badge as object), ...hot } as never),
    ]);
    expect(again).toMatchObject({ ok: true });
    expect(await variants([{ edits: [{ id: 'badge', props: hot }] }])).toMatchObject({ ok: true });

    lock('chip-label', { content: true });
    ws.grant(['card']);
    expect(reasons(await preview([insert(badge(hot.overrides))])).join()).toContain('locked');
    expect(reasons(await variants([{ edits: [{ id: 'badge', props: hot }] }])).join()).toContain(
      'locked',
    );
  });

  it('keep what a person overrode when a layer is made again', async () => {
    use((d) => {
      Object.assign(d.nodes.badge as object, hot);
      Object.assign(d.nodes['chip-label'] as object, { locks: { content: true } });
    });
    ws.grant(['card']);
    const answer = await preview([
      { type: 'delete', id: 'badge' },
      { type: 'insert', parent: 'card', index: 3, nodes: [ws.read().nodes.badge as DesignNode] },
    ]);
    expect(answer).toMatchObject({ ok: true });
  });

  it('are what a refused inner path is told to use', async () => {
    ws.grant(['card']);
    const answer = await preview([set('badge/chip-label', { text: 'Hot' })]);
    expect(answer.rejected[0].message).toContain('"overrides":{"chip-label"');
  });

  it('are shown by inspect', async () => {
    const answer = await ws.run({ action: 'inspect', file: 'cards.akdesign', ids: ['badge'] });
    expect(answer).toMatchObject({
      overridable: { badge: [{ id: 'chip-label', fields: expect.arrayContaining(['text']) }] },
    });
  });
});

describe('copies of layers that were put into a container by the batch', () => {
  const frame: Command = {
    type: 'insert',
    parent: 'card',
    nodes: [
      { id: 'wrap', type: 'frame', x: 0, y: 0, width: 260, height: 60, children: [] } as DesignNode,
    ],
  };
  const into: Command = { type: 'move', id: 'title', parent: 'wrap', index: 0 };
  const twice: Command[] = [
    frame,
    into,
    { type: 'duplicate', id: 'wrap' },
    { type: 'duplicate', id: 'title' },
  ];
  const nested: Command[] = [
    frame,
    { type: 'duplicate', id: 'title' },
    { type: 'move', id: 'title-c1', parent: 'wrap', index: 0 },
    { type: 'duplicate', id: 'wrap' },
  ];
  /** The id of the copy of the title inside the copy of the frame. */
  const inner = (ops: Command[]) => (ops === twice ? 'title-c1' : 'title-c2');

  for (const [name, ops] of [
    ['moved in', twice],
    ['copied and moved in', nested],
  ] as const) {
    it(`keep their locks when ${name}`, async () => {
      lock('title', { content: true });
      ws.grant(['card']);
      const answer = await preview([...ops, set(inner(ops), { text: 'CHANGED' })]);
      expect(reasons(answer)).toEqual([`${inner(ops)}:locked`]);
    });

    it(`can be edited when nothing locks them and were ${name}`, async () => {
      ws.grant(['card']);
      expect(await preview([...ops, set(inner(ops), { text: 'CHANGED' })])).toMatchObject({
        ok: true,
      });
    });
  }
});

describe('runs that are not whole', () => {
  it('are refused by naming what is missing', async () => {
    ws.grant(['card']);
    const answer = await preview([
      set('body', { runs: [{ start: 0, end: 2, href: 'https://x.example' }] }),
    ]);
    expect(answer.ok).toBe(false);
    expect(JSON.stringify(answer)).toContain('runs[0].textStyle');
  });

  it('are refused the same way in an override', async () => {
    ws.grant(['card']);
    const answer = await preview([
      set('badge', { overrides: { 'chip-label': { runs: [{ start: 0, end: 2 }] } } }),
    ]);
    expect(JSON.stringify(answer)).toContain('runs[0].textStyle');
  });
});
