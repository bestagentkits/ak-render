/** Layers and files of the design that hold an id a library brings take another. */
import { describe, expect, it } from 'vitest';
import {
  freeTakenIds,
  type Library,
  packLibrary,
  parseLibrary,
  pinCommand,
  planLibrary,
} from '../../src/canvas/library/index.js';
import type { DesignDocument, DesignNode } from '../../src/design/index.js';
import { validateDesign } from '../../src/design/validate.js';
import { sha256Bytes } from '../../src/spec/sha256.js';
import {
  box,
  instance,
  library,
  OPTIONS,
  page,
  reopen,
  run,
  source,
  take,
} from './canvas-library-fixture.js';

const shape = (id: string, extra: object = {}): DesignNode =>
  ({ id, type: 'shape', ...box(), shape: 'rectangle', ...extra }) as DesignNode;
const component = (id: string, children: string[] = []): DesignNode =>
  ({ id, type: 'component', ...box(), children }) as DesignNode;
const picture = (body: string) => {
  const bytes = Buffer.concat([Buffer.from([0x89, 80, 78, 71, 13, 10, 26, 10]), Buffer.from(body)]);
  return {
    mime: 'image/png',
    sha256: sha256Bytes(bytes),
    size: bytes.length,
    data: bytes.toString('base64'),
  };
};
/** The button library with a component added under each of `ids`. */
const adding = (...ids: string[]): Library =>
  library(
    run(
      source(),
      ids.map((id) => ({ type: 'insert', parent: null, nodes: [component(id)] })),
    ),
    { release: 2 },
  );

/** The advised step, then the preview again. */
function freed(doc: DesignDocument, next: Library): DesignDocument {
  expect(planLibrary(doc, next).blocked?.code).toBe('ID_TAKEN');
  const found = freeTakenIds(doc, next);
  const after = run(doc, found.commands);
  expect(validateDesign(after).filter((d) => d.severity === 'error')).toEqual([]);
  take(reopen(after), next);
  return after;
}

describe('a layer of the design under an id the library brings', () => {
  it('takes another, and what links to it follows', () => {
    const doc = run(page(), [
      {
        type: 'insert',
        parent: 'board',
        nodes: [shape('ui:extra', { name: 'Ghi chú' })],
      },
      {
        type: 'insert',
        parent: 'board',
        nodes: [shape('go', { links: [{ on: 'click', to: 'ui:extra' }] })],
      },
    ]);
    const after = freed(doc, adding('extra'));
    expect(after.nodes['ui:extra']).toBeUndefined();
    expect(after.nodes.go?.links).toEqual([{ on: 'click', to: 'ui:extra-c1' }]);
    expect((after.nodes.board as { children: string[] }).children).toEqual(
      (doc.nodes.board as { children: string[] }).children.map((id) =>
        id === 'ui:extra' ? 'ui:extra-c1' : id,
      ),
    );
    expect(freeTakenIds(doc, adding('extra')).names).toEqual(['Ghi chú']);
  });

  it('keeps its instances and their overrides', () => {
    const doc = run(page(), [
      {
        type: 'insert',
        parent: null,
        nodes: [component('ui:extra', ['ui:extra-c1']), shape('ui:extra-c1')],
      },
      {
        type: 'insert',
        parent: 'board',
        nodes: [instance('use', 'ui:extra', { overrides: { 'ui:extra-c1': { opacity: 0.5 } } })],
      },
    ]);
    const next = adding('extra', 'extra-c1', 'extra-c2');
    const after = freed(doc, next);
    const used = after.nodes.use as { component: string; overrides: object };
    expect(used.component).toBe('ui:extra-c3');
    expect(Object.keys(used.overrides)).toEqual(['ui:extra-c4']);
  });

  it('takes an id the release does not use either', () => {
    const doc = run(page(), [{ type: 'insert', parent: 'board', nodes: [shape('ui:extra')] }]);
    const after = freed(doc, adding('extra', 'extra-c1', 'extra-c2'));
    expect(after.nodes['ui:extra-c3']?.type).toBe('shape');
  });

  it('is refused like any change when it is locked', () => {
    const doc = run(page(), [
      { type: 'insert', parent: 'board', nodes: [shape('ui:extra')] },
      { type: 'setLocks', id: 'ui:extra', locks: { geometry: true } },
    ]);
    expect(() => run(doc, freeTakenIds(doc, adding('extra')).commands)).toThrow(/locked/);
  });
});

describe('a picture of the design under an id the library brings', () => {
  const next = library(
    run(source(), [
      { type: 'setAsset', id: 'photo', asset: picture('theirs') },
      {
        type: 'insert',
        parent: 'button',
        nodes: [{ id: 'img', type: 'image', ...box(), asset: 'photo' } as DesignNode],
      },
    ]),
    { release: 2 },
  );

  it('takes another, and the layers that show it follow', () => {
    const doc = run(page(), [
      { type: 'setAsset', id: 'ui:photo', asset: picture('mine') },
      {
        type: 'insert',
        parent: 'board',
        nodes: [{ id: 'mine', type: 'image', ...box(), asset: 'ui:photo' } as DesignNode],
      },
    ]);
    const after = freed(doc, next);
    expect((after.nodes.mine as { asset: string }).asset).toBe('ui:photo-c1');
    expect(after.assets?.['ui:photo-c1']).toEqual(picture('mine'));
    expect(after.assets?.['ui:photo']).toBeUndefined();
  });
});

describe('a file of the design that differs from the library’s by its name alone', () => {
  const named = (name: string) => ({ ...picture('same'), name });
  const showing = (release: number): Library =>
    library(
      run(source(), [
        { type: 'setAsset', id: 'photo', asset: named('theirs') },
        {
          type: 'insert',
          parent: 'button',
          nodes: [{ id: 'img', type: 'image', ...box(), asset: 'photo' } as DesignNode],
        },
      ]),
      { release },
    );

  it('takes another id, and rolling back leaves it as it was', () => {
    const mine = run(page(), [
      { type: 'setAsset', id: 'ui:photo', asset: named('mine') },
      {
        type: 'insert',
        parent: 'board',
        nodes: [{ id: 'mine', type: 'image', ...box(), asset: 'ui:photo' } as DesignNode],
      },
    ]);
    const after = freed(mine, showing(2));
    const updated = take(after, showing(2)).document as DesignDocument;
    expect(updated.assets?.['ui:photo']).toEqual(named('theirs'));
    expect(updated.assets?.['ui:photo-c1']).toEqual(named('mine'));
    const back = take(updated, library(source()), { rollback: true }).document as DesignDocument;
    expect(back.assets?.['ui:photo']).toBeUndefined();
    expect(back.assets?.['ui:photo-c1']).toEqual(named('mine'));
  });
});

describe('a taken id in a file that is refused whatever the ids are', () => {
  const taking = () =>
    run(page(), [{ type: 'insert', parent: 'board', nodes: [shape('ui:extra')] }]);
  const code = (doc: DesignDocument, next: Library, options = {}) =>
    planLibrary(doc, next, options).blocked?.code;
  const numbered = (release: number) =>
    library(run(source(), [{ type: 'insert', parent: null, nodes: [component('extra')] }]), {
      release,
    });

  it('says the library is pinned before anything is renamed', () => {
    const pin = pinCommand(taking(), 'ui', true);
    const doc = run(taking(), pin ? [pin] : []);
    expect(code(doc, numbered(2))).toBe('PINNED');
  });

  it('says the file is older, another under one number, or not older to roll back to', () => {
    const later = take(page(), library(source(), { release: 3 })).document as DesignDocument;
    const doc = run(later, [{ type: 'insert', parent: 'board', nodes: [shape('ui:extra')] }]);
    expect(code(doc, numbered(2))).toBe('OLDER_RELEASE');
    expect(code(doc, numbered(3))).toBe('REPUBLISHED');
    expect(code(doc, numbered(4), { rollback: true })).toBe('NOT_OLDER');
    expect(code(doc, numbered(2), { rollback: true })).toBe('ID_TAKEN');
  });

  it('says what the design lacks before anything is renamed', () => {
    const packed = packLibrary(
      run(source(), [
        { type: 'setToken', name: 'accent', token: { type: 'color', value: '#111111' } },
        {
          type: 'set',
          id: 'bg',
          props: { fills: [{ kind: 'solid', color: { token: 'accent' } }] },
        },
        { type: 'insert', parent: null, nodes: [component('extra')] },
      ]),
      { ...OPTIONS, release: 2 },
    );
    if (!packed.ok) throw new Error(packed.message);
    const { accent: _accent, ...tokens } = packed.file.tokens ?? {};
    const parsed = parseLibrary(
      JSON.stringify({ ...packed.file, tokens, requires: [{ name: 'accent', type: 'color' }] }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    const blocked = planLibrary(taking(), parsed.library).blocked;
    expect(blocked?.needs).toEqual([{ name: 'accent', type: 'color' }]);
  });
});
