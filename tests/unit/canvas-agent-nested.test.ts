/** What an instance carries for layers of other definitions, and the locks of copies. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classOfField } from '../../src/canvas/agent/classes.js';
import { OTHER_LAYER_FIELDS } from '../../src/canvas/agent/overrides.js';
import type { Command } from '../../src/design/commands/types.js';
import { type DesignDocument, type DesignNode, OVERRIDE_FIELDS } from '../../src/design/types.js';
import { KNOWN_TYPES, knownFields } from '../../src/design/validate.js';
import { cardCalls, cardDesign, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace;
const { preview, reasons } = cardCalls(() => ws);

/** The card design with a component `tile`, which holds an instance of `chip`. */
function tiles(change: (document: DesignDocument) => void = () => {}): DesignDocument {
  const document = cardDesign();
  document.children.push('tile');
  Object.assign(document.nodes, {
    tile: {
      id: 'tile',
      type: 'component',
      x: 1900,
      y: 0,
      width: 140,
      height: 50,
      children: ['inner'],
    },
    inner: { id: 'inner', type: 'instance', component: 'chip', x: 0, y: 0, width: 120, height: 32 },
  });
  change(document);
  return document;
}
const use = (change?: (document: DesignDocument) => void) => {
  ws?.close();
  ws = workspace(tiles(change));
};
const lock = (id: string, locks: object) => (d: DesignDocument) =>
  void Object.assign(d.nodes[id] as object, { locks });
beforeEach(() => use());
afterEach(() => ws.close());

const hacked = { text: 'HACKED', fills: [{ kind: 'solid', color: '#ff0000' }] };
const tile = (more: object): DesignNode =>
  ({
    id: 't1',
    type: 'instance',
    component: 'tile',
    x: 140,
    y: 150,
    width: 140,
    height: 50,
    ...more,
  }) as DesignNode;
const insert = (node: DesignNode): Command => ({ type: 'insert', parent: 'card', nodes: [node] });
const nested = (override: object, at = 'inner/chip-label') => ({ nested: [{ at, override }] });
const kept = (override: object, at = 'inner/chip-label') => ({ orphaned: [{ at, override }] });

describe.each([
  ['nested', nested],
  ['orphaned', kept],
])('%s overrides of an inserted instance', (_name, entries) => {
  it('need the class of each field', async () => {
    ws.grant(['card'], { classes: ['content'] });
    expect(await preview([insert(tile(entries({ text: 'Hot' })))])).toMatchObject({ ok: true });
    expect(reasons(await preview([insert(tile(entries(hacked)))]))).toEqual([
      't1/inner/chip-label:class',
    ]);
  });

  it.each(['chip-label', 'chip', 'inner', 'tile'])(
    'respect a lock on %s along the path',
    async (id) => {
      use(lock(id, { content: true }));
      ws.grant(['card']);
      expect(reasons(await preview([insert(tile(entries({ text: 'Hot' })))]))).toEqual([
        't1/inner/chip-label:locked',
      ]);
    },
  );

  it('name a layer the path reaches', async () => {
    ws.grant(['card']);
    for (const at of ['inner/title', 'title/chip-label', 'chip-label/inner']) {
      const answer = await preview([insert(tile(entries({ text: 'Hot' }, at)))]);
      expect(answer).toMatchObject({ ok: false });
      expect(answer.rejected?.[0]?.reason ?? answer.code).toBeDefined();
    }
  });
});

describe('entries an instance already holds', () => {
  const held = (d: DesignDocument) =>
    void Object.assign(d.nodes.badge as object, { component: 'tile', ...nested({ text: 'Set' }) });

  it('are carried when it is made again, and judged when they change', async () => {
    use((d) => {
      held(d);
      lock('chip-label', { content: true })(d);
    });
    ws.grant(['card']);
    const node = ws.read().nodes.badge as DesignNode;
    const again = (more: object): Command[] => [
      { type: 'delete', id: 'badge' },
      { type: 'insert', parent: 'card', index: 3, nodes: [{ ...node, ...more } as DesignNode] },
    ];
    expect(await preview(again({}))).toMatchObject({ ok: true });
    for (const more of [nested({ text: 'Other' }), { nested: [] }, kept({ text: 'Other' })])
      expect(reasons(await preview(again(more))).join()).toContain('locked');
  });
});

describe('a lock copied by the batch', () => {
  it('holds for overrides of the copy', async () => {
    use(lock('chip-label', { content: true }));
    ws.grant(['card'], { sharedDefinitions: ['chip'] });
    const answer = await preview([
      { type: 'duplicate', id: 'chip', parent: 'card' },
      insert({
        id: 'b2',
        type: 'instance',
        component: 'chip-c1',
        x: 0,
        y: 0,
        width: 120,
        height: 32,
        overrides: { 'chip-label-c1': { text: 'HACKED' } },
      } as DesignNode),
    ]);
    expect(reasons(answer)).toContain('b2/chip-label-c1:locked');
  });
});

describe('every field of every layer kind', () => {
  // What a field can carry of a layer other than the one that holds it. A field
  // added to the format fails here until it is entered in one of these.
  const OWN = [
    'id type name x y width height rotation flipX flipY opacity hidden locks fills strokes radius',
    'shadows constraints layoutItem motion children layout clip text textStyle runs align',
    'verticalAlign shape sides ratio subpaths fillRule fit crop alt',
  ];
  /** Names something else, and shows or opens it, without changing how it is. */
  const REFERS = ['links', 'component', 'asset', 'ref', 'preview'];
  /** Draws nothing. */
  const SILENT = ['part', 'variant'];

  it('is decided', () => {
    const decided = new Set([
      ...OWN.join(' ').split(' '),
      ...REFERS,
      ...SILENT,
      ...OTHER_LAYER_FIELDS,
    ]);
    const open = KNOWN_TYPES.flatMap((type) =>
      [...knownFields(type)].filter((f) => !decided.has(f)).map((f) => `${type}.${f}`),
    );
    expect(open).toEqual([]);
    expect([...OTHER_LAYER_FIELDS].sort()).toEqual(['nested', 'orphaned', 'overrides']);
  });

  it('that an override can set has a class', () => {
    expect(OVERRIDE_FIELDS.filter((f) => f !== 'runs' && !classOfField(f))).toEqual([]);
  });
});

describe('inspect of an instance with more layers than it lists', () => {
  it('says how many there are and how to read the rest', async () => {
    use((d) => {
      const chip = d.nodes.chip as unknown as { children: string[] };
      for (let at = 0; at < 24; at += 1) {
        const id = `line-${at}`;
        chip.children.push(id);
        d.nodes[id] = {
          id,
          type: 'text',
          text: 'x',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
        } as DesignNode;
      }
    });
    const answer = await ws.run({ action: 'inspect', file: 'cards.akdesign', ids: ['badge'] });
    expect((answer.overridable as Record<string, unknown[]>).badge).toHaveLength(20);
    expect(answer.overridableMore).toEqual({
      badge: { total: 25, next: { action: 'inspect', file: 'cards.akdesign', under: 'chip' } },
    });
    const short = await ws.run({ action: 'inspect', file: 'cards.akdesign', ids: ['inner'] });
    expect(short.overridableMore).toBeDefined();
  });
});
