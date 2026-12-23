/** What an instance holds is never lost or misreported when its definition changes. */
import { describe, expect, it } from 'vitest';
import { resolveLayout } from '../../src/canvas/layout/resolve.js';
import { dropOrphaned, planLibrary, switchVariant } from '../../src/canvas/library/index.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import {
  createDesignSession,
  createExpansionCache,
  type DesignDocument,
  type DesignNode,
  expandNode,
  type InstanceNode,
} from '../../src/design/index.js';
import {
  box,
  design,
  instance,
  library,
  page,
  reopen,
  run,
  source,
  take,
  taken,
} from './canvas-library-fixture.js';

const held = (doc: DesignDocument, id = 'i') => doc.nodes[id] as InstanceNode;
const texts = (doc: DesignDocument, id: string): string[] => {
  const found = expandNode(doc, id);
  if (!found.ok) throw new Error(found.message);
  const out: string[] = [];
  const walk = (at: typeof found.root) => {
    if (at.node.type === 'text') out.push(String(at.node.text));
    at.children.forEach(walk);
  };
  walk(found.root);
  return out;
};
const text = (id: string, name: string, extra: object = {}): DesignNode =>
  ({ id, type: 'text', ...box(), name, text: id, ...extra }) as DesignNode;
const member = (id: string, k: string, children: string[]): DesignNode => ({
  id,
  type: 'component',
  ...box(),
  variant: { set: 's', values: [{ axis: 'k', value: k }] },
  children,
});
const use = (extra: object): DesignDocument =>
  design(
    [
      member('a', 'a', ['p', 'q']),
      member('b', 'b', ['r']),
      text('p', 'Label'),
      text('q', 'Label'),
      text('r', 'Label'),
      instance('i', 'a', extra),
    ],
    ['a', 'b', 'i'],
  );
const to = (doc: DesignDocument, k: string) => {
  const found = switchVariant(doc, 'i', { k });
  if (!found.ok) throw new Error(found.message);
  return { ...found, doc: run(doc, found.commands) };
};

describe('two layers that lead to one', () => {
  it('keeps the first in layer order and the other aside, and gives both back', () => {
    const doc = use({ overrides: { q: { text: 'SECOND' }, p: { text: 'FIRST' } } });
    const there = to(doc, 'b');
    expect(there.kept).toEqual(['r']);
    expect(there.orphaned).toEqual(['q']);
    expect(held(there.doc).overrides).toEqual({ r: { text: 'FIRST' } });
    expect(held(there.doc).orphaned).toEqual([{ at: 'q', override: { text: 'SECOND' } }]);
    const back = to(reopen(there.doc), 'a');
    expect(held(back.doc).overrides).toEqual({ p: { text: 'FIRST' }, q: { text: 'SECOND' } });
    expect(held(back.doc).orphaned).toBeUndefined();
  });

  it('does not move the override of a later namesake onto the first', () => {
    const there = to(use({ overrides: { q: { text: 'SECOND' } } }), 'b');
    expect(there.orphaned).toEqual(['q']);
    expect(held(to(there.doc, 'a').doc).overrides).toEqual({ q: { text: 'SECOND' } });
  });

  it('never writes over a value already kept aside', () => {
    let doc = use({
      overrides: { p: { text: 'new' } },
      orphaned: [{ at: 'p', override: { text: 'old' } }],
    });
    doc = to(doc, 'b').doc;
    const values = [
      ...Object.values(held(doc).overrides ?? {}),
      ...(held(doc).orphaned ?? []).map((e) => e.override),
    ].map((o) => o.text);
    expect(values.sort()).toEqual(['new', 'old']);
    expect(reopen(doc)).toBeTruthy();
  });

  it('holds for a release that gives one layer the part of another', () => {
    const made = (release: number, nodes: DesignNode[], children: string[]) =>
      library(design([{ id: 'c', type: 'component', ...box(), children }, ...nodes], ['c']), {
        release,
      });
    const one = made(1, [text('x', 'X', { part: 'title' }), text('y', 'Y')], ['x', 'y']);
    const two = made(2, [text('y', 'Y', { part: 'title' })], ['y']);
    const start = run(taken(design([], []), one), [
      {
        type: 'insert',
        parent: null,
        nodes: [
          instance('i', 'ui:c', {
            overrides: { 'ui:x': { text: 'AAA' }, 'ui:y': { text: 'BBB' } },
          }),
        ],
      },
    ]);
    const plan = take(start, two);
    expect(plan.preview.overrides.kept).toEqual([{ instance: 'i', at: 'ui:y' }]);
    expect(plan.preview.overrides.orphaned).toEqual([{ instance: 'i', at: 'ui:x' }]);
    const back = taken(plan.document as DesignDocument, one, { rollback: true });
    expect(texts(back, 'i')).toEqual(['AAA', 'BBB']);
  });
});

describe('variants taken from a library', () => {
  it('matches layers by name as the authoring design does', () => {
    const authoring = design(
      [
        member('idle', 'idle', ['idle-label']),
        member('busy', 'busy', ['busy-label']),
        text('idle-label', 'Label'),
        text('busy-label', 'Label'),
      ],
      ['idle', 'busy'],
    );
    const consumer = run(taken(design([], []), library(authoring)), [
      {
        type: 'insert',
        parent: null,
        nodes: [instance('i', 'ui:idle', { overrides: { 'ui:idle-label': { text: 'typed' } } })],
      },
    ]);
    const there = to(consumer, 'busy');
    expect(there.kept).toEqual(['ui:busy-label']);
    expect(there.orphaned).toEqual([]);
    expect(texts(there.doc, 'i')).toEqual(['typed']);
  });
});

describe('a layer that changes type', () => {
  it('keeps the text aside and returns it with the text layer', () => {
    const changed = run(source(), [
      { type: 'delete', id: 'title' },
      {
        type: 'insert',
        parent: 'card',
        index: 0,
        nodes: [{ id: 'title', type: 'shape', ...box(), shape: 'rectangle' }],
      },
    ]);
    const plan = take(page(), library(changed, { release: 2 }));
    expect(plan.preview.overrides.orphaned).toEqual([{ instance: 'hero', at: 'ui:title' }]);
    expect(plan.preview.overrides.kept.map((o) => o.at)).toEqual(['ui:cta/ui:label']);
    const back = taken(plan.document as DesignDocument, library(), { rollback: true });
    expect(texts(back, 'hero')).toContain('Gói gia đình');
  });
});

describe('rollback', () => {
  it('takes only an older release or the one held before', () => {
    const plan = planLibrary(page(), library(source(), { release: 9 }), { rollback: true });
    expect(plan.blocked?.code).toBe('NOT_OLDER');
    expect(plan.commands).toEqual([]);
  });

  it('keeps where a removed definition was placed', () => {
    const placed = run(page(), [{ type: 'set', id: 'ui:tag', props: { x: 555, y: 444 } }]);
    const without = library(source(), { release: 2, components: ['card'] });
    const gone = run(
      placed,
      take(placed, without).commands.length ? take(placed, without).commands : [],
    );
    // `flag` shows the tag, so it goes first for the release to drop it.
    const free = run(placed, [{ type: 'delete', id: 'flag' }]);
    const updated = taken(free, without);
    expect(gone.nodes['ui:tag']).toBeDefined();
    expect(updated.nodes['ui:tag']).toBeUndefined();
    const back = taken(reopen(updated), library(), { rollback: true });
    expect(back.nodes['ui:tag']).toMatchObject({ x: 555, y: 444, hidden: true });
  });
});

describe('locks that come with a library', () => {
  const locked = (release: number, label: string, lock: boolean) =>
    library(
      design(
        [
          { id: 'c', type: 'component', ...box(), children: ['l'] },
          text('l', 'L', { text: label, ...(lock ? { locks: { content: true } } : {}) }),
        ],
        ['c'],
      ),
      { release },
    );

  it('protect the definition, but not from the next release', () => {
    const doc = taken(design([], []), locked(1, 'one', true));
    expect(applyCommands(doc, [{ type: 'set', id: 'ui:l', props: { text: 'mine' } }]).ok).toBe(
      false,
    );
    const next = take(doc, locked(2, 'two', true));
    const after = run(doc, next.commands);
    expect((after.nodes['ui:l'] as { text: string }).text).toBe('two');
    expect(after.nodes['ui:l']?.locks).toEqual({ content: true });
  });

  it('are lifted when the library unlocks', () => {
    const doc = taken(design([], []), locked(1, 'one', true));
    const next = take(doc, locked(2, 'one', false));
    expect(next.preview.changed.modified).toEqual([{ kind: 'component', id: 'ui:c' }]);
    expect(run(doc, next.commands).nodes['ui:l']?.locks).toBeUndefined();
  });

  it('still block and are named when the person added them', () => {
    const doc = run(taken(design([], []), locked(1, 'one', false)), [
      { type: 'setLocks', id: 'ui:l', locks: { content: true } },
    ]);
    const plan = planLibrary(doc, locked(2, 'two', false));
    expect(plan.blocked).toMatchObject({ code: 'LOCKED' });
    expect(plan.blocked?.message).toContain('ui:l (content)');
  });
});

describe('overrides kept aside past the limit', () => {
  it('names the instance and can be dropped on purpose', () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({
      at: `gone-${i}`,
      override: { text: 'x' },
    }));
    const doc = run(page(), [{ type: 'set', id: 'hero', props: { orphaned: many } }]);
    const changed = run(source(), [{ type: 'delete', id: 'title' }]);
    const next = library(changed, { release: 2 });
    const plan = planLibrary(doc, next);
    expect(plan.blocked).toMatchObject({ code: 'ORPHANS_FULL', instances: ['hero'] });
    const command = dropOrphaned(doc, 'hero');
    if (!command) throw new Error('no command');
    expect(planLibrary(run(doc, [command]), next).blocked).toBeUndefined();
  });
});

describe('what applying a release expands', () => {
  it('expands again only the instances whose layers changed', () => {
    const measure = () => ({ width: 10, height: 10 });
    const cache = createExpansionCache();
    const session = createDesignSession(page());
    const doc = session.document;
    resolveLayout(doc, measure, cache);
    const first = cache.computed;
    resolveLayout(doc, measure, cache);
    expect(cache.computed).toBe(first);

    const changed = run(source(), [{ type: 'set', id: 'dot', props: { opacity: 0.5 } }]);
    const next = take(doc, library(changed, { release: 2 }));
    expect(next.preview.affectedInstances).toEqual(['flag']);
    expect(session.apply(next.commands).ok).toBe(true);
    const after = session.document;
    const layout = resolveLayout(after, measure, cache);
    expect(cache.computed).toBe(first + 1);
    // And what it draws is what a fresh reading draws.
    expect(layout).toEqual(resolveLayout(after, measure));
  });
});
