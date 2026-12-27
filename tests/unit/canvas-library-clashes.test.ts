/** A release that is valid on its own can be taken and taken back, whatever the design holds. */
import { describe, expect, it } from 'vitest';
import { type Library, planLibrary } from '../../src/canvas/library/index.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode, Token } from '../../src/design/index.js';
import { serializeDesign } from '../../src/design/index.js';
import { validateDesign } from '../../src/design/validate.js';
import { box, design, library, reopen, run, take, taken } from './canvas-library-fixture.js';

const shape = (id: string, extra: object = {}): DesignNode =>
  ({ id, type: 'shape', ...box(), shape: 'rectangle', ...extra }) as DesignNode;
const holder = (id: string, type: string, children: string[], extra: object = {}): DesignNode =>
  ({ id, type, ...box(), children, ...extra }) as DesignNode;
const color = (value: string): Token => ({ type: 'color', value });
const alias = (token: string): Token => ({ type: 'color', value: { token } });
const painted = (token: string) => ({ fills: [{ kind: 'solid', color: { token } }] });
const link = (to: string) => ({ links: [{ on: 'click', to }] });

const page = (from: Library): DesignDocument =>
  taken(design([holder('board', 'artboard', [], { width: 800, height: 600 })], ['board']), from);
const add = (doc: DesignDocument, node: DesignNode) =>
  run(doc, [{ type: 'insert', parent: 'board', nodes: [node] } as Command]);
const valid = (doc: DesignDocument) =>
  expect(validateDesign(doc).filter((d) => d.severity === 'error')).toEqual([]);
const lasting = (doc: DesignDocument) =>
  serializeDesign({
    ...doc,
    libraries: doc.libraries?.map(({ previous: _previous, ...use }) => use),
  } as DesignDocument);
const back = (doc: DesignDocument, to: Library) =>
  take(reopen(doc), to, { rollback: true }).document as DesignDocument;

describe('a link into a layer the release removes', () => {
  const release = (n: number) =>
    library(
      design(
        [holder('card', 'component', n === 1 ? ['dot', 'pip'] : ['dot']), shape('dot')].concat(
          n === 1 ? [shape('pip')] : [],
        ),
        ['card'],
      ),
      { release: n },
    );

  it('is dropped and listed, and comes back on rollback', () => {
    const before = add(page(release(1)), shape('go', link('ui:pip')));
    const plan = take(before, release(2));
    expect(plan.blocked).toBeUndefined();
    expect(plan.preview.unlinked).toEqual([{ layer: 'go', target: 'ui:pip' }]);
    const updated = plan.document as DesignDocument;
    valid(updated);
    expect(updated.nodes.go?.links).toBeUndefined();
    expect(lasting(back(updated, release(1)))).toBe(lasting(before));
  });

  const both = [
    { on: 'click', to: 'ui:pip' },
    { on: 'hover', to: 'board' },
  ];
  const linked = () => add(page(release(1)), shape('go', { links: both }));
  const updatedThen = (links: unknown) => {
    const updated = take(linked(), release(2)).document as DesignDocument;
    return run(updated, [{ type: 'set', id: 'go', props: { links } } as Command]);
  };

  it('comes back without bringing back a link the person deleted since', () => {
    const rolled = back(updatedThen(null), release(1));
    valid(rolled);
    expect(rolled.nodes.go?.links).toEqual([{ on: 'click', to: 'ui:pip' }]);
  });

  it('retains a later prototype transition even when its trigger and destination match', () => {
    const revised = {
      on: 'hover',
      to: 'board',
      transition: 'dissolve',
      action: 'overlay',
      label: 'Details',
    };
    const rolled = back(updatedThen([revised]), release(1));
    valid(rolled);
    expect(rolled.nodes.go?.links).toEqual([both[0], revised]);
  });

  it('comes back beside a link the person added since', () => {
    const added = [
      { on: 'hover', to: 'board' },
      { on: 'hover', to: 'go' },
    ];
    const rolled = back(updatedThen(added), release(1));
    expect(rolled.nodes.go?.links).toEqual([...both, { on: 'hover', to: 'go' }]);
  });

  it('gives way to the link the person set in its place', () => {
    const own = [
      { on: 'hover', to: 'board' },
      { on: 'click', to: 'go' },
    ];
    const rolled = back(updatedThen(own), release(1));
    expect(rolled.nodes.go?.links).toEqual(own);
  });

  it('names the definition the link was in, when that definition is kept', () => {
    const nested = (n: number) =>
      library(
        design(
          [
            holder('card', 'component', n === 1 ? ['tag', 'pip'] : []),
            ...(n === 1
              ? [holder('tag', 'component', ['btn']), shape('btn', link('pip')), shape('pip')]
              : []),
          ],
          ['card'],
        ),
        { release: n },
      );
    const before = add(page(nested(1)), {
      id: 'shown',
      type: 'instance',
      ...box(),
      component: 'ui:tag',
    } as DesignNode);
    const plan = take(before, nested(2));
    expect(plan.blocked).toBeUndefined();
    expect(plan.preview.unlinked).toEqual([
      { definition: 'ui:tag', layer: 'ui:btn', target: 'ui:pip' },
    ]);
    valid(plan.document as DesignDocument);
    expect(lasting(back(plan.document as DesignDocument, nested(1)))).toBe(lasting(before));
  });
});

describe('an arriving alias that would close a loop through the design’s own token', () => {
  const release = (n: number) =>
    library(
      design([holder('c', 'component', ['s']), shape('s', painted('brand'))], ['c'], {
        tokens:
          n === 1
            ? { brand: color('#111111') }
            : { brand: alias('accent'), accent: color('#00c000') },
      }),
      { release: n },
    );

  it('takes the value the release gives it, leaves the design’s token and goes back', () => {
    const before = run(page(release(1)), [
      { type: 'setToken', name: 'accent', token: alias('brand') },
    ]);
    const plan = take(before, release(2));
    expect(plan.blocked).toBeUndefined();
    expect(plan.preview.inlined).toEqual([{ id: 'brand', reason: 'alias-cycle' }]);
    const updated = plan.document as DesignDocument;
    valid(updated);
    expect(updated.tokens?.accent).toEqual(alias('brand'));
    expect(updated.tokens?.brand).toEqual(color('#00c000'));
    // The same release again has nothing to do.
    expect(planLibrary(reopen(updated), release(2)).preview.action).toBe('none');
    expect(lasting(back(updated, release(1)))).toBe(lasting(before));
  });
});

describe('a token the design keeps under another type', () => {
  const inked = library(
    design([holder('c', 'component', ['s']), shape('s', painted('ink'))], ['c'], {
      tokens: { ink: color('#123456') },
    }),
  );

  it('leaves the arriving layer with the release’s value', () => {
    const own: Token = { type: 'number', value: 4 };
    const before = design([], [], { tokens: { ink: own } });
    const plan = take(before, inked);
    expect(plan.blocked).toBeUndefined();
    expect(plan.preview.inlined).toEqual([{ id: 'ui:s', token: 'ink', reason: 'token-type' }]);
    const updated = plan.document as DesignDocument;
    valid(updated);
    expect(updated.tokens?.ink).toEqual(own);
    expect((updated.nodes['ui:s'] as { fills: unknown }).fills).toEqual([
      { kind: 'solid', color: '#123456' },
    ]);
  });
});

describe('a refusal that remains', () => {
  const word = {
    id: 's',
    type: 'text',
    ...box(),
    text: 'a',
    textStyle: { fontFamily: 'serif', fontWeight: { token: 'heavy' } },
  } as unknown as DesignNode;
  const bold = library(
    design([holder('c', 'component', ['s']), word], ['c'], {
      tokens: { heavy: { type: 'number', value: 700 } },
    }),
  );

  it('names the step that works', () => {
    const doc = design([], [], { tokens: { heavy: { type: 'number', value: 40000 } } });
    const plan = planLibrary(doc, bold);
    expect(plan.blocked?.code).toBe('INVALID');
    expect(plan.blocked?.step).toBe('takeTokens');
    expect(plan.blocked?.message).toContain('--take-tokens');
    expect(take(doc, bold, { takeTokens: true }).blocked).toBeUndefined();
  });
});

describe('a rollback that cannot be exact', () => {
  const release = (n: number) =>
    library(design([holder('c', 'component', ['s']), shape('s', { name: `v${n}` })], ['c']), {
      release: n,
    });

  it('says so for a release older than the one update recorded', () => {
    const updated = taken(page(release(1)), release(2));
    const latest = taken(updated, release(3));
    expect(planLibrary(latest, release(2), { rollback: true }).preview.inexact).toEqual([]);
    expect(planLibrary(latest, release(1), { rollback: true }).preview.inexact).toEqual([
      'older-than-record',
    ]);
    expect(
      planLibrary(latest, release(2), { rollback: true, takeTokens: true }).preview.inexact,
    ).toEqual(['take-tokens']);
  });
});
