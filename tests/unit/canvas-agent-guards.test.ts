/** What an edit under a grant must never do, and what an answer must never claim. */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { grantsFor } from '../../src/canvas/agent/grants.js';
import { createCanvasService } from '../../src/canvas/agent/service.js';
import { createAgentState } from '../../src/canvas/agent/state.js';
import { nodeIo } from '../../src/canvas/studio/studio-files.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode, TextNode } from '../../src/design/types.js';
import { cardDesign, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace;
beforeEach(() => {
  ws = workspace();
});
afterEach(() => ws.close());

const FILE = 'cards.akdesign';
type Answer = Record<string, any>;
const preview = async (ops: Command[], more: Record<string, unknown> = {}): Promise<Answer> =>
  ws.run({ action: 'preview', file: FILE, baseRevision: ws.revision(), ops, ...more });
const apply = async (answer: Answer, more: Record<string, unknown> = {}): Promise<Answer> =>
  ws.run({
    action: 'apply',
    file: FILE,
    proposalId: answer.proposalId,
    baseRevision: answer.baseRevision,
    confirm: true,
    ...more,
  });
const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const textOf = (id: string) => (ws.read().nodes[id] as TextNode).text;
const reasons = (answer: Answer) =>
  ((answer.rejected ?? []) as Array<{ reason: string; objectId?: string }>).map(
    (entry) => `${entry.objectId}:${entry.reason}`,
  );

/** Replace the workspace with a changed fixture. */
function use(change: (document: DesignDocument) => void) {
  const document = cardDesign();
  change(document);
  ws.close();
  ws = workspace(document);
}
const patch = (document: DesignDocument, id: string, fields: object) => {
  document.nodes[id] = { ...document.nodes[id], ...fields } as DesignNode;
};

describe('a granted shared definition', () => {
  const grow = [set('heading', { height: 120 })];

  it('does not excuse a move it did not cause', async () => {
    for (const shared of ['token:ink', 'token:surface', 'chip']) {
      ws.grant(['heading'], { sharedDefinitions: [shared] });
      const answer = await preview(grow, {
        grantId: ws.grant(['heading'], { sharedDefinitions: [shared] }),
      });
      expect(reasons(answer)).toContain('caption:indirect');
    }
  });

  it('does not excuse an instance that an unrelated edit pushes', async () => {
    use((d) => {
      (d.nodes.stack as unknown as { children: string[] }).children = ['heading', 'inst'];
      delete d.nodes.caption;
      d.nodes.inst = {
        id: 'inst',
        type: 'instance',
        component: 'chip',
        x: 0,
        y: 40,
        width: 120,
        height: 32,
      };
    });
    ws.grant(['heading'], { sharedDefinitions: ['chip'] });
    expect(reasons(await preview(grow))).toContain('inst:indirect');
  });

  it('still excuses what it causes, and says which', async () => {
    use((d) => {
      (d.nodes.stack as unknown as { children: string[] }).children = ['inst', 'caption'];
      delete d.nodes.heading;
      d.nodes.inst = {
        id: 'inst',
        type: 'instance',
        component: 'chip',
        x: 0,
        y: 0,
        width: 120,
        height: 32,
      };
    });
    ws.grant(['card'], { sharedDefinitions: ['token:brand'] });
    const answer = await preview([
      { type: 'setToken', name: 'brand', token: { type: 'color', value: '#000000' } },
    ]);
    expect(answer).toMatchObject({ ok: true });
    expect(answer.alsoChanges).toContain('other-chip');
  });
});

describe('deleting a layer and inserting the same id', () => {
  const replace = (fields: object): Command[] => [
    { type: 'delete', id: 'title' },
    {
      type: 'insert',
      parent: 'card',
      index: 0,
      nodes: [{ ...cardDesign().nodes.title, ...fields } as DesignNode],
    },
  ];

  it('counts as everything it changes', async () => {
    ws.grant(['card'], { classes: ['content'] });
    const answer = await preview(
      replace({ x: 100, textStyle: { fontSize: 40, color: '#ff0000' } }),
    );
    expect(answer).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    expect(reasons(answer)).toEqual(['title:class']);
    expect(await preview(replace({ text: 'Only words' }))).toMatchObject({ ok: true });
  });

  it('counts a new place among its siblings as geometry', async () => {
    ws.grant(['card'], { classes: ['content'] });
    const [remove, insert] = replace({});
    const answer = await preview([
      remove as Command,
      { ...(insert as object), index: 1 } as Command,
    ]);
    expect(reasons(answer)).toContain('title:class');
  });

  it('does not shed a lock', async () => {
    use((d) => patch(d, 'title', { locks: { content: true } }));
    ws.grant(['card']);
    const { locks: _, ...bare } = cardDesign().nodes.title as DesignNode;
    const answer = await preview([
      { type: 'delete', id: 'title' },
      { type: 'insert', parent: 'card', index: 0, nodes: [bare as DesignNode] },
    ]);
    expect(answer).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
  });
});

describe('the locks of a copy', () => {
  it('hold when another copy in the batch cannot be made on its own', async () => {
    use((d) => patch(d, 'title', { locks: { content: true, geometry: true, style: true } }));
    ws.grant(['card']);
    const before = ws.text();
    const answer = await preview([
      { type: 'insert', parent: 'card', nodes: [{ ...words('tmp'), y: 190 }] },
      { type: 'duplicate', id: 'tmp' },
      { type: 'duplicate', id: 'title' },
      set('title-c1', { text: 'CHANGED', x: 100 }),
    ]);
    expect(answer).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    expect(reasons(answer)).toContain('title-c1:locked');
    expect(ws.text()).toBe(before);
  });

  it('are those of its source when it is a copy of a copy', async () => {
    use((d) => patch(d, 'title', { locks: { content: true } }));
    ws.grant(['card']);
    const answer = await preview([
      { type: 'duplicate', id: 'title' },
      { type: 'duplicate', id: 'title-c1' },
      set('title-c2', { text: 'CHANGED' }),
    ]);
    expect(reasons(answer)).toContain('title-c2:locked');
  });
});

const words = (id: string): DesignNode => ({
  id,
  type: 'text',
  text: id,
  textStyle: { fontSize: 16, color: '#000000' },
  x: 0,
  y: 0,
  width: 100,
  height: 24,
});

describe('a replayed apply', () => {
  const retitle = () => preview([set('title', { text: 'Summer' })]);

  it('writes again after the change was undone', async () => {
    ws.grant(['card']);
    const before = ws.read();
    const first = await retitle();
    expect(await apply(first)).toMatchObject({ ok: true });
    ws.write(before);
    const second = await retitle();
    expect(
      await ws.run({ action: 'diff', file: FILE, proposalId: second.proposalId }),
    ).toMatchObject({ applied: false });
    const applied = await apply(second);
    expect(applied).toMatchObject({ ok: true });
    expect(applied.replay).toBeUndefined();
    expect(textOf('title')).toBe('Summer');
  });

  it('writes again after an undo even with the same idempotency key', async () => {
    ws.grant(['card']);
    const before = ws.read();
    const first = await retitle();
    await apply(first, { idempotencyKey: 'k' });
    ws.write(before);
    const again = await apply(first, { idempotencyKey: 'k' });
    expect(again).toMatchObject({ ok: true });
    expect(again.replay).toBeUndefined();
    expect(textOf('title')).toBe('Summer');
  });

  it('answers a keyed retry while the write is still in the file', async () => {
    ws.grant(['card']);
    const first = await retitle();
    await apply(first, { idempotencyKey: 'k' });
    const later = ws.read();
    patch(later, 'note', { text: 'A person wrote this' });
    ws.write(later);
    expect(await apply(first, { idempotencyKey: 'k' })).toMatchObject({ ok: true, replay: true });
    // Without the key nothing says this is a retry, so nothing is claimed.
    expect(await apply(first)).toMatchObject({ ok: false, code: 'DOC_CONFLICT' });
  });

  it('claims nothing for a change a person made by hand', async () => {
    ws.grant(['card']);
    const answer = await retitle();
    const same = ws.read();
    patch(same, 'title', { text: 'Summer' });
    ws.write(same);
    expect(await apply(answer)).toMatchObject({ ok: false, code: 'DOC_CONFLICT' });
  });

  it('says so when nothing changes', async () => {
    ws.grant(['card']);
    const answer = await preview([set('title', { text: 'Spring sale' })]);
    expect(await apply(answer)).toMatchObject({ ok: true, changed: 0, unchanged: true });
  });

  it('makes a removed file again for the same key', async () => {
    const make = () =>
      ws.run({ action: 'create', file: 'new.akdesign', idempotencyKey: 'c' }) as Promise<Answer>;
    await make();
    expect(await make()).toMatchObject({ ok: true, replay: true });
    rmSync(join(ws.root, 'new.akdesign'));
    const again = await make();
    expect(again).toMatchObject({ ok: true });
    expect(again.replay).toBeUndefined();
    expect(existsSync(join(ws.root, 'new.akdesign'))).toBe(true);
  });
});

describe('two writers', () => {
  it('does not replay into another design given the same name', async () => {
    ws.grant(['card']);
    const answer = await preview([{ type: 'delete', id: 'body' } as Command]);
    expect(answer).toMatchObject({ ok: true });
    expect(await apply(answer, { idempotencyKey: 'k' })).toMatchObject({ ok: true });
    const other = cardDesign();
    other.id = 'design-other';
    delete other.nodes.body;
    patch(other, 'card', { children: ['title', 'rule', 'badge'], name: 'Other' });
    ws.write(other);
    const retry = await apply(answer, { idempotencyKey: 'k' });
    expect(retry).toMatchObject({ ok: false, code: 'DOC_CONFLICT' });
  });

  it('never both succeed over the same revision', async () => {
    ws.grant(['card']);
    const first = await preview([set('title', { text: 'First' })]);
    const second = await preview([set('body', { text: 'Second' })]);
    let racing: Promise<Answer> | undefined;
    // The second apply starts after the first has looked at the file for the
    // last time and before it renames over it.
    const service = createCanvasService({
      root: ws.root,
      home: ws.home,
      io: {
        ...nodeIo,
        replace: (file, text, check) =>
          nodeIo.replace(file, text, () => {
            check();
            racing = apply(second);
          }),
      },
    });
    const one = await service.run({
      action: 'apply',
      file: FILE,
      proposalId: first.proposalId,
      baseRevision: first.baseRevision,
      confirm: true,
    });
    expect(one).toMatchObject({ ok: true });
    expect(await racing).toMatchObject({ ok: false, code: 'DOC_CONFLICT' });
    expect([textOf('title'), textOf('body')]).toEqual(['First', 'Everything for the garden']);
  });
});

describe('a one-time grant', () => {
  const held = () => grantsFor(createAgentState(ws.home), join(ws.root, FILE), ws.read());

  it('stays ended when the file returns to its revision', async () => {
    ws.grant(['card'], { once: true });
    const before = ws.read();
    expect(await apply(await preview([set('title', { text: 'Once' })]))).toMatchObject({
      ok: true,
    });
    ws.write(before);
    expect(held()).toEqual([]);
    expect(await preview([set('title', { text: 'Twice' })])).toMatchObject({
      code: 'DOC_FORBIDDEN',
    });
  });

  it('is not spent by a dry run', async () => {
    ws.grant(['card'], { once: true });
    const answer = await preview([set('title', { text: 'Once' })]);
    await apply(answer, { dryRun: true, confirm: undefined });
    expect(held()).toHaveLength(1);
  });
});

describe('links in text runs', () => {
  const linked = (href?: string) => [
    set('title', { runs: [{ start: 0, end: 6, textStyle: {}, ...(href ? { href } : {}) }] }),
  ];

  it('are content, not style', async () => {
    ws.grant(['title'], { classes: ['style'] });
    expect(reasons(await preview(linked('https://example.com')))).toEqual(['title:class']);
    const content = ws.grant(['title'], { classes: ['content'] });
    expect(await preview(linked('https://example.com'), { grantId: content })).toMatchObject({
      ok: true,
    });
  });

  it('leave run styling to the style class', async () => {
    ws.grant(['title'], { classes: ['content'] });
    const answer = await preview([
      set('title', { runs: [{ start: 0, end: 6, textStyle: { fontSize: 30 } }] }),
    ]);
    expect(reasons(answer)).toEqual(['title:class']);
  });
});

describe('covering layers outside the grant', () => {
  it('refuses a restack that brings a granted layer over one outside', async () => {
    // Two granted frames in one place, with a layer outside the grant between.
    const at = { x: 700, y: 400, width: 200, height: 100 };
    const fill = (color: string) => [{ kind: 'solid' as const, color }];
    use((d) => {
      (d.nodes.board as unknown as { children: string[] }).children.push('low', 'mark', 'high');
      d.nodes.low = { id: 'low', type: 'frame', ...at, children: ['tag'] };
      d.nodes.tag = {
        id: 'tag',
        type: 'shape',
        shape: 'rectangle',
        x: 10,
        y: 10,
        width: 100,
        height: 60,
        fills: fill('#ffffff'),
      };
      d.nodes.mark = { ...d.nodes.tag, id: 'mark', x: 720, y: 420, fills: fill('#111111') };
      d.nodes.high = { id: 'high', type: 'frame', ...at, children: [] };
    });
    ws.grant(['low', 'high']);
    const answer = await preview([{ type: 'move', id: 'tag', parent: 'high', index: 0 }]);
    expect(reasons(answer)).toEqual(['tag:covers']);
  });

  it('refuses a fill that newly hides what lies under a clear frame', async () => {
    use((d) => {
      (d.nodes.board as unknown as { children: string[] }).children.unshift('mark');
      d.nodes.mark = {
        id: 'mark',
        type: 'shape',
        shape: 'rectangle',
        x: 420,
        y: 60,
        width: 80,
        height: 40,
        fills: [{ kind: 'solid', color: '#111111' }],
      };
    });
    ws.grant(['stack']);
    const answer = await preview([set('stack', { fills: [{ kind: 'solid', color: '#ffffff' }] })]);
    expect(reasons(answer)).toEqual(['stack:covers']);
  });

  const big = {
    x: 0,
    y: 0,
    width: 1600,
    height: 900,
    fills: [{ kind: 'solid', color: '#000000' }],
  };

  it('refuses a copy enlarged over them', async () => {
    ws.grant(['other-chip']);
    const answer = await preview([
      { type: 'duplicate', id: 'other-chip' },
      set('other-chip-c1', big),
    ]);
    expect(answer).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    expect(reasons(answer)).toContain('other-chip-c1:covers');
  });

  it('refuses a granted layer moved onto one painted below it', async () => {
    ws.grant(['other-chip']);
    expect(reasons(await preview([set('other-chip', { x: 40, y: 400 })]))).toContain(
      'other-chip:covers',
    );
  });

  it('allows a copy beside its source and moves over empty space', async () => {
    ws.grant(['other-chip']);
    expect(await preview([{ type: 'duplicate', id: 'other-chip' }])).toMatchObject({ ok: true });
    expect(await preview([set('other-chip', { x: 700, y: 600 })])).toMatchObject({ ok: true });
  });

  it('allows growth over a layer that lies behind the whole frame', async () => {
    use((d) => {
      d.nodes.backdrop = {
        id: 'backdrop',
        type: 'shape',
        shape: 'rectangle',
        x: 0,
        y: 0,
        width: 1600,
        height: 900,
        fills: [{ kind: 'solid', color: '#eeeeee' }],
      };
      (d.nodes.board as unknown as { children: string[] }).children.unshift('backdrop');
    });
    ws.grant(['other-chip']);
    expect(await preview([set('other-chip', { width: 200 })])).toMatchObject({ ok: true });
  });
});

describe('variants', () => {
  const variants = async (list: unknown, objectId = 'card'): Promise<Answer> =>
    ws.run({
      action: 'variants',
      file: FILE,
      objectId,
      baseRevision: ws.revision(),
      variants: list,
    });
  const retitle = (text: string) => ({ edits: [{ id: 'title', props: { text } }] });
  type Box = { x: number; y: number; width: number; height: number };
  const overlaps = (a: Box, b: Box) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  it('need only the classes of their edits', async () => {
    ws.grant(['card'], { classes: ['content'] });
    expect(await variants([retitle('One'), retitle('Two')])).toMatchObject({ ok: true });
  });

  it('name what the agent sent when refused', async () => {
    ws.grant(['card'], { classes: ['content'] });
    const answer = await variants([
      retitle('One'),
      { edits: [{ id: 'title', props: { opacity: 0.5 } }] },
    ]);
    expect(answer.rejected).toEqual([
      expect.objectContaining({ variant: 2, objectId: 'title', reason: 'class' }),
    ]);
    expect(answer.rejected[0]).not.toHaveProperty('op');
  });

  it('name the variant and the source layer a lock refuses', async () => {
    ws.grant(['card']);
    const locked = await variants([{ edits: [{ id: 'rule', props: { width: 10 } }] }]);
    expect(locked.rejected).toEqual([
      expect.objectContaining({ variant: 1, objectId: 'rule', reason: 'locked' }),
    ]);
  });

  it('go where nothing is, also the second time', async () => {
    ws.grant(['card']);
    const eight = Array.from({ length: 4 }, (_, at) => retitle(`V${at}`));
    for (let round = 0; round < 2; round += 1) {
      const answer = await variants(eight);
      expect(await apply(answer)).toMatchObject({ ok: true });
    }
    const { nodes } = ws.read();
    const onBoard = (nodes.board as unknown as { children: string[] }).children.map(
      (id) => nodes[id] as DesignNode,
    );
    const copies = onBoard.filter((node) => node.id.startsWith('card-c'));
    expect(copies).toHaveLength(8);
    for (const copy of copies) {
      expect(onBoard.filter((other) => other !== copy && overlaps(copy, other))).toEqual([]);
      expect(copy.x).toBeGreaterThanOrEqual(0);
      expect(copy.x + copy.width).toBeLessThanOrEqual(1600);
      expect(copy.y + copy.height).toBeLessThanOrEqual(900);
    }
  });

  it('refuse when the frame has no room', async () => {
    use((d) => patch(d, 'board', { width: 660, height: 500 }));
    ws.grant(['card']);
    const answer = await variants(Array.from({ length: 8 }, () => retitle('x')));
    expect(answer).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    expect(answer.message).toContain('room');
  });

  it('refuse an entry that is not a list of edits', async () => {
    ws.grant(['card']);
    for (const bad of [
      { props: { text: 'x' } },
      {},
      { edits: [{ id: 'title', text: 'x' }] },
      { edits: [{ id: 'title' }] },
    ])
      expect(await variants([bad])).toMatchObject({ ok: false, code: 'DOC_BAD_REQUEST' });
  });
});

describe('what a person can read before applying', () => {
  it('shows what an added layer holds', async () => {
    ws.grant(['card']);
    const answer = await preview([
      {
        type: 'insert',
        parent: 'card',
        nodes: [{ ...words('extra'), y: 190, text: 'Hello there' }],
      },
    ]);
    const added = answer.diff.entries.find((e: { id: string }) => e.id === 'extra');
    expect(added).toMatchObject({
      change: 'added',
      fields: { type: { to: 'text' }, text: { to: 'Hello there' }, y: { to: 190 } },
    });
  });

  it('says what to do about a refusal', async () => {
    ws.grant(['card'], { classes: ['content'] });
    for (const ops of [
      [set('note', { text: 'x' })],
      [set('title', { x: 0 })],
      [set('chip-label', { text: 'x' })],
    ])
      expect((await preview(ops)).message).toContain('ak-render canvas grant');
    ws.grant(['heading']);
    const answer = await preview([set('title', { text: 'x' })]);
    expect(answer.message).toContain('grantId');
    const granted = ws.grant(['card']);
    const locked = await preview([set('rule', { width: 10 })], { grantId: granted });
    expect(locked.message).toContain('unlock');
    const ready = await preview([set('title', { text: 'x' })], { grantId: granted });
    expect((await apply(ready, { confirm: undefined })).message).toContain('--yes');
  });

  it('keeps the selection readable when the granted layers are large', async () => {
    use((d) => {
      const board = d.nodes.board as unknown as { children: string[] };
      for (let at = 0; at < 24; at += 1) {
        d.nodes[`long-${at}`] = { ...words(`long-${at}`), text: 'word '.repeat(700), y: 600 };
        board.children.push(`long-${at}`);
      }
    });
    ws.grant(Array.from({ length: 24 }, (_, at) => `long-${at}`));
    const answer = (await ws.run({ action: 'selection', file: FILE })) as Answer;
    expect(answer).toMatchObject({ ok: true, selection: { total: 24 } });
    expect(answer.selection.objectIds).toHaveLength(24);
    expect(answer.nodes.length).toBeGreaterThan(0);
    expect(answer.omitted.length).toBe(24 - answer.nodes.length);
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThanOrEqual(48 * 1024);
  });

  it('previews and audits text with many drifted runs', async () => {
    use((d) =>
      patch(d, 'body', {
        text: 'ab'.repeat(900),
        height: 600,
        runs: Array.from({ length: 900 }, (_, at) => ({
          start: at * 2,
          end: at * 2 + 1,
          textStyle: { color: '#121927' },
        })),
      }),
    );
    ws.grant(['card']);
    expect(await preview([{ type: 'duplicate', id: 'body' }])).toMatchObject({ ok: true });
    for (const more of [{}, { ids: ['body'] }])
      expect(await ws.run({ action: 'audit', file: FILE, ...more })).toMatchObject({ ok: true });
  });
});
