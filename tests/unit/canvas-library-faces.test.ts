/** Fonts and token modes a library brings, and the ones it takes away. */
import { describe, expect, it } from 'vitest';
import { packLibrary, parseLibrary, planLibrary } from '../../src/canvas/library/index.js';
import type { Asset, DesignDocument, DesignNode } from '../../src/design/index.js';
import { sha256Bytes } from '../../src/spec/sha256.js';
import {
  box,
  design,
  instance,
  library,
  reopen,
  run,
  take,
  taken,
} from './canvas-library-fixture.js';

// The signature a TrueType file opens with, so the bytes pass for a font.
const ttf = (body: string) => Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.from(body)]);
const face = (body: string, family = 'Brand Sans', weight = 400): Asset => ({
  mime: 'font/ttf',
  sha256: sha256Bytes(ttf(body)),
  size: ttf(body).length,
  data: ttf(body).toString('base64'),
  family,
  weight,
  fontStyle: 'normal',
});

const shared = (assets: Record<string, Asset>, family: unknown, extra: object = {}) =>
  design(
    [
      { id: 'c', type: 'component', ...box(), children: ['t'] },
      {
        id: 't',
        type: 'text',
        ...box(),
        text: 'a',
        textStyle: { fontFamily: family },
      } as DesignNode,
    ],
    ['c'],
    { assets, ...extra },
  );
const empty = (extra: object = {}) => design([], [], extra);
const fontsOf = (doc: DesignDocument) =>
  Object.entries(doc.assets ?? {}).map(([id, a]) => `${id}:${a.family}:${a.weight}`);

describe('one face from two places', () => {
  const one = face('face-one');

  it('is shared with a font the design already has, which stays the design’s', () => {
    const lib = library(shared({ f: one }, 'Brand Sans'));
    const doc = taken(empty({ assets: { mine: one } }), lib);
    expect(Object.keys(doc.assets ?? {})).toEqual(['mine']);
    const without = library(shared({}, 'serif'), { release: 2 });
    expect(Object.keys(taken(doc, without).assets ?? {})).toEqual(['mine']);
  });

  it('stays while another library still needs it', () => {
    const a = library(shared({ f: one }, 'Brand Sans'), { id: 'a' });
    const b = library(shared({ g: one }, 'Brand Sans'), { id: 'b' });
    const doc = reopen(taken(taken(empty(), a), b));
    expect(Object.keys(doc.assets ?? {})).toEqual(['a:f']);
    const without = library(shared({}, 'serif'), { id: 'a', release: 2 });
    const updated = taken(doc, without);
    expect(Object.keys(updated.assets ?? {})).toEqual(['a:f']);
    const neither = library(shared({}, 'serif'), { id: 'b', release: 2 });
    expect(Object.keys(taken(updated, neither).assets ?? {})).toEqual([]);
  });

  it('that differs is reported with asset and library, and the named step works', () => {
    const a = library(shared({ f: one }, 'Brand Sans'), { id: 'a' });
    const b = library(shared({ g: face('face-two') }, 'Brand Sans'), { id: 'b' });
    const doc = taken(empty(), a);
    const plan = planLibrary(doc, b);
    expect(plan.blocked?.code).toBe('FONT_CONFLICT');
    expect(plan.blocked?.message).toContain('"b:g" of library "b"');
    expect(plan.blocked?.message).toContain('"a:f" of library "a"');
    expect(plan.blocked?.message).toContain('--keep-fonts');
    const kept = taken(doc, b, { keepFonts: true });
    expect(Object.keys(kept.assets ?? {})).toEqual(['a:f']);
    expect(kept.libraries?.map((l) => l.id)).toEqual(['a', 'b']);
  });

  it('is the same font when the bytes are the same, under whatever asset id', () => {
    const regular = face('face-one');
    const bold = face('face-x', 'Brand Sans', 700);
    const first = library(shared({ f: regular }, 'Brand Sans'));
    const second = library(shared({ f: bold }, 'Brand Sans'), { release: 2 });
    const had = taken(empty(), first);
    const doc = reopen({ ...had, assets: { ...had.assets, mine: bold } });
    const plan = take(doc, second);
    expect(plan.blocked).toBeUndefined();
    expect(plan.preview.keptFonts).toEqual([]);
    const updated = plan.document as DesignDocument;
    // The regular face is no longer in the release and a layer may still want it.
    expect(fontsOf(updated)).toEqual(['mine:Brand Sans:700', 'ui:f:Brand Sans:400']);
    expect(plan.preview.missing).toEqual([
      { kind: 'asset', id: 'ui:f', reason: 'removed-from-library' },
    ]);
    const rolled = take(reopen(updated), first, { rollback: true }).document as DesignDocument;
    expect(rolled.assets?.mine).toEqual(bold);
    expect(rolled.assets?.['ui:f']).toEqual(regular);
  });

  it('is replaced when the library renames its own', () => {
    const doc = taken(empty(), library(shared({ f: one }, 'Brand Sans')));
    const renamed = library(shared({ f2: face('face-two') }, 'Brand Sans'), { release: 2 });
    expect(Object.keys(taken(doc, renamed).assets ?? {})).toEqual(['ui:f2']);
  });
});

describe('fonts a token names', () => {
  const tokens = {
    body: { type: 'font', value: { token: 'face' }, modes: { dark: 'Night' } },
    face: { type: 'font', value: 'Brand Sans' },
  };

  it('are packed through aliases and modes, every weight', () => {
    const doc = shared(
      { r: face('regular'), b: face('bold', 'Brand Sans', 700), n: face('night', 'Night') },
      { token: 'body' },
      { tokens },
    );
    const packed = packLibrary(doc, { id: 'ui', release: 1 });
    if (!packed.ok) throw new Error(packed.message);
    expect(Object.keys(packed.file.assets ?? {}).sort()).toEqual(['b', 'n', 'r']);
    expect(fontsOf(taken(empty(), library(doc)))).toHaveLength(3);
  });

  it('are reported missing when nothing supplies them', () => {
    const lib = library(shared({}, { token: 'body' }, { tokens }));
    expect(planLibrary(empty(), lib).preview.missing).toEqual([
      { kind: 'font', id: 'Brand Sans', reason: 'font-not-supplied' },
      { kind: 'font', id: 'Night', reason: 'font-not-supplied' },
    ]);
    const generic = library(shared({}, 'sans-serif'));
    expect(planLibrary(empty(), generic).preview.missing).toEqual([]);
  });
});

describe('a mode the release drops', () => {
  const made = (release: number, mode: string) =>
    library(
      design(
        [
          { id: 'c', type: 'component', ...box(), children: ['s'] },
          {
            id: 's',
            type: 'shape',
            ...box(),
            shape: 'rectangle',
            fills: [{ kind: 'solid', color: { token: 'bg' } }],
          } as DesignNode,
        ],
        ['c'],
        { tokens: { bg: { type: 'color', value: '#ffffff', modes: { [mode]: '#000000' } } } },
      ),
      { release },
    );

  it('is named in the preview and cleared by applying it', () => {
    const doc = run(taken(empty(), made(1, 'dark')), [
      { type: 'setMode', mode: 'dark' },
      { type: 'insert', parent: null, nodes: [instance('i', 'ui:c')] },
    ]);
    const plan = take(doc, made(2, 'night'));
    expect(plan.preview.droppedMode).toBe('dark');
    expect(plan.document?.mode).toBeUndefined();
    expect(take(doc, made(2, 'dark')).preview.droppedMode).toBeUndefined();
  });
});

describe('content borrowed from another library', () => {
  const acme = () =>
    library(shared({ f: face('face-one') }, 'Brand Sans'), {
      id: 'acme',
      license: { spdx: 'LicenseRef-Acme', holder: 'Acme' },
      provenance: { author: 'Acme design' },
    });

  it('keeps its own terms when packed again, and the next design is told', () => {
    const doc = run(taken(empty(), acme()), [
      {
        type: 'insert',
        parent: null,
        nodes: [
          { id: 'hero', type: 'component', ...box(), children: ['in'] },
          instance('in', 'acme:c'),
        ],
      },
    ]);
    const packed = packLibrary(doc, { id: 'mine', release: 1, license: { spdx: 'MIT' } });
    if (!packed.ok) throw new Error(packed.message);
    const notice = {
      library: 'acme',
      release: 1,
      license: { spdx: 'LicenseRef-Acme', holder: 'Acme' },
      provenance: { author: 'Acme design' },
      components: ['acme:c'],
    };
    expect(packed.file.notices).toEqual([notice]);
    expect(packed.warnings).toHaveLength(1);
    expect(packed.warnings[0]).toContain('"acme"');
    expect(packed.warnings[0]).toContain('LicenseRef-Acme, Acme');
    const read = parseLibrary(JSON.stringify(packed.file));
    if (!read.ok) throw new Error(JSON.stringify(read.problems));
    const plan = take(empty(), read.library);
    expect(plan.preview.notices).toEqual([{ ...notice, components: ['mine:acme:c'] }]);
    expect(plan.document?.libraries?.[0]?.notices).toEqual(plan.preview.notices);
  });
});

describe('terms in a preview', () => {
  const made = (release: number, spdx: string, holder: string) =>
    library(shared({}, 'serif'), { release, license: { spdx, holder } });

  it('shows them, and the earlier ones when they change', () => {
    const first = take(empty(), made(1, 'MIT', 'Example'));
    expect(first.preview.license).toEqual({ declared: true, spdx: 'MIT', holder: 'Example' });
    const next = take(first.document as DesignDocument, made(2, 'Apache-2.0', 'Other'));
    expect(next.preview.license).toEqual({
      declared: true,
      spdx: 'Apache-2.0',
      holder: 'Other',
      was: { spdx: 'MIT', holder: 'Example' },
    });
  });
});

/** A text in the family, at the weight a test gives it. */
const asking = (weight: unknown): DesignNode =>
  ({
    id: 'mine',
    type: 'text',
    ...box(),
    text: 'a',
    textStyle: { fontFamily: 'Brand Sans', fontWeight: weight },
  }) as DesignNode;
const releaseOf = (assets: Record<string, Asset>, release: number) =>
  library(shared(assets, 'Brand Sans'), { release });

describe('going back over a release that added a face', () => {
  const regular = face('regular');
  const bold = face('bold', 'Brand Sans', 700);

  it.each([
    ['an alias', { heading: { type: 'number', value: { token: 'bold' } } }, undefined],
    [
      'a mode of an alias',
      { heading: { type: 'number', value: 400, modes: { dark: { token: 'bold' } } } },
      'dark',
    ],
  ])('keeps a face a layer asks for through %s', (_name, extra, mode) => {
    const one = releaseOf({ r: regular }, 1);
    const before = run(taken(empty(), one), [
      { type: 'setToken', name: 'bold', token: { type: 'number', value: 700 } },
      ...Object.entries(extra).map(([name, token]) => ({ type: 'setToken', name, token }) as const),
      { type: 'insert', parent: null, nodes: [asking({ token: 'heading' })] },
      ...(mode ? [{ type: 'setMode', mode } as const] : []),
    ]);
    const updated = taken(before, releaseOf({ r: regular, b: bold }, 2));
    const down = take(updated, one, { rollback: true });
    expect(down.preview.missing).toContainEqual({
      kind: 'asset',
      id: 'ui:b',
      reason: 'removed-from-library',
    });
    expect(Object.keys((down.document as DesignDocument).assets ?? {})).toContain('ui:b');
  });

  it('keeps a face the design held before the update that is taken back', () => {
    const one = releaseOf({ r: regular, b: bold }, 1);
    const two = releaseOf({ r: regular }, 2);
    const held = taken(
      run(taken(empty(), one), [{ type: 'insert', parent: null, nodes: [asking(400)] }]),
      two,
    );
    expect(Object.keys(held.assets ?? {})).toContain('ui:b');
    const updated = taken(held, releaseOf({ r: regular }, 3));
    const down = take(updated, two, { rollback: true });
    expect(Object.keys((down.document as DesignDocument).assets ?? {})).toContain('ui:b');
    expect(down.preview.changed.removed).toEqual([]);
  });

  it('still removes a spare face the update itself brought', () => {
    const one = releaseOf({ r: regular }, 1);
    const before = run(taken(empty(), one), [
      { type: 'insert', parent: null, nodes: [asking(400)] },
    ]);
    const updated = taken(before, releaseOf({ r: regular, b: bold }, 2));
    const down = take(updated, one, { rollback: true });
    expect(Object.keys((down.document as DesignDocument).assets ?? {})).toEqual(['ui:r']);
  });
});
