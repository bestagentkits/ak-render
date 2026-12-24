/** Releases that move layers between components, and what kept things need. */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type Library, planLibrary } from '../../src/canvas/library/index.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, InstanceNode } from '../../src/design/index.js';
import { expandNode, serializeDesign } from '../../src/design/index.js';
import { validateDesign } from '../../src/design/validate.js';
import {
  box,
  design,
  instance,
  library,
  page,
  run,
  source,
  take,
  taken,
} from './canvas-library-fixture.js';

const texts = (doc: DesignDocument, id: string): string[] => {
  const expanded = expandNode(doc, id);
  if (!expanded.ok) throw new Error('cannot expand');
  const out: string[] = [];
  const walk = (at: typeof expanded.root) => {
    if (at.node.type === 'text') out.push((at.node as { text: string }).text);
    at.children.forEach(walk);
  };
  walk(expanded.root);
  return out;
};
const held = (doc: DesignDocument, id: string) => doc.nodes[id] as InstanceNode;

/** The design without the record of the release it held before. */
const lasting = (doc: DesignDocument) =>
  serializeDesign({
    ...doc,
    libraries: doc.libraries?.map(({ previous: _previous, ...use }) => use),
  } as DesignDocument);

const release = (commands: Command[]): Library => library(run(source(), commands), { release: 2 });
const moved = (id: string, parent: string): Command => ({ type: 'move', id, parent });
const pill: Command[] = [
  {
    type: 'insert',
    parent: null,
    nodes: [{ id: 'pill', type: 'component', ...box(0, 400, 60, 20), children: [] }],
  },
  moved('dot', 'pill'),
  { type: 'delete', id: 'tag' },
];

/** Takes release 2 and goes back, checking both against what a release promises. */
function there(before: DesignDocument, two: Library) {
  const up = take(before, two);
  const updated = up.document as DesignDocument;
  expect(validateDesign(updated).filter((d) => d.severity === 'error')).toEqual([]);
  const down = take(updated, library(), { rollback: true });
  expect(lasting(down.document as DesignDocument)).toBe(lasting(before));
  return { up, updated };
}

describe('a release that moves a layer between components', () => {
  it('follows it where the instance still shows it', () => {
    const { up, updated } = there(page(), release([moved('title', 'button')]));
    expect(up.preview.overrides.orphaned).toEqual([]);
    expect(up.preview.overrides.kept).toContainEqual({ instance: 'hero', at: 'ui:cta/ui:title' });
    expect(texts(updated, 'hero')).toContain('Gói gia đình');
  });

  it('keeps the override aside where the instance no longer shows it', () => {
    const { up, updated } = there(page(), release([moved('label', 'card')]));
    expect(up.preview.overrides.kept).toContainEqual({ instance: 'hero', at: 'ui:label' });
    expect(held(updated, 'hero').orphaned).toBeUndefined();
  });

  it('takes it into an added component', () => {
    const { up, updated } = there(page(), release(pill));
    // The badge is shown, so it stays, and its layer now belongs to the new component.
    expect(up.preview.missing).toContainEqual(
      expect.objectContaining({ kind: 'component', id: 'ui:tag' }),
    );
    expect(updated.nodes['ui:pill']).toMatchObject({ children: ['ui:dot'] });
    expect(expandNode(updated, 'flag').ok).toBe(true);
  });

  it('takes it out of a removed component nothing shows', () => {
    const before = run(page(), [{ type: 'delete', id: 'flag' }]);
    const { updated } = there(before, release(pill));
    expect(updated.nodes['ui:tag']).toBeUndefined();
    expect(updated.nodes['ui:pill']).toMatchObject({ children: ['ui:dot'] });
  });

  it('takes a component that became a layer of another', () => {
    const two = release([moved('tag', 'card')]);
    const { updated } = there(page(), two);
    expect(expandNode(updated, 'flag').ok).toBe(true);
    expect(expandNode(updated, 'hero').ok).toBe(true);
  });
});

/** A library with a font token and one that aliases another, and a design using them. */
function branded(extra: object) {
  const face = {
    mime: 'font/woff2',
    family: 'Brand Sans',
    weight: 400,
    fontStyle: 'normal',
    sha256: createHash('sha256').update(Buffer.from('wOF2')).digest('hex'),
    size: 4,
    data: 'd09GMg==',
  };
  const component = [
    { id: 'chip', type: 'component', ...box(), children: ['word'] },
    { id: 'word', type: 'text', ...box(), text: 'x' },
  ] as never;
  const one = library(
    design(component, ['chip'], extra === null ? {} : { ...extra, assets: { f: face } }),
    {},
  );
  const two = library(design(component, ['chip']), { release: 2 });
  const empty = design(
    [{ id: 'board', type: 'artboard', ...box(0, 0, 800, 600), children: [] }],
    ['board'],
  );
  return { one, two, start: taken(empty, one) };
}

describe('what a kept token names', () => {
  it('keeps the font file of a kept font token', () => {
    const { two, start } = branded({
      tokens: { face: { type: 'font', value: 'Brand Sans' } },
    });
    const own = run(start, [
      {
        type: 'insert',
        parent: 'board',
        nodes: [
          {
            id: 'mine',
            type: 'text',
            ...box(),
            text: 'Của tôi',
            textStyle: { fontFamily: { token: 'face' } },
          },
        ],
      },
    ]);
    const plan = take(own, two);
    expect(plan.document?.assets).toHaveProperty(['ui:f']);
    expect(plan.preview.missing).toContainEqual(
      expect.objectContaining({ kind: 'asset', id: 'ui:f' }),
    );
    expect(plan.preview.changed.removed).toEqual([]);
  });

  it('keeps what an edited token aliases', () => {
    const { two, start } = branded({
      tokens: {
        base: { type: 'color', value: '#111111' },
        extra: { type: 'color', value: { token: 'base' } },
      },
    });
    const edited = run(start, [
      {
        type: 'setToken',
        name: 'extra',
        token: { type: 'color', value: { token: 'base' }, modes: { dark: { token: 'base' } } },
      },
    ]);
    for (const discardLocalEdits of [false, true]) {
      const plan = planLibrary(edited, two, { discardLocalEdits });
      expect(plan.blocked).toBeUndefined();
      expect(plan.document?.tokens).toHaveProperty('base');
      expect(plan.preview.missing.map((m) => m.id).sort()).toEqual(['base', 'extra']);
    }
  });
});

/** Two libraries, each with a colour that has a `dark` value. */
function shared(owner: 'library' | 'design') {
  const colour = (name: string, mode: string) => ({
    tokens: { [name]: { type: 'color', value: '#ffffff', modes: { [mode]: '#000000' } } },
  });
  const part = (name: string) =>
    [
      { id: 'c', type: 'component', ...box(), children: ['bg'] },
      {
        id: 'bg',
        type: 'shape',
        ...box(),
        shape: 'rectangle',
        fills: [{ kind: 'solid', color: { token: name } }],
      },
    ] as never;
  const make = (id: string, name: string, mode: string, n: number) =>
    library(design(part(name), ['c'], colour(name, mode)), { id, release: n });
  const empty = design(
    [{ id: 'board', type: 'artboard', ...box(0, 0, 800, 600), children: [] }],
    ['board'],
    owner === 'design' ? colour('own', 'dark') : {},
  );
  let start = taken(empty, make('b', 'b-bg', 'dark', 1));
  if (owner === 'library') start = taken(start, make('a', 'a-bg', 'dark', 1));
  start = run(start, [
    { type: 'insert', parent: 'board', nodes: [instance('ib', 'b:c')] },
    { type: 'setMode', mode: 'dark' },
  ]);
  return { start, one: make('b', 'b-bg', 'dark', 1), two: make('b', 'b-bg', 'night', 2) };
}

describe('a mode the release no longer has', () => {
  it.each(['library', 'design'] as const)(
    'is named with the colours that change, though the %s still has it',
    (owner) => {
      const { start, one, two } = shared(owner);
      const plan = take(start, two);
      expect(plan.preview).toMatchObject({
        droppedMode: 'dark',
        modeCleared: false,
        fallbackTokens: ['b-bg'],
      });
      expect(plan.document?.mode).toBe('dark');
      const back = take(plan.document as DesignDocument, one, { rollback: true });
      expect(lasting(back.document as DesignDocument)).toBe(lasting(start));
    },
  );

  it('is cleared when nothing has it, and chosen again on the way back', () => {
    const { start, one, two } = shared('library');
    const only = run(start, [{ type: 'setLibrary', id: 'a', library: null }]);
    const bare = run(only, [
      { type: 'setToken', name: 'a-bg', token: null },
      { type: 'delete', id: 'a:c' },
    ]);
    const plan = take(bare, two);
    expect(plan.preview).toMatchObject({ droppedMode: 'dark', modeCleared: true });
    expect(plan.document?.mode).toBeUndefined();
    const back = take(plan.document as DesignDocument, one, { rollback: true });
    expect(back.preview.restoredMode).toBe('dark');
    expect(back.document?.mode).toBe('dark');
  });
});
