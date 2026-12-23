/** What a design remembers of the last update, so that going back can undo it. */
import { describe, expect, it } from 'vitest';
import type { Asset, DesignDocument, DesignNode, Token } from '../../src/design/index.js';
import { parseDesign, serializeDesign } from '../../src/design/index.js';
import { DESIGN_LIMITS } from '../../src/design/limits.js';
import { validateDesign } from '../../src/design/validate.js';
import { sha256Bytes } from '../../src/spec/sha256.js';
import { box, design, library, reopen, run, take, taken } from './canvas-library-fixture.js';

const ttf = Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.from('face-one')]);
const face: Asset = {
  mime: 'font/ttf',
  sha256: sha256Bytes(ttf),
  size: ttf.length,
  data: ttf.toString('base64'),
  family: 'Brand Sans',
  weight: 400,
  fontStyle: 'normal',
};
const holder = (id: string, children: string[]): DesignNode =>
  ({ id, type: 'component', ...box(), children }) as DesignNode;
const text = (id: string, family: string): DesignNode =>
  ({ id, type: 'text', ...box(), text: 'Gói', textStyle: { fontFamily: family } }) as DesignNode;
const lasting = (doc: DesignDocument) =>
  serializeDesign({
    ...doc,
    libraries: doc.libraries?.map(({ previous: _previous, ...use }) => use),
  } as DesignDocument);

describe('going back over the last update', () => {
  const ink: Token = { type: 'color', value: '#112233' };

  it('takes back a token the update put in, though the older release has it too', () => {
    const shape = (fill: object): DesignNode =>
      ({ id: 's', type: 'shape', ...box(), shape: 'rectangle', ...fill }) as DesignNode;
    const inked = design(
      [holder('c', ['s']), shape({ fills: [{ kind: 'solid', color: { token: 'ink' } }] })],
      ['c'],
      { tokens: { ink } },
    );
    const plain = design([holder('c', ['s']), shape({})], ['c']);
    const ui = (n: number) => library(n === 1 ? inked : plain, { release: n });
    // The second library's older release carries the token without naming it.
    const quiet = design([holder('c', ['s']), shape({})], ['c'], { tokens: { ink } });
    const other = (n: number) => ({
      ...library(inked, { id: 'other', release: n }),
      ...(n === 1 ? { nodes: library(quiet, { id: 'other' }).nodes } : {}),
    });
    const shared = taken(taken(design([], []), ui(1)), other(1));
    const before = taken(shared, ui(2));
    expect(before.tokens?.ink).toBeUndefined();
    const updated = reopen(taken(before, other(2)));
    expect(updated.tokens?.ink).toEqual(ink);
    const down = take(updated, other(1), { rollback: true });
    expect(lasting(down.document as DesignDocument)).toBe(lasting(before));
  });

  it('remembers the place of a definition that the update brought back', () => {
    const release = (n: number) =>
      library(
        design(
          [holder('box', n === 2 ? ['tag'] : []), holder('tag', [])],
          n === 2 ? ['box'] : ['box', 'tag'],
        ),
        { release: n },
      );
    const before = taken(taken(design([], []), release(1)), release(2));
    const down = take(reopen(taken(before, release(3))), release(2), { rollback: true });
    expect(lasting(down.document as DesignDocument)).toBe(lasting(before));
  });

  it('lists a font the update took out and the older release cannot give back', () => {
    const release = (n: number) =>
      library(
        design(
          [holder('c', n < 3 ? ['t'] : []), ...(n < 3 ? [text('t', 'Brand Sans')] : [])],
          ['c'],
          n === 1 ? { assets: { f: face } } : {},
        ),
        { release: n },
      );
    const before = taken(taken(design([], []), release(1)), release(2));
    expect(Object.keys(before.assets ?? {})).toEqual(['ui:f']);
    const updated = reopen(taken(before, release(3)));
    expect(updated.assets?.['ui:f']).toBeUndefined();
    const down = take(updated, release(2), { rollback: true });
    expect(down.preview.missing).toContainEqual({
      kind: 'asset',
      id: 'ui:f',
      reason: 'removed-from-library',
    });
  });
});

describe('a record read from a design file', () => {
  const release = (n: number) =>
    library(design([holder('c', ['t']), text('t', n === 1 ? 'serif' : 'sans-serif')], ['c']), {
      release: n,
    });
  const updated = () => taken(taken(design([], []), release(1)), release(2));
  /** The design as a file whose record of the last step is `previous`. */
  const written = (previous: (held: object) => unknown) => {
    const raw = JSON.parse(serializeDesign(updated()));
    raw.libraries[0].previous = previous(raw.libraries[0].previous);
    return parseDesign(JSON.stringify(raw));
  };
  const opened = (previous: (held: object) => unknown) => {
    const parsed = written(previous);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
    return parsed.document;
  };
  const restored = (doc: DesignDocument) => {
    const down = take(doc, release(1), { rollback: true });
    expect(down.blocked).toBeUndefined();
    const out = down.document as DesignDocument;
    expect(validateDesign(out).filter((d) => d.severity === 'error')).toEqual([]);
    return { out, preview: down.preview };
  };
  const first = lasting(taken(design([], []), release(1)));

  it('without the newer lists still loads and rolls back', () => {
    const doc = opened((held) => {
      const { release: at, sha256 } = held as { release: number; sha256: string };
      return { release: at, sha256 };
    });
    expect(lasting(restored(doc).out)).toBe(first);
  });

  it('that repeats ids or names what is not there does nothing with them', () => {
    const hash = '0'.repeat(64);
    const doc = opened((held) => ({
      ...held,
      brought: ['ui:none', 'ui:none'],
      added: ['nothing', 'nothing'],
      claimed: ['nothing', 'toString'],
      own: ['hasOwnProperty'],
      lost: [
        { id: 'ui:none', hash },
        { id: 'ui:none', hash },
      ],
      unlinked: [{ id: 'ui:none', links: [{ on: 'click', to: 'ui:nowhere' }] }],
      dropped: ['nothing', 'toString'],
      replaced: [
        { id: 'toString', hash },
        { id: 'ui:none', hash },
      ],
      matched: ['ui:none', 'ui:none'],
      settled: ['ui:none'],
      restored: [{ id: 'ui:none', at: 'ui:nowhere', fields: ['toString', 'constructor'] }],
    }));
    const { out, preview } = restored(doc);
    expect(lasting(out)).toBe(first);
    expect(preview.missing).toEqual([
      { kind: 'asset', id: 'ui:none', reason: 'removed-from-library' },
    ]);
  });

  it('does not restore a link to a layer the design does not have', () => {
    const doc = opened((held) => ({
      ...held,
      unlinked: [{ id: 'ui:c', links: [{ on: 'click', to: 'ui:nowhere' }] }],
    }));
    expect(restored(doc).out.nodes['ui:c']?.links).toBeUndefined();
  });

  it.each([
    ['a prototype key as an id', { added: ['__proto__'] }],
    ['a prototype key as a field', { lost: [{ id: 'a', hash: '0'.repeat(64), constructor: 1 }] }],
    ['a list past its bound', { added: Array(DESIGN_LIMITS.tokens + 1).fill('a') }],
    [
      'a link of a kind there is none of',
      { unlinked: [{ id: 'a', links: [{ on: 'x', to: 'a' }] }] },
    ],
    ['a list that is not one', { unplaced: { id: 'a' } }],
  ])('that holds %s is refused', (_name, extra) => {
    expect(written((held) => ({ ...held, ...extra })).ok).toBe(false);
  });
});

describe('a token the design already had, which an update took for the library', () => {
  const ink = (value: string) => ({ type: 'color', value }) as const;
  const release = (n: number) =>
    library(
      design([holder('c', ['t']), text('t', 'serif')], ['c'], {
        tokens: { ink: ink(n === 1 ? '#111111' : '#222222') },
      }),
      { release: n },
    );

  it('is the design’s own again after going back', () => {
    const before = taken(design([], [], { tokens: { ink: ink('#111111') } }), release(1));
    const up = taken(before, release(2), { takeTokens: true });
    const down = take(up, release(1), { rollback: true }).document as DesignDocument;
    expect(lasting(down)).toBe(lasting(before));
  });
});

describe('a token of the design’s own that an update overwrote', () => {
  const ink = (value: string) => ({ type: 'color', value }) as const;
  const release = (n: number) =>
    library(
      design([holder('c', ['t']), text('t', 'serif')], ['c'], {
        tokens: n === 1 ? {} : { ink: ink('#222222') },
      }),
      { release: n },
    );

  it('is named when going back cannot give its value again', () => {
    const before = taken(design([], [], { tokens: { ink: ink('#111111') } }), release(1));
    const up = taken(before, release(2), { takeTokens: true });
    const down = take(up, release(1), { rollback: true });
    expect(down.preview.unreturned).toEqual(['ink']);
    expect((down.document as DesignDocument).tokens?.ink).toEqual(ink('#222222'));
  });
});

describe('a token an update stops holding', () => {
  const heading = { type: 'number', value: 700 } as const;
  const release = (n: number) =>
    library(
      design([holder('c', ['t']), text('t', 'serif')], ['c'], {
        tokens: n === 1 ? { heading } : {},
      }),
      { release: n },
    );

  it('is the library’s again after going back, though the design has it meanwhile', () => {
    const before = taken(design([], []), release(1));
    const up = taken(before, release(2));
    const again = run(up, [{ type: 'setToken', name: 'heading', token: heading }]);
    const down = take(again, release(1), { rollback: true }).document as DesignDocument;
    expect(down.libraries?.[0]?.tokens).toEqual(before.libraries?.[0]?.tokens);
  });
});

describe('what the design had before an update is what going back leaves', () => {
  const ink = (value: string): Token => ({ type: 'color', value });
  const down = (doc: DesignDocument, to: ReturnType<typeof library>) =>
    take(reopen(doc), to, { rollback: true }).document as DesignDocument;

  it('keeps a change of its own that the release happened to make too', () => {
    const release = (n: number) =>
      library(design([holder('c', ['t']), text('t', n === 1 ? 'serif' : 'sans-serif')], ['c']), {
        release: n,
      });
    const own = { textStyle: { fontFamily: 'sans-serif' } };
    const before = run(taken(design([], []), release(1)), [
      { type: 'set', id: 'ui:t', props: own },
    ]);
    const up = taken(before, release(2));
    expect(lasting(down(up, release(1)))).toBe(lasting(before));
  });

  it('keeps an override aside that the update had brought back', () => {
    const named = (id: string) => ({ ...text(id, 'serif'), name: 'label' }) as DesignNode;
    const release = (n: number, layers: string[]) =>
      library(design([holder('c', layers), ...layers.map(named)], ['c']), { release: n });
    const [one, two, three] = [release(1, ['a', 'b']), release(2, ['b']), release(3, ['a'])];
    const page = design(
      [{ id: 'board', type: 'artboard', ...box(), children: [] } as DesignNode],
      ['board'],
    );
    const used = run(taken(page, one), [
      {
        type: 'insert',
        parent: 'board',
        nodes: [
          {
            id: 'i',
            type: 'instance',
            ...box(),
            component: 'ui:c',
            overrides: { 'ui:a': { text: 'mine' } },
          } as DesignNode,
        ],
      },
    ]);
    const before = taken(used, two);
    const up = taken(before, three);
    expect((up.nodes.i as { overrides?: object }).overrides).toEqual({ 'ui:a': { text: 'mine' } });
    expect(lasting(down(up, two))).toBe(lasting(before));
  });

  it('takes away again a token the update put in and nothing needs', () => {
    const release = (n: number) =>
      library(
        design([holder('c', ['t']), text('t', 'serif')], ['c'], {
          tokens: { ink: ink(n === 1 ? '#111111' : '#222222') },
        }),
        { release: n },
      );
    const before = run(taken(design([], [], { tokens: { ink: ink('#111111') } }), release(1)), [
      { type: 'setToken', name: 'ink', token: null },
    ]);
    const up = taken(before, release(2));
    expect(lasting(down(up, release(1)))).toBe(lasting(before));
  });
});
