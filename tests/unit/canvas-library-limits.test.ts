/** A release that does not fit says which limit, or which token, is in the way. */
import { describe, expect, it } from 'vitest';
import {
  type Library,
  packLibrary,
  parseLibrary,
  planLibrary,
} from '../../src/canvas/library/index.js';
import type { Asset, DesignDocument, DesignNode, Token } from '../../src/design/index.js';
import { DESIGN_LIMITS } from '../../src/design/index.js';
import { sha256Bytes } from '../../src/spec/sha256.js';
import { box, library, OPTIONS, page, run, source } from './canvas-library-fixture.js';

const picture = (body: string, padding = 0): Asset => {
  const bytes = Buffer.concat([
    Buffer.from([0x89, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.from(body),
    Buffer.alloc(padding),
  ]);
  return {
    mime: 'image/png',
    sha256: sha256Bytes(bytes),
    size: bytes.length,
    data: bytes.toString('base64'),
  };
};
const with_ = (commands: Parameters<typeof run>[1]): Library =>
  library(run(source(), commands), { release: 2 });
const colour = (value: string, modes?: Record<string, string>): Token => ({
  type: 'color',
  value,
  ...(modes ? { modes } : {}),
});
const limit = (doc: DesignDocument, next: Library) => planLibrary(doc, next).blocked;

describe('which limit a release would be over', () => {
  it('names modes', () => {
    const modes = Object.fromEntries(
      Array.from({ length: DESIGN_LIMITS.modes }, (_, i) => [`m${i}`, '#000000']),
    );
    const doc = run(page(), [{ type: 'setToken', name: 'mine', token: colour('#ffffff', modes) }]);
    const next = with_([
      { type: 'setToken', name: 'brand', token: colour('#0a58ca', { extra: '#000000' }) },
    ]);
    const blocked = limit(doc, next);
    expect(blocked?.over).toBe('modes');
    expect(blocked?.message).toContain('token modes');
    expect(blocked?.message).not.toContain('remove layers');
  });

  it('names tokens', () => {
    const tokens = Object.fromEntries(
      Array.from({ length: DESIGN_LIMITS.tokens - 1 }, (_, i) => [`t${i}`, colour('#ffffff')]),
    );
    const doc = page();
    const full = { ...doc, tokens: { ...doc.tokens, ...tokens } };
    const next = with_([
      { type: 'setToken', name: 'more', token: colour('#000000') },
      { type: 'set', id: 'bg', props: { fills: [{ kind: 'solid', color: { token: 'more' } }] } },
    ]);
    expect(limit(full, next)?.over).toBe('tokens');
  });

  it.each([
    ['assets', DESIGN_LIMITS.assets, 0],
    ['assetBytes', 2, 11 * 1024 * 1024],
  ])('names %s', (over, count, padding) => {
    const doc = page();
    const assets = Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`p${i}`, picture(`${i}`, padding)]),
    );
    const full = { ...doc, assets: { ...doc.assets, ...assets } };
    const next = with_([
      { type: 'setAsset', id: 'photo', asset: picture('theirs', padding) },
      {
        type: 'insert',
        parent: 'button',
        nodes: [{ id: 'img', type: 'image', ...box(), asset: 'photo' } as DesignNode],
      },
    ]);
    const blocked = limit(full, next);
    expect(blocked?.over).toBe(over);
    expect(blocked?.message).not.toContain('layers');
  });
});

describe('a token the library needs', () => {
  function needsColour(): Library {
    const packed = packLibrary(
      run(source(), [
        { type: 'setToken', name: 'accent', token: colour('#111111') },
        {
          type: 'set',
          id: 'bg',
          props: { fills: [{ kind: 'solid', color: { token: 'accent' } }] },
        },
      ]),
      { ...OPTIONS, release: 2 },
    );
    if (!packed.ok) throw new Error(packed.message);
    const { accent: _accent, ...tokens } = packed.file.tokens ?? {};
    const parsed = parseLibrary(
      JSON.stringify({ ...packed.file, tokens, requires: [{ name: 'accent', type: 'color' }] }),
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    return parsed.library;
  }

  it('is to be added when the design has none of that name', () => {
    const blocked = limit(page(), needsColour());
    expect(blocked?.needs).toEqual([{ name: 'accent', type: 'color' }]);
    expect(blocked?.message).toContain('add a color token named "accent"');
  });

  it('is to change its type or name when the design has it as another', () => {
    const doc = run(page(), [
      { type: 'setToken', name: 'accent', token: { type: 'number', value: 4 } },
    ]);
    const blocked = limit(doc, needsColour());
    expect(blocked?.needs).toEqual([{ name: 'accent', type: 'color', has: 'number' }]);
    expect(blocked?.message).toContain('change the type of "accent" from number to color');
    expect(blocked?.message).not.toContain('add a color token named "accent"');
  });
});
