// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into nodes.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FAMILY } from '../../src/canvas/text/fonts.js';
import {
  applyCommands,
  type Command,
  createDesignSession,
  DEFAULT_FONT_FAMILY,
  type DesignDocument,
} from '../../src/design/index.js';
import { card } from './design-fixture.js';

const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const lockStyle: Command = { type: 'setLocks', id: 'title', locks: { style: true } };
function edited(doc: DesignDocument, ...commands: Command[]): DesignDocument {
  const result = applyCommands(doc, commands);
  if (!result.ok) throw new Error(result.message);
  return result.document;
}
const node = (doc: DesignDocument, id: string) => doc.nodes[id] as any;
const bold = { fontWeight: 700 };
const run = (start: number, end: number, textStyle: object = bold) => ({ start, end, textStyle });

function face(family: string, seed = 1): any {
  const bytes = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(12, seed)]);
  return {
    mime: 'font/woff2',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    data: bytes.toString('base64'),
    family,
    weight: [100, 900],
    fontStyle: 'normal',
  };
}
const setFont = (asset: unknown): Command => ({ type: 'setAsset', id: 'f', asset: asset as any });

describe('a style lock and the default family', () => {
  const locked = (textStyle: object, runs: object[] | null = null) =>
    edited(card(), set('title', { textStyle, runs }), lockStyle);
  const outcome = (doc: DesignDocument, command: Command) => {
    const result = applyCommands(doc, [command], { allowLockChanges: false });
    return result.ok ? 'applied' : result.code;
  };

  it('is one family for the lock and for layout', () => {
    expect(DEFAULT_FONT_FAMILY).toBe('AK Geist');
    expect(DEFAULT_FAMILY).toBe(DEFAULT_FONT_FAMILY);
  });

  it('refuses adding, replacing and removing the font of text that names no family', () => {
    const doc = locked({ fontSize: 40 });
    expect(outcome(doc, setFont(face(DEFAULT_FONT_FAMILY)))).toBe('LOCKED');
    const held = edited(card(), setFont(face(DEFAULT_FONT_FAMILY)));
    const withFont = edited(held, set('title', { textStyle: { fontSize: 40 } }), lockStyle);
    expect(outcome(withFont, setFont(face(DEFAULT_FONT_FAMILY, 2)))).toBe('LOCKED');
    expect(outcome(withFont, setFont(null))).toBe('LOCKED');
  });

  it('counts a run that names a family, and lets the others inherit the layer', () => {
    const named = locked({ fontSize: 40 }, [run(0, 3, { fontFamily: 'Inter' })]);
    expect(outcome(named, setFont(face('Inter')))).toBe('LOCKED');
    expect(outcome(named, setFont(face(DEFAULT_FONT_FAMILY)))).toBe('LOCKED');
    const inherits = locked({ fontFamily: 'Inter' }, [run(0, 3)]);
    expect(outcome(inherits, setFont(face(DEFAULT_FONT_FAMILY)))).toBe('applied');
    expect(outcome(inherits, setFont(face('Inter')))).toBe('LOCKED');
  });
});

/** The title as plain text in the block style, then the given runs. */
const titled = (text: string, runs: object[] | null = null) =>
  edited(card(), set('title', { text, textStyle: {}, runs }));
function reset(doc: DesignDocument, aspect: 'content' | 'style', baseline: DesignDocument) {
  const session = createDesignSession(doc);
  const result = session.reset('title', aspect, baseline);
  if (!result.ok) throw new Error(result.message);
  const { text, runs } = node(session.document, 'title');
  return { text, runs: runs ?? [] };
}

describe('a reset keeps the styling with its characters', () => {
  const baseline = titled('Hello world', [run(6, 11)]);
  const inserted = () => titled('Big Hello world', [run(10, 15)]);

  it('moves styling with the text when the content is reset, locked or not', () => {
    const expected = { text: 'Hello world', runs: [run(6, 11)] };
    expect(reset(inserted(), 'content', baseline)).toEqual(expected);
    expect(reset(edited(inserted(), lockStyle), 'content', baseline)).toEqual(expected);
  });

  it('keeps styling given since the baseline', () => {
    const now = titled('Hello brave world', [run(0, 5), run(12, 17)]);
    expect(reset(now, 'content', baseline).runs).toEqual([run(0, 5), run(6, 11)]);
  });

  it('brings restored characters back in their old style, unless a lock forbids it', () => {
    const cut = titled('Hello ');
    expect(reset(cut, 'content', baseline)).toEqual({ text: 'Hello world', runs: [run(6, 11)] });
    expect(reset(edited(cut, lockStyle), 'content', baseline)).toEqual({
      text: 'Hello world',
      runs: [],
    });
  });

  it('leaves the styling alone when a style reset has nothing to undo', () => {
    expect(reset(inserted(), 'style', baseline)).toEqual({
      text: 'Big Hello world',
      runs: [run(10, 15)],
    });
    const session = createDesignSession(edited(inserted(), lockStyle));
    expect(session.reset('title', 'style', baseline).ok).toBe(true);
  });

  it('puts the baseline styling on the current text', () => {
    const now = titled('Big Hello world', [run(0, 3)]);
    expect(reset(now, 'style', baseline).runs).toEqual([run(10, 15)]);
  });

  it('is accepted under a style lock whatever the two texts are', () => {
    let seed = 7;
    const next = (bound: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % bound;
    };
    const styles = [{}, bold, { italic: true }, { fontSize: 30 }];
    // Two emoji that share half their code units, flags, and a letter with and
    // without its mark.
    const letters = ['a', 'b', ' ', '\u{1F600}', '\u{1F601}', 'e', 'e\u0301'];
    letters.push('\u{1F1FB}\u{1F1F3}', '\u{1F1F3}\u{1F1FB}');
    const sample = () => {
      const units = Array.from({ length: next(12) }, () => letters[next(letters.length)] as string);
      // Runs cover whole characters, as the editor writes them.
      const runs = [];
      for (let i = 0, start = 0; i < units.length; ) {
        const taken = units.slice(i, i + 1 + next(3));
        const end = start + taken.join('').length;
        const style = styles[next(4)] as object;
        if (Object.keys(style).length > 0) runs.push(run(start, end, style));
        i += taken.length;
        start = end;
      }
      return titled(units.join(''), runs);
    };
    for (let round = 0; round < 1_500; round += 1) {
      const [baseline, now] = [sample(), sample()];
      const session = createDesignSession(edited(now, lockStyle));
      const result = session.reset('title', 'content', baseline);
      expect(result.ok, `round ${round}: ${result.ok ? '' : result.message}`).toBe(true);
      expect(node(session.document, 'title').text).toBe(node(baseline, 'title').text);
    }
  }, 60_000);

  it('lines up a long text in bounded time', () => {
    const long = 'ab '.repeat(30_000);
    const baseline = titled(long, [run(0, 5)]);
    const now = titled(`x${long}y`, [run(1, 6)]);
    const started = performance.now();
    expect(reset(now, 'content', baseline)).toEqual({ text: long, runs: [run(0, 5)] });
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it.each([
    ['emoji that share half their code units', '\u{1F600}', '\u{1F601}'],
    ['flags that share one', '\u{1F1FB}\u{1F1F3}', '\u{1F1EF}\u{1F1F5}'],
  ])('keeps the styling of %s apart', (_, one, other) => {
    const italic = { italic: true };
    const now = titled(`${one}${other}`, [run(one.length, one.length + other.length, italic)]);
    const expected = { text: other, runs: [run(0, other.length, italic)] };
    expect(reset(now, 'content', titled(other))).toEqual(expected);
    expect(reset(edited(now, lockStyle), 'content', titled(other))).toEqual(expected);
  });

  it('gives back the styling of a sibling no lock covers', () => {
    const base = edited(
      card(),
      set('title', { text: 'Hello world', textStyle: {}, runs: [run(6, 11)] }),
      {
        type: 'insert',
        parent: 'panel',
        nodes: [
          {
            id: 'body',
            type: 'text',
            x: 0,
            y: 100,
            width: 200,
            height: 40,
            text: 'Buy now today',
            runs: [run(4, 7)],
          },
        ],
      } as any,
    );
    const cut = edited(
      base,
      set('title', { text: 'Hello ', runs: null }),
      set('body', { text: 'Buy today', runs: null }),
      lockStyle,
    );
    const session = createDesignSession(cut);
    expect(session.reset('panel', 'content', base).ok).toBe(true);
    expect(node(session.document, 'body').runs).toEqual([run(4, 7)]);
    expect(node(session.document, 'title').text).toBe('Hello world');
    expect(node(session.document, 'title').runs).toBeUndefined();
  });

  it('never cuts a surrogate pair or a grapheme', () => {
    const letters = titled('ab', [run(1, 2)]);
    const emoji = titled('\u{1F600}');
    for (const aspect of ['style', 'content'] as const) {
      expect(() => reset(emoji, aspect, letters)).not.toThrow();
      expect(() => reset(letters, aspect, emoji)).not.toThrow();
    }
    // One family emoji out of another: the shared halves must not split either.
    const before = titled('x\u{1F468}\u200d\u{1F469}y', [run(1, 6)]);
    const after = titled('x\u{1F468}\u200d\u{1F467}y');
    for (const { start, end } of reset(after, 'style', before).runs)
      expect([start, end]).toEqual([1, 6]);
    const accented = reset(titled('e\u0301x'), 'style', titled('ex', [run(0, 1)])).runs;
    expect(accented).toEqual([run(0, 2)]);
  });
});

describe('what a refusal for restyling says', () => {
  const sale = () => edited(titled('Big summer sale', [run(0, 3)]), lockStyle);
  const words = 'Winter offers';

  it('refuses a mixed-style replacement at once and says what to do', () => {
    const result = applyCommands(sale(), [set('title', { text: words, runs: [run(0, 13)] })]);
    expect(result).toMatchObject({ ok: false, code: 'LOCKED' });
    const message = result.ok ? '' : result.message;
    expect(message).toContain('smaller');
    expect(message).toContain('unlock');
  });

  it('accepts the same words typed a letter at a time, each step being allowed', () => {
    let doc = sale();
    for (let i = 1; i <= words.length; i += 1)
      doc = edited(doc, set('title', { text: words.slice(0, i), runs: [run(0, i)] }));
    expect(node(doc, 'title').text).toBe(words);
  });

  it('says when a text change was too large to compare', () => {
    const long = titled('a'.repeat(100_000), [run(0, 50_000)]);
    const result = applyCommands(edited(long, lockStyle), [
      set('title', { text: 'b'.repeat(100_000), runs: [run(0, 50_000)] }),
    ]);
    expect(result).toMatchObject({ ok: false, code: 'LOCKED' });
    expect(result.ok ? '' : result.message).toContain('too large to compare');
  });
});

describe('a content reset of a locked instance', () => {
  const italic = { italic: true };
  const override = (patch: object): Command => set('use', { overrides: { label: patch } });
  const lockUse: Command = { type: 'setLocks', id: 'use', locks: { style: true } };
  const setUp = (patch: object, now: object, label: Record<string, unknown> = {}) => {
    const base = edited(card(), set('label', label), override(patch));
    const locked = edited(base, lockUse);
    const result = applyCommands(locked, [override(now)], { allowLockChanges: false });
    if (!result.ok) throw new Error(result.message);
    return { base, doc: result.document };
  };
  const sale = { text: 'Big sale', runs: [run(0, 3)] };

  it.each(['use', 'board'])('brings deleted override text back through %s', (id) => {
    const { base, doc } = setUp(sale, { text: ' sale', runs: [] });
    const session = createDesignSession(doc);
    const result = session.reset(id, 'content', base, { allowLockChanges: false });
    expect(result.ok ? 'applied' : result.message).toBe('applied');
    expect(node(session.document, 'use').overrides.label).toEqual({ text: 'Big sale' });
  });

  it('keeps the current style of the characters it keeps', () => {
    const { base, doc } = setUp(
      { text: 'Big sale', runs: [run(0, 3), run(4, 8, italic)] },
      { text: ' sale', runs: [run(1, 5, italic)] },
    );
    const session = createDesignSession(doc);
    expect(session.reset('use', 'content', base, { allowLockChanges: false }).ok).toBe(true);
    expect(node(session.document, 'use').overrides.label).toEqual({
      text: 'Big sale',
      runs: [run(4, 8, italic)],
    });
  });

  it('goes back to the definition text, inherited runs included', () => {
    const label = { text: 'Big sale', runs: [run(0, 3)] };
    const { base, doc } = setUp({ hidden: false }, { hidden: false, text: ' sale' }, label);
    const session = createDesignSession(doc);
    expect(session.reset('use', 'content', base, { allowLockChanges: false }).ok).toBe(true);
    const patch = node(session.document, 'use').overrides.label;
    expect(patch.text).toBeUndefined();
    expect(patch.hidden).toBe(false);
  });
});

describe('a content reset of locked overrides, whatever they hold', () => {
  it('is accepted and puts the baseline text back', () => {
    let seed = 23;
    const next = (bound: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % bound;
    };
    const styles = [{}, bold, { italic: true }];
    const letters = ['a', 'b', ' ', 'e', 'e\u0301', '\u{1F600}'];
    const sample = () => {
      const units = Array.from({ length: next(8) }, () => letters[next(letters.length)] as string);
      const runs: object[] = [];
      for (let i = 0, start = 0; i < units.length; ) {
        const taken = units.slice(i, i + 1 + next(3));
        const end = start + taken.join('').length;
        const style = styles[next(3)] as object;
        const href = next(4) === 0 ? 'https://example.com/a' : undefined;
        if (Object.keys(style).length > 0 || href)
          runs.push({ ...run(start, end, style), ...(href && { href }) });
        i += taken.length;
        start = end;
      }
      return { text: units.join(''), runs };
    };
    const patch = () => {
      const { text, runs } = sample();
      const kind = next(3);
      if (kind === 0) return { opacity: 0.5 };
      return kind === 1 ? { text } : { text, runs };
    };
    const label = (doc: DesignDocument) => {
      const own = node(doc, 'use').overrides?.label ?? {};
      return own.text ?? node(doc, 'label').text;
    };
    for (let round = 0; round < 1_500; round += 1) {
      const inherited = set('label', sample());
      const [then, now] = [patch(), patch()];
      const base = edited(card(), inherited, set('use', { overrides: { label: then } }));
      const doc = edited(card(), inherited, set('use', { overrides: { label: now } }), {
        type: 'setLocks',
        id: 'use',
        locks: { style: true },
      });
      const session = createDesignSession(doc);
      const result = session.reset('use', 'content', base, { allowLockChanges: false });
      expect(result.ok ? '' : result.message, `round ${round}`).toBe('');
      expect(label(session.document), `round ${round}`).toBe(label(base));
    }
  }, 120_000);
});

describe('a replaced character keeps its styling only for the same letter', () => {
  const italic = { italic: true };
  const replaced = (was: string, is: string) =>
    reset(titled(`x ${was} y`, [run(2, 2 + was.length, italic)]), 'content', titled(`x ${is} y`));

  it.each([
    ['an accent gained', 'e', '\u1EBF'],
    ['an accent lost', 'e\u0301', 'e'],
    ['a horn and a tone', 'u', '\u1EF1'],
    ['a stroked d', 'd', '\u0111'],
    ['a stroked capital D', '\u0110', 'D'],
  ])('%s', (_, was, is) => {
    expect(replaced(was, is).runs).toEqual([run(2, 2 + is.length, italic)]);
  });

  it.each([
    ['another letter', 'a', 'b'],
    ['another case', 'a', 'A'],
    ['flags that start alike', '\u{1F1FB}\u{1F1F3}', '\u{1F1FB}\u{1F1EA}'],
    ['joined emoji', '\u{1F469}\u200D\u{1F4BB}', '\u{1F469}\u200D\u{1F52C}'],
    ['a keycap', '1', '1\uFE0F\u20E3'],
    ['a skin tone', '\u{1F44D}', '\u{1F44D}\u{1F3FF}'],
    ['a Devanagari vowel', '\u0915\u093F', '\u0915\u093E'],
    ['a Greek accent', '\u03B1', '\u03AC'],
  ])('not for %s', (_, was, is) => {
    expect(replaced(was, is).runs).toEqual([]);
  });
});
