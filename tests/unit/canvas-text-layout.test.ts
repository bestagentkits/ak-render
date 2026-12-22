import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createFontRegistry,
  graphemeBoundaries,
  layoutText,
  type TextBlock,
  type TextBox,
  type TextLayout,
} from '../../src/canvas/text/index.js';

const fonts = createFontRegistry();
const dir = new URL('../../fixtures/canvas/text/', import.meta.url);
const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(name, dir), 'utf8')) as T;
const cases = read<Array<{ name: string; block: TextBlock; box: TextBox }>>('cases.json');
const set = (text: string, box: TextBox = {}, rest: Omit<TextBlock, 'text'> = {}) =>
  layoutText({ text, ...rest }, box, fonts);
const linesOf = (text: string, layout: TextLayout) =>
  layout.lines.map((l) => text.slice(l.start, l.end));

/** What a change in breaking, placement or reporting would move. */
const summary = (text: string, layout: TextLayout) => ({
  lines: layout.lines.map((l) => [text.slice(l.start, l.end), l.x, l.baseline, l.width]),
  size: [layout.width, layout.height],
  ink: [layout.ink.top, layout.ink.bottom],
  overflow: layout.overflow,
  diagnostics: layout.diagnostics.map((d) => `${d.code} ${d.start}-${d.end}`),
});

describe('canvas text layout', () => {
  it('matches the recorded layouts', () => {
    const got = Object.fromEntries(
      cases.map((c) => [c.name, summary(c.block.text, layoutText(c.block, c.box, fonts))]),
    );
    if (process.env.UPDATE_CANVAS_TEXT)
      writeFileSync(new URL('layout.golden.json', dir), `${JSON.stringify(got, null, 1)}\n`);
    expect(got).toEqual(read('layout.golden.json'));
  });

  it('gives every case contiguous lines and caret stops on grapheme boundaries', () => {
    for (const { name, block, box } of cases) {
      const layout = layoutText(block, box, fonts);
      const bounds = new Set(graphemeBoundaries(block.text));
      expect(linesOf(block.text, layout).join(''), name).toBe(block.text);
      for (const line of layout.lines)
        for (const stop of line.stops) expect(bounds.has(stop.offset), name).toBe(true);
    }
  });

  it('sets decomposed text exactly like composed text, keeping its offsets', () => {
    const [composed, decomposed] = cases.map((c) => layoutText(c.block, c.box, fonts));
    const shaped = (l: TextLayout) => l.lines.map((x) => x.fragments.map((f) => f.shaped));
    expect(shaped(decomposed as TextLayout)).toEqual(shaped(composed as TextLayout));
    expect(decomposed?.lines.map((l) => l.width)).toEqual(composed?.lines.map((l) => l.width));
    expect(decomposed?.missing).toEqual([]);
    expect(decomposed?.lines.at(-1)?.end).toBe(cases[1]?.block.text.length);
  });

  it('keeps stacked capitals inside the reported ink at a line height of 1', () => {
    const layout = set('ẪỆ', {}, { textStyle: { fontSize: 100, lineHeight: 1 } });
    // The circumflex with tilde of Geist reaches above the line box.
    expect(layout.ink.top).toBeLessThan(0);
    expect(layout.height).toBe(100);
  });

  it('centres the glyphs in the line box as CSS does', () => {
    const layout = set('a', {}, { textStyle: { fontSize: 100, lineHeight: 2 } });
    // Geist: ascender 1005, descender 295, so 35 units of leading on each side.
    expect(layout.lines[0]?.baseline).toBeCloseTo(135.5, 4);
  });

  it('does not wrap a box as wide as its own text', () => {
    const text = 'Đường thẳng tắp giữa trời xanh';
    const free = set(text);
    expect(set(text, { width: free.width }).lines).toHaveLength(1);
    expect(set(text, { width: free.width - 1 }).lines).toHaveLength(2);
  });

  it('justifies wrapped lines to the box and leaves the last one', () => {
    const c = cases.find((x) => x.name === 'justified') as (typeof cases)[number];
    const layout = layoutText(c.block, c.box, fonts);
    for (const line of layout.lines.slice(0, -1)) expect(line.width).toBeCloseTo(180, 3);
    expect(layout.lines.at(-1)?.width).toBeLessThan(180);
  });

  it('wraps mixed CJK with kinsoku and never splits an emoji sequence', () => {
    const text = '世界。世界。👨‍👩‍👧‍👦👩🏽‍💻🇻🇳🇯🇵';
    const layout = set(text, { width: 34 });
    for (const line of linesOf(text, layout)) expect(line.startsWith('。')).toBe(false);
    expect(linesOf(text, layout).join('|')).toContain('👨‍👩‍👧‍👦');
    expect(layout.missing.map((m) => m.text).join('')).toBe(text);
  });

  it('shows a hyphen only where it breaks at a soft hyphen', () => {
    const text = 'hyphen\u00adation';
    const whole = set(text, { width: 200 });
    expect(whole.lines[0]?.fragments[0]?.shaped).toBe('hyphenation');
    const broken = set(text, { width: whole.width - 10 });
    expect(broken.lines.map((l) => l.fragments[0]?.shaped)).toEqual(['hyphen-', 'ation']);
  });

  it('reports what it cannot set faithfully instead of hiding it', () => {
    const text = 'a\u202eb\u0007c\ud800d\u05d0e漢';
    const layout = set(text, {}, { textStyle: { fontFamily: 'Comic Sans', italic: true } });
    const codes = new Set(layout.diagnostics.map((d) => d.code));
    for (const code of [
      'bidi-control',
      'control-character',
      'lone-surrogate',
      'rtl-unsupported',
      'missing-glyph',
      'font-substituted',
      'no-italic-face',
    ] as const)
      expect(codes).toContain(code);
    expect(layout.substitutions).toEqual([
      { requested: 'Comic Sans', used: 'AK Geist', reason: 'missing-family' },
    ]);
    const drawn = layout.lines.flatMap((l) => l.fragments.map((f) => f.shaped)).join('');
    expect(drawn).toBe('abc\ufffdd\u05d0e漢');
  });

  it('reports an unprefixed family name as an alias, and a weight it lacks', () => {
    const layout = set('a', {}, { textStyle: { fontFamily: 'Fraunces', fontWeight: 950 } });
    expect(layout.substitutions[0]?.reason).toBe('alias');
    expect(layout.diagnostics.map((d) => d.code)).toContain('weight-unavailable');
  });

  it('reports overflow and a run that starts inside a character', () => {
    const layout = set(
      'e\u0301 rất dài',
      { width: 5, height: 10 },
      {
        runs: [{ start: 1, end: 3, textStyle: { fontWeight: 700 } }],
      },
    );
    expect(layout.overflow).toEqual({ x: true, y: true });
    expect(layout.diagnostics.map((d) => d.code)).toContain('run-splits-grapheme');
  });

  it('interpolates advances between recorded weights', () => {
    const at = (fontWeight: number) => set('Việt Nam', {}, { textStyle: { fontWeight } }).width;
    // Each of the 8 glyphs is rounded to a whole font unit.
    expect(Math.abs(at(450) - (at(400) + at(500)) / 2)).toBeLessThan((8 * 0.5 * 16) / 1000 + 1e-9);
    expect(at(900)).toBeGreaterThan(at(100));
  });

  it('gives an empty text one line with a caret', () => {
    const layout = set('');
    expect(layout.lines).toHaveLength(1);
    expect(layout.lines[0]?.stops).toEqual([{ offset: 0, x: 0 }]);
    expect(layout.height).toBeCloseTo(22.4, 4);
  });

  it('is the same on every call', () => {
    const c = cases[0] as (typeof cases)[number];
    expect(layoutText(c.block, c.box, fonts)).toEqual(layoutText(c.block, c.box, fonts));
  });

  it('bounds huge and pathological input', { timeout: 60_000 }, () => {
    const long = set('a'.repeat(150_000), { width: 100 });
    expect(long.diagnostics.map((d) => d.code)).toContain('text-too-long');
    expect(long.lines.at(-1)?.end).toBe(100_000);
    expect(set('\n'.repeat(20_000)).lines).toHaveLength(20_001);
    expect(set('\u00a0'.repeat(20_000), { width: 1 }).lines).toHaveLength(20_000);
    expect(set(`a${'\u0301'.repeat(50_000)}`, { width: 10 }).lines).toHaveLength(1);
  });
});

describe('grapheme boundaries', () => {
  const corpus = [
    'Tiếng Việt đẵng ợ ỹ ặ'.normalize('NFC'),
    'Tiếng Việt đẵng ợ ỹ ặ'.normalize('NFD'),
    '👨‍👩‍👧‍👦 👩🏽‍💻 🇻🇳🇯🇵🇺 1️⃣ ❤️‍🔥 🏴\u{e0067}\u{e0062}\u{e007f}',
    'a\r\nb\n\rc\u200bd\u00ade\u200df\u202eg',
    '한국어 \u1100\u1161\u11a8 ก้ำ ກຳ \u0600\u0661',
    'x\u0301\u0302\u0303\u0323 \ud800 \udc00 z',
  ];

  it('agree with Intl.Segmenter on this runtime', () => {
    const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
    for (const text of corpus) {
      const expected = [...segmenter.segment(text)].map((s) => s.index);
      expect(graphemeBoundaries(text), JSON.stringify(text)).toEqual([...expected, text.length]);
    }
  });
});

describe('canvas text layout edge inputs', () => {
  it('gives marks no advance of their own', () => {
    const textStyle = { fontFamily: 'AK Fraunces', fontSize: 100 };
    const width = (text: string) => set(text, {}, { textStyle }).width;
    for (const [marked, plain] of [
      ['\u1ead\u0301', '\u1ead'],
      ['q\u0301', 'q'],
      ['x\u0303', 'x'],
      ['b\u0300', 'b'],
      ['q\u0301\u0303', 'q'],
    ] as const)
      expect(width(marked), marked).toBe(width(plain));
  });

  it('keeps every kind of diagnostic and says when a list was cut', () => {
    const layout = set(`${'a\u{1f642}'.repeat(150)} \u05e9\u05dc\u05d5\u05dd `, {
      width: 10,
      height: 10,
    });
    const codes = layout.diagnostics.map((d) => d.code);
    for (const code of ['missing-glyph', 'overflow', 'rtl-unsupported', 'diagnostics-truncated'])
      expect(codes).toContain(code);
    expect(codes.filter((c) => c === 'missing-glyph')).toHaveLength(100);
  });

  it.each([
    ['\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587)', 128],
    ['\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587,', 128],
    ['\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587?', 128],
    ['\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587\u201d', 128],
    ['\u3061\u3087\u3063\u3068\u307e\u3063\u3066\u304f\u3060\u3083', 144],
    ['\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587\u4e2d(\u6587', 128],
    ['\u4e2d\u6587\u4e2d\u6587\u4e2d\u6587\u4e2d\u201c\u6587', 128],
  ])('breaks %s by line breaking classes', (text, width) => {
    for (const line of linesOf(text, set(text, { width }))) {
      expect(line).not.toMatch(/^[),?\u201d\u3083]/);
      expect(line).not.toMatch(/[(\u201c]$/);
    }
  });

  it('counts the hyphen when it splits a soft-hyphenated word', () => {
    for (const width of [40, 20]) {
      const layout = set('abcdefgh\u00adijklmnop', { width });
      for (const line of layout.lines) expect(line.width).toBeLessThanOrEqual(width + 0.001);
      expect(layout.overflow.x).toBe(false);
    }
  });

  it('keeps geometry finite and tabs non-negative', () => {
    const tab = set('a\tb', {}, { textStyle: { letterSpacing: -20 } });
    expect(tab.lines[0]?.fragments.every((f) => f.width >= 0)).toBe(true);
    for (const height of [Infinity, Number.NaN])
      expect(set('a', { height }, { verticalAlign: 'middle' })).toEqual(
        set('a', {}, { verticalAlign: 'middle' }),
      );
  });

  it('reports ink for the weight in use and for marks stacked below', () => {
    const ink = (text: string, fontWeight: number) =>
      set(text, {}, { textStyle: { fontSize: 100, lineHeight: 1, fontWeight } }).ink;
    expect(ink('\u1eaa', 900).top).toBeLessThan(ink('\u1eaa', 400).top);
    expect(ink('o\u0323\u0323\u0323\u0323', 400).bottom).toBeGreaterThan(
      ink('o\u0323', 400).bottom + 30,
    );
  });
});
