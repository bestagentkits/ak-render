/** Components defined inside components, and layers that refer to one another. */
import { describe, expect, it } from 'vitest';
import { type Library, planLibrary } from '../../src/canvas/library/index.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode, InstanceNode } from '../../src/design/index.js';
import { serializeDesign } from '../../src/design/index.js';
import { validateDesign } from '../../src/design/validate.js';
import { box, design, instance, library, run, take, taken } from './canvas-library-fixture.js';

const dot = (id: string, extra: object = {}): DesignNode =>
  ({ id, type: 'shape', ...box(0, 0, 8, 8), shape: 'ellipse', ...extra }) as DesignNode;
const holder = (id: string, type: string, children: string[], extra: object = {}): DesignNode =>
  ({ id, type, ...box(), children, ...extra }) as DesignNode;
const title: DesignNode = { id: 'title', type: 'text', ...box(), text: 'Gói' } as DesignNode;

/** A card whose chip is, or is not, a component of its own. */
const card = (chip: 'component' | 'group' | 'none') =>
  design(
    [
      holder('card', 'component', chip === 'none' ? ['title'] : ['title', 'chip']),
      title,
      ...(chip === 'none' ? [] : [holder('chip', chip, ['dot']), dot('dot')]),
    ],
    ['card'],
  );

const at = (doc: DesignDocument, release: number): Library => library(doc, { release });
const page = (from: Library, ...shown: string[]): DesignDocument =>
  run(
    taken(design([holder('board', 'artboard', [], { width: 800, height: 600 })], ['board']), from),
    shown.map(
      (component, i): Command => ({
        type: 'insert',
        parent: 'board',
        nodes: [instance(`shown${i}`, component)],
      }),
    ),
  );
const valid = (doc: DesignDocument) =>
  expect(validateDesign(doc).filter((d) => d.severity === 'error')).toEqual([]);
const shows = (doc: DesignDocument, id: string) => (doc.nodes[id] as InstanceNode).component;
const lasting = (doc: DesignDocument) =>
  serializeDesign({
    ...doc,
    libraries: doc.libraries?.map(({ previous: _previous, ...use }) => use),
  } as DesignDocument);

describe('a nested component a release takes away', () => {
  it.each(['none', 'group'] as const)('stays while shown, when it becomes %s', (next) => {
    const before = page(at(card('component'), 1), 'ui:chip');
    const up = take(before, at(card(next), 2));
    const updated = up.document as DesignDocument;
    valid(updated);
    expect(up.preview.missing).toContainEqual({
      kind: 'component',
      id: 'ui:chip',
      reason: 'removed-from-library',
    });
    const kept = shows(updated, 'shown0');
    expect(updated.nodes[kept]?.type).toBe('component');
    expect(updated.children).toContain(kept);
    // Going back puts the component where it was and the instance on it.
    const back = take(updated, at(card('component'), 1), { rollback: true });
    expect(lasting(back.document as DesignDocument)).toBe(lasting(before));
  });

  it('stays while shown, when going back to a release without it', () => {
    const one = at(card('none'), 1);
    const before = taken(page(one), at(card('component'), 2));
    const placed = run(before, [
      { type: 'insert', parent: 'board', nodes: [instance('mine', 'ui:chip')] },
    ]);
    const down = take(placed, one, { rollback: true });
    const rolled = down.document as DesignDocument;
    valid(rolled);
    expect(down.preview.missing).toContainEqual({
      kind: 'component',
      id: 'ui:chip',
      reason: 'removed-from-library',
    });
    expect(rolled.nodes[shows(rolled, 'mine')]?.type).toBe('component');
  });

  it('goes with the card when nothing shows it', () => {
    const before = page(at(card('component'), 1), 'ui:card');
    const updated = taken(before, at(card('none'), 2));
    expect(updated.nodes['ui:chip']).toBeUndefined();
    expect(updated.nodes['ui:dot']).toBeUndefined();
  });

  it('takes its ids back when going back over a release that moved an edited one inside', () => {
    const release = (moved: boolean) =>
      design(
        [
          holder('box', 'component', moved ? ['tag'] : []),
          holder('tag', 'component', ['inner']),
          holder('inner', 'component', ['pip']),
          dot('pip'),
        ],
        moved ? ['box'] : ['box', 'tag'],
      );
    const before = run(page(at(release(false), 1), 'ui:tag', 'ui:inner'), [
      { type: 'set', id: 'ui:pip', props: { opacity: 0.5 } },
    ]);
    const updated = taken(before, at(release(true), 2));
    valid(updated);
    expect(shows(updated, 'shown1')).toBe('ui:inner.kept');
    const down = take(updated, at(release(false), 1), { rollback: true });
    expect(down.blocked).toBeUndefined();
    expect(lasting(down.document as DesignDocument)).toBe(lasting(before));
  });

  it('stays while shown when the whole card leaves', () => {
    const other = design([holder('tag', 'component', ['mark']), dot('mark')], ['tag']);
    const updated = taken(page(at(card('component'), 1), 'ui:chip'), at(other, 2));
    valid(updated);
    expect(updated.nodes['ui:card']).toBeUndefined();
    expect(updated.nodes[shows(updated, 'shown0')]?.type).toBe('component');
  });
});

/** A card and a tag whose button links to the pip beside it. */
const linked = (moved: boolean) =>
  design(
    [
      holder('card', 'component', moved ? ['dot', 'tag2'] : ['dot']),
      dot('dot'),
      ...(moved
        ? [holder('tag2', 'group', ['pip', 'btn'])]
        : [holder('tag', 'component', ['pip', 'btn'])]),
      dot('pip'),
      dot('btn', { links: [{ on: 'click', to: 'pip' }] }),
    ],
    moved ? ['card'] : ['card', 'tag'],
  );

describe('an edited definition with a link inside it', () => {
  it('can be updated and taken back', () => {
    const one = at(linked(false), 1);
    const before = run(page(one, 'ui:tag'), [{ type: 'set', id: 'ui:btn', props: { x: 3 } }]);
    const updated = taken(before, at(linked(true), 2));
    valid(updated);
    const down = take(updated, one, { rollback: true });
    expect(lasting(down.document as DesignDocument)).toBe(lasting(before));
  });

  it('keeps a link from the page on the layer it pointed at', () => {
    const before = run(page(at(linked(false), 1), 'ui:tag'), [
      { type: 'set', id: 'shown0', props: { links: [{ on: 'click', to: 'ui:pip' }] } },
    ]);
    const updated = taken(before, at(linked(true), 2));
    valid(updated);
    const [link] = updated.nodes.shown0?.links ?? [];
    expect(updated.nodes[link?.to as string]?.type).toBe('shape');
    const down = take(updated, at(linked(false), 1), { rollback: true });
    expect(lasting(down.document as DesignDocument)).toBe(lasting(before));
  });

  it('keeps a definition that only a link still points at', () => {
    const before = run(page(at(card('component'), 1)), [
      { type: 'set', id: 'board', props: { links: [{ on: 'click', to: 'ui:dot' }] } },
    ]);
    const plan = planLibrary(before, at(card('none'), 2));
    expect(plan.blocked).toBeUndefined();
    valid(plan.document as DesignDocument);
  });
});

/** Two layers with one name, one of which a release removes. */
describe('layers that share a name', () => {
  const two = (first: boolean) =>
    design(
      [
        holder('card', 'component', first ? ['a', 'b'] : ['b']),
        ...(first ? [dot('a', { name: 'Dot' })] : []),
        dot('b', { name: 'Dot' }),
      ],
      ['card'],
    );

  it('keeps the override of the removed one aside and gives it back', () => {
    const one = at(two(true), 1);
    const before = run(page(one, 'ui:card'), [
      { type: 'set', id: 'shown0', props: { overrides: { 'ui:a': { opacity: 0.2 } } } },
    ]);
    const up = take(before, at(two(false), 2));
    expect(up.preview.overrides.orphaned).toEqual([{ instance: 'shown0', at: 'ui:a' }]);
    const down = take(up.document as DesignDocument, one, { rollback: true });
    expect(down.preview.overrides.restored).toEqual([{ instance: 'shown0', at: 'ui:a' }]);
    expect(lasting(down.document as DesignDocument)).toBe(lasting(before));
  });
});

describe('a layer a release moved into a component it added', () => {
  const tag = () =>
    design(
      [holder('tag', 'component', ['wrap']), holder('wrap', 'group', ['mark']), dot('mark')],
      ['tag'],
    );
  const pill = () => design([holder('pill', 'component', ['mark']), dot('mark')], ['pill']);

  it('takes its id back when the addition is taken back', () => {
    const one = at(tag(), 1);
    const before = run(page(one, 'ui:tag'), [{ type: 'set', id: 'ui:mark', props: { x: 3 } }]);
    const updated = taken(before, at(pill(), 2));
    valid(updated);
    const down = take(updated, one, { rollback: true });
    expect(lasting(down.document as DesignDocument)).toBe(lasting(before));
  });
});
