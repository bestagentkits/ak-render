import { describe, expect, it } from 'vitest';
import {
  type Library,
  type PlanOptions,
  pinCommand,
  planLibrary,
} from '../../src/canvas/library/index.js';
import { createDesignSession } from '../../src/design/commands/session.js';
import type { DesignDocument, DesignNode, InstanceNode } from '../../src/design/index.js';
import { expandNode, serializeDesign } from '../../src/design/index.js';
import {
  box,
  design,
  library,
  page,
  reopen,
  run,
  source,
  take,
  taken,
} from './canvas-library-fixture.js';

/** Every text an instance draws, in order. */
function texts(doc: DesignDocument, id: string): string[] {
  const expanded = expandNode(doc, id);
  if (!expanded.ok) throw new Error('cannot expand');
  const out: string[] = [];
  const walk = (at: typeof expanded.root) => {
    if (at.node.type === 'text') out.push((at.node as { text: string }).text);
    at.children.forEach(walk);
  };
  walk(expanded.root);
  return out;
}
const held = (doc: DesignDocument, id: string) => doc.nodes[id] as InstanceNode;

/** Release 2: the button changes colour and loses nothing. */
function second() {
  const doc = source();
  return library(run(doc, [{ type: 'set', id: 'bg', props: { radius: 8 } }]), { release: 2 });
}
/** Release 3: the button's label is gone. */
function withoutLabel() {
  return library(run(source(), [{ type: 'delete', id: 'label' }]), { release: 3 });
}

describe('taking a library', () => {
  it('keeps the definitions in the design, hidden and prefixed', () => {
    const doc = page();
    expect(doc.nodes['ui:card']).toMatchObject({ type: 'component', hidden: true });
    expect(doc.libraries?.[0]).toMatchObject({ id: 'ui', release: 1 });
    expect(doc.libraries?.[0]?.license).toEqual({ spdx: 'MIT', holder: 'Example' });
    // Opens and draws from its own file alone.
    expect(texts(reopen(doc), 'hero')).toEqual(['Gói gia đình', 'Đăng ký']);
  });

  it('plans the same commands twice and nothing for the release in use', () => {
    const doc = page();
    const two = second();
    expect(planLibrary(doc, two).commands).toEqual(planLibrary(doc, two).commands);
    const again = planLibrary(doc, library());
    expect(again.preview.action).toBe('none');
    expect(again.commands).toEqual([]);
  });

  it('takes a selected component with the ones it needs', () => {
    const empty = { ...page(), children: [], nodes: {}, libraries: [] } as DesignDocument;
    const doc = taken({ ...empty, tokens: {} }, library(), { components: ['card'] });
    expect(Object.keys(doc.nodes).filter((id) => doc.children.includes(id))).toEqual([
      'ui:button',
      'ui:card',
    ]);
    expect(doc.libraries?.[0]?.selection).toEqual(['ui:card']);
  });

  it('says when the licence is missing', () => {
    const unlicensed = library(source(), { license: { holder: 'Example' } });
    expect(planLibrary(page(), library(source(), { release: 2 })).preview.license).toMatchObject({
      declared: true,
    });
    expect(planLibrary(page(), { ...unlicensed, release: 2 }).preview.license).toMatchObject({
      declared: false,
    });
  });
});

describe('updating', () => {
  it('keeps nested overrides through an update and a rollback', () => {
    const before = page();
    const plan = take(before, second());
    expect(plan.preview).toMatchObject({ action: 'update', from: 1, to: 2 });
    expect(plan.preview.changed.modified).toEqual([{ kind: 'component', id: 'ui:button' }]);
    expect(plan.preview.overrides.kept).toContainEqual({
      instance: 'hero',
      at: 'ui:cta/ui:label',
    });
    const updated = plan.document as DesignDocument;
    expect(updated.libraries?.[0]).toMatchObject({ release: 2, previous: { release: 1 } });
    expect(texts(updated, 'hero')).toEqual(['Gói gia đình', 'Đăng ký']);

    const back = take(updated, library(), { rollback: true });
    expect(back.preview.action).toBe('rollback');
    const restored = back.document as DesignDocument;
    expect(restored.libraries?.[0]?.release).toBe(1);
    expect(restored.nodes['ui:bg']).toEqual(before.nodes['ui:bg']);
    expect(texts(restored, 'hero')).toEqual(['Gói gia đình', 'Đăng ký']);
  });

  it('keeps an override whose layer is gone, and brings it back', () => {
    const plan = take(page(), withoutLabel());
    expect(plan.preview.overrides.orphaned).toEqual([{ instance: 'hero', at: 'ui:cta/ui:label' }]);
    const updated = reopen(plan.document as DesignDocument);
    expect(held(updated, 'hero').orphaned).toEqual([
      { at: 'ui:cta/ui:label', override: { text: 'Đăng ký' } },
    ]);
    expect(held(updated, 'hero').nested).toBeUndefined();
    expect(texts(updated, 'hero')).toEqual(['Gói gia đình']);

    const back = take(updated, library(), { rollback: true });
    expect(back.preview.overrides.restored).toEqual([{ instance: 'hero', at: 'ui:cta/ui:label' }]);
    expect(texts(back.document as DesignDocument, 'hero')).toEqual(['Gói gia đình', 'Đăng ký']);
    expect(held(back.document as DesignDocument, 'hero').orphaned).toBeUndefined();
  });

  it('follows a layer whose id changed and whose part did not', () => {
    const renamed = run(source(), [
      { type: 'delete', id: 'label' },
      {
        type: 'insert',
        parent: 'button',
        nodes: [
          {
            id: 'caption',
            part: 'label',
            type: 'text',
            x: 0,
            y: 0,
            width: 100,
            height: 40,
            text: 'Mua ngay',
          },
        ],
      },
    ]);
    const plan = take(page(), library(renamed, { release: 2 }));
    expect(plan.preview.overrides.orphaned).toEqual([]);
    expect(held(plan.document as DesignDocument, 'hero').nested).toEqual([
      { at: 'ui:cta/ui:caption', override: { text: 'Đăng ký' } },
    ]);
  });

  it('names only the instances the release reaches', () => {
    const plan = take(page(), second());
    // `flag` shows the badge, which release 2 leaves alone.
    expect(plan.preview.instances).toBe(3);
    expect(plan.preview.affectedInstances).toEqual(['buy', 'hero']);
  });

  it('is one undo step', () => {
    const before = page();
    const session = createDesignSession(before);
    const start = serializeDesign(session.document);
    expect(session.apply(take(before, withoutLabel()).commands).ok).toBe(true);
    expect(serializeDesign(session.document)).not.toBe(start);
    session.undo();
    expect(serializeDesign(session.document)).toBe(start);
  });

  it('keeps a removed component that is still shown, and drops an unused one', () => {
    const only = library(run(source(), [{ type: 'delete', id: 'tag' }]), { release: 2 });
    const shown = take(page(), only);
    expect(shown.preview.missing).toEqual([
      { kind: 'component', id: 'ui:tag', reason: 'removed-from-library' },
    ]);
    expect((shown.document as DesignDocument).nodes['ui:tag']).toBeDefined();

    const unused = take(run(page(), [{ type: 'delete', id: 'flag' }]), only);
    expect(unused.preview.changed.removed).toEqual([{ kind: 'component', id: 'ui:tag' }]);
    expect((unused.document as DesignDocument).nodes['ui:tag']).toBeUndefined();
  });

  it('keeps a removed token that is still named', () => {
    const from = run(source(), [
      { type: 'setToken', name: 'spare', token: { type: 'color', value: '#222222' } },
    ]);
    const doc = page(library(from));
    const plain = run(from, [
      { type: 'set', id: 'bg', props: { fills: null } },
      { type: 'setToken', name: 'brand', token: null },
      { type: 'setToken', name: 'spare', token: null },
    ]);
    const own = run(doc, [
      {
        type: 'set',
        id: 'board',
        props: { fills: [{ kind: 'solid', color: { token: 'brand' } }] },
      },
    ]);
    const plan = take(own, library(plain, { release: 2 }));
    expect(plan.preview.missing).toContainEqual({
      kind: 'token',
      id: 'brand',
      reason: 'removed-from-library',
    });
    expect(plan.preview.changed.removed).toContainEqual({ kind: 'token', id: 'spare' });
    expect((plan.document as DesignDocument).tokens).toHaveProperty('brand');
    expect((plan.document as DesignDocument).tokens).not.toHaveProperty('spare');
  });
});

describe('what an update will not do', () => {
  const code = (doc: DesignDocument, from: Library, options?: PlanOptions) =>
    planLibrary(doc, from, options).blocked?.code;

  it('leaves a pinned library alone until it is unpinned', () => {
    let doc = page();
    doc = run(doc, [pinCommand(doc, 'ui', true) as never]);
    expect(code(doc, second())).toBe('PINNED');
    doc = run(doc, [pinCommand(doc, 'ui', false) as never]);
    expect(code(doc, second())).toBeUndefined();
  });

  it('wants rollback for an older release and checks it is the one held before', () => {
    const doc = taken(page(), second());
    expect(code(doc, library())).toBe('OLDER_RELEASE');
    const other = library(run(source(), [{ type: 'set', id: 'title', props: { text: 'Khác' } }]));
    expect(code(doc, other, { rollback: true })).toBe('NOT_PREVIOUS');
  });

  it('refuses a release whose content changed', () => {
    const changed = library(run(source(), [{ type: 'set', id: 'title', props: { text: 'x' } }]));
    expect(planLibrary(page(), changed).preview.republished).toBe(true);
    expect(code(page(), changed)).toBe('REPUBLISHED');
  });

  it('replaces a definition edited here only when told to', () => {
    const doc = run(page(), [{ type: 'set', id: 'ui:bg', props: { opacity: 0.5 } }]);
    const plan = planLibrary(doc, second());
    expect(plan.blocked?.code).toBe('LOCAL_EDITS');
    expect(plan.preview.localEdits).toEqual([{ kind: 'component', id: 'ui:button' }]);
    expect(plan.commands).toEqual([]);
    const forced = taken(doc, second(), { discardLocalEdits: true });
    expect(forced.nodes['ui:bg']?.opacity).toBeUndefined();
  });

  it('does not move a definition the person placed, or lift their lock', () => {
    const doc = run(page(), [
      { type: 'set', id: 'ui:button', props: { x: 900, hidden: false } },
      { type: 'setLocks', id: 'ui:label', locks: { geometry: true } },
    ]);
    const updated = taken(doc, second());
    expect(updated.nodes['ui:button']).toMatchObject({ x: 900, hidden: false });
    expect(updated.nodes['ui:label']?.locks).toEqual({ geometry: true });
  });

  it('refuses to change a locked layer', () => {
    const doc = run(page(), [{ type: 'setLocks', id: 'ui:bg', locks: { style: true } }]);
    expect(code(doc, second())).toBe('LOCKED');
  });

  it('does not overwrite a layer of the design with the same id', () => {
    const doc = run(page(), [{ type: 'delete', id: 'flag' }]);
    const own = {
      ...doc,
      libraries: [],
    } as unknown as DesignDocument;
    expect(planLibrary(own, library()).blocked?.code).toBe('ID_TAKEN');
  });

  it("keeps the design's own token and says so", () => {
    const doc = run(page(), [{ type: 'delete', id: 'flag' }]);
    const mine = {
      ...doc,
      libraries: undefined,
      children: ['board'],
      nodes: { board: { ...doc.nodes.board, children: [] } },
      tokens: { brand: { type: 'color', value: '#ff0000' } },
    } as unknown as DesignDocument;
    const plan = take(mine, library());
    expect(plan.preview.conflicts).toEqual(['brand']);
    expect((plan.document as DesignDocument).tokens?.brand?.value).toBe('#ff0000');
    const theirs = taken(mine, library(), { takeTokens: true });
    expect(theirs.tokens?.brand?.value).toBe('#0a58ca');
  });
});

describe('a definition of many layers inside another', () => {
  const release = (n: number) => {
    const layers = (prefix: string) =>
      Array.from(
        { length: 8000 },
        (_, i) =>
          ({
            id: `${prefix}${i}`,
            type: 'shape',
            ...box(),
            shape: 'rectangle',
            name: `v${n}`,
          }) as DesignNode,
      );
    const [outer, inner] = [layers('a'), layers('b')];
    const component = (id: string, children: string[]) =>
      ({ id, type: 'component', ...box(), children }) as DesignNode;
    return library(
      design(
        [
          component('outer', ['inner', ...outer.map((node) => node.id)]),
          component(
            'inner',
            inner.map((node) => node.id),
          ),
          ...outer,
          ...inner,
        ],
        ['outer'],
      ),
      { release: n },
    );
  };

  // Far above what one walk of the tree takes, and far below one walk per layer.
  it('is added and updated in time that grows with the layers', { timeout: 30_000 }, () => {
    const doc = taken(design([], []), release(1));
    expect(planLibrary(doc, release(2)).blocked).toBeUndefined();
  });
});
