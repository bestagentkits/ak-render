// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into nodes.
/** What a style lock keeps of the font files a layer is set in. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { documentFonts, FONT_LIMITS } from '../../src/canvas/text/index.js';
import { nodeDecompressors } from '../../src/canvas/text/node-fonts.js';
import {
  applyCommands,
  type Command,
  type DesignDocument,
  parseDesign,
  serializeDesign,
} from '../../src/design/index.js';
import { sha256Bytes } from '../../src/spec/sha256.js';
import { card } from './design-fixture.js';

const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const setFont = (id: string, asset: unknown): Command => ({
  type: 'setAsset',
  id,
  asset: asset as any,
});
function edited(doc: DesignDocument, ...commands: Command[]): DesignDocument {
  const result = applyCommands(doc, commands);
  if (!result.ok) throw new Error(result.message);
  return result.document;
}
const outcome = (doc: DesignDocument, ...commands: Command[]) => {
  const result = applyCommands(doc, commands, { allowLockChanges: false });
  return result.ok ? 'applied' : result.code;
};

function font(bytes: Buffer, family: string) {
  return {
    mime: 'font/woff2',
    sha256: sha256Bytes(bytes),
    size: bytes.length,
    data: bytes.toString('base64'),
    family,
    weight: [100, 900],
    fontStyle: 'normal',
  };
}
const real = font(
  readFileSync(new URL('../../assets/fonts/fraunces/latin.woff2', import.meta.url)),
  'Fraunces X',
);
const { data: _bytes, ...bare } = real;

/** A locked title set in an embedded face. */
const titled = (asset: unknown = real) =>
  edited(
    card(),
    setFont('zfont', asset),
    set('title', { textStyle: { fontFamily: 'Fraunces X', fontSize: 40 }, runs: null }),
    { type: 'setLocks', id: 'title', locks: { style: true } },
  );

describe('the bytes of a font that sets locked text', () => {
  it('may not be taken out of the design, nor its size changed', () => {
    const doc = titled();
    expect(outcome(doc, setFont('zfont', bare))).toBe('LOCKED');
    expect(outcome(doc, setFont('zfont', { ...bare, size: 16 }))).toBe('LOCKED');
  });

  it('may be put back where they are missing', () => {
    const doc = titled(bare);
    expect(outcome(doc, setFont('zfont', real))).toBe('applied');
    expect(outcome(doc, setFont('zfont', { ...bare, size: bare.size + 1 }))).toBe('LOCKED');
  });
});

/** A font file of a few bytes that asks for `length` bytes of tables. */
function greedy(length: number, seed: number): Buffer {
  const out = Buffer.alloc(64);
  out.write('wOF2');
  out.writeUInt16BE(1, 12);
  out.writeUInt32BE(8, 20);
  const base128 = [length & 0x7f];
  for (let rest = length >>> 7; rest > 0; rest >>>= 7) base128.unshift(0x80 | (rest & 0x7f));
  out.set([0x01, ...base128], 48);
  out[63] = seed;
  return out;
}

const loads = (doc: DesignDocument, family: string) => {
  const saved = parseDesign(serializeDesign(doc));
  if (!saved.ok) throw new Error('reopen');
  const fonts = [doc, saved.document].map((d) => documentFonts(d, nodeDecompressors));
  return fonts.every((loaded) => loaded.faces.some((face) => face.family === family));
};

describe('other fonts in the same design', () => {
  it.each([
    ['sorting before it', (i: number) => `a${i}`],
    ['with numbers for ids', (i: number) => `${i}`],
  ])('cannot displace a used face by number, %s', (_, id) => {
    const junk = Array.from({ length: FONT_LIMITS.documentFaces }, (_, i) =>
      setFont(id(i), font(greedy(16, i), `Aardvark ${i}`)),
    );
    const result = applyCommands(titled(), junk, { allowLockChanges: false });
    if (!result.ok) throw new Error(result.message);
    expect(loads(result.document, 'Fraunces X')).toBe(true);
  });

  it('cannot use up the size a locked face needs, even when text is set in them', () => {
    const junk = Array.from({ length: 4 }, (_, i) =>
      setFont(`a${i}`, font(greedy(32 << 20, i), `Aardvark ${i}`)),
    );
    const spread = set('label', {
      textStyle: { fontFamily: 'Aardvark 0' },
      runs: [1, 2].map((i) => ({
        start: i - 1,
        end: i,
        textStyle: { fontFamily: `Aardvark ${i}` },
      })),
    });
    const result = applyCommands(titled(), [...junk, spread], { allowLockChanges: false });
    if (!result.ok) throw new Error(result.message);
    expect(loads(result.document, 'Fraunces X')).toBe(true);
  });

  it('load after the ones text uses, in an order their ids do not decide', () => {
    const doc = edited(
      card(),
      setFont('a', font(greedy(16, 1), 'Unused')),
      setFont('b', font(greedy(16, 2), 'Used B')),
      setFont('c', font(greedy(16, 3), 'Used A')),
      set('label', { textStyle: { fontFamily: 'Used B' } }),
      set('title', { textStyle: { fontFamily: 'Used A' }, runs: null }),
    );
    const order = documentFonts(doc, nodeDecompressors).problems.map((p) => p.asset);
    expect(order).toEqual(['c', 'b', 'a']);
  });
});
