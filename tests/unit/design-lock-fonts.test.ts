// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into nodes.
/** What a style lock keeps of the font files a layer is set in. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { documentFonts, FONT_LIMITS } from '../../src/canvas/text/index.js';
import { nodeDecompressors } from '../../src/canvas/text/node-fonts.js';
import {
  applyCommands,
  type Command,
  createDesignSession,
  DEFAULT_FONT_FAMILY,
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

describe('a face without its bytes beside a copy that has them', () => {
  const doc = () => edited(titled(), setFont('z', { ...bare, family: 'Zed' }));

  it.each([
    ['moving the layer', set('title', { x: 5 })],
    ['typing in it', set('title', { text: 'Thẻ giới thiệu' })],
    [
      'changing an unrelated token',
      { type: 'setToken', name: 'spare', token: { type: 'color', value: '#222222' } },
    ],
    ['adding an unrelated font', setFont('y', font(greedy(16, 1), 'Unused'))],
    ['removing the bare copy', setFont('z', null)],
    ['filling the bare copy', setFont('z', { ...real, family: 'Zed' })],
  ] as Array<[string, Command]>)('refuses nothing for %s', (_, change) => {
    expect(outcome(doc(), change)).toBe('applied');
    const saved = parseDesign(serializeDesign(doc()));
    if (!saved.ok) throw new Error('reopen');
    expect(outcome(saved.document, change)).toBe('applied');
    expect(createDesignSession(doc()).apply([change], { allowLockChanges: false }).ok).toBe(true);
  });

  it('still keeps the bytes of the face the layer is set in', () => {
    expect(outcome(doc(), setFont('zfont', bare))).toBe('LOCKED');
    expect(outcome(doc(), setFont('zfont', null))).toBe('LOCKED');
  });

  it('can be unlocked by someone who may change locks', () => {
    const unlock: Command = { type: 'setLocks', id: 'title', locks: {} };
    expect(applyCommands(doc(), [unlock]).ok).toBe(true);
    expect(createDesignSession(doc()).apply([unlock]).ok).toBe(true);
  });
});

describe('random fonts beside random commands', () => {
  const FAMILIES = ['Alpha', 'Beta', DEFAULT_FONT_FAMILY];
  const locked = ['title', 'label'];
  /** What a locked layer resolves to: each face of each family it names, and whether it is there. */
  function resolves(doc: DesignDocument, id: string): Map<string, boolean> {
    const node = doc.nodes[id] as any;
    const named = [node.textStyle, ...(node.runs ?? []).map((r: any) => r.textStyle)];
    const families = named.map((style, i) => {
      const family = style?.fontFamily;
      if (family?.token) return (doc.tokens?.[family.token] as any).value as string;
      return family ?? (i === 0 ? DEFAULT_FONT_FAMILY : undefined);
    });
    const out = new Map<string, boolean>();
    for (const asset of Object.values(doc.assets ?? {}) as any[])
      if (asset.mime.startsWith('font/') && families.includes(asset.family))
        out.set(
          [asset.family, asset.fontStyle, asset.weight, asset.sha256, asset.size].join(),
          asset.data !== undefined,
        );
    return out;
  }
  const lost = (before: DesignDocument, after: DesignDocument) =>
    locked.some((id) => {
      const [was, is] = [resolves(before, id), resolves(after, id)];
      if (was.size !== is.size) return true;
      return [...was].some(([face, held]) => !is.has(face) || (held && !is.get(face)));
    });

  it('refuses exactly what changes the faces or bytes of a locked layer', () => {
    let seed = 11;
    const next = (bound: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % bound;
    };
    const pick = <T>(list: readonly T[]) => list[next(list.length)] as T;
    const files = [1, 2, 3].map((i) => font(greedy(16, i), 'Alpha'));
    const asset = () => {
      const { data, ...rest } = pick(files);
      return {
        ...rest,
        family: pick(FAMILIES),
        fontStyle: pick(['normal', 'italic']),
        ...(next(2) === 0 && { data }),
      };
    };
    const ids = ['a', 'b', 'c', 'd'];
    const counts = { applied: 0, LOCKED: 0 };
    for (let round = 0; round < 250; round += 1) {
      let doc = edited(
        card(),
        set('title', {
          textStyle: { fontFamily: pick([...FAMILIES, { token: 'body' }]), fontSize: 20 },
          runs: next(2) ? [{ start: 0, end: 3, textStyle: { fontFamily: pick(FAMILIES) } }] : null,
        }),
      );
      for (const id of ids) {
        const made = applyCommands(doc, [setFont(id, asset())]);
        if (made.ok) doc = made.document;
      }
      doc = edited(
        doc,
        { type: 'setLocks', id: 'title', locks: { style: true } },
        { type: 'setLocks', id: 'label', locks: { style: true } },
      );
      for (let step = 0; step < 8; step += 1) {
        const command: Command = pick<() => Command>([
          () => setFont(pick(ids), asset()),
          () => setFont(pick(ids), asset()),
          () => setFont(pick(ids), null),
          () => set('title', { x: next(50) }),
          () => set('title', { text: `${(doc.nodes.title as any).text}x` }),
          () => ({
            type: 'setToken',
            name: 'brand',
            token: { type: 'color', value: `#00000${next(10)}` },
          }),
        ])();
        const unchecked = applyCommands(doc, [
          { type: 'setLocks', id: 'title', locks: {} },
          { type: 'setLocks', id: 'label', locks: {} },
        ]);
        expect(unchecked.ok, `round ${round}: unlocking`).toBe(true);
        if (!unchecked.ok) return;
        const plain = applyCommands(unchecked.document, [command]);
        if (!plain.ok) continue;
        const expected = lost(doc, plain.document) ? 'LOCKED' : 'applied';
        const result = applyCommands(doc, [command], { allowLockChanges: false });
        const got = result.ok ? 'applied' : result.code;
        expect(got, `round ${round}.${step}: ${JSON.stringify(command).slice(0, 200)}`).toBe(
          expected,
        );
        counts[expected] += 1;
        if (result.ok) doc = result.document;
      }
    }
    expect(Math.min(counts.applied, counts.LOCKED)).toBeGreaterThan(100);
  }, 120_000);
});
