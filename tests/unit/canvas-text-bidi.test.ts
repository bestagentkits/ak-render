/** Right-to-left and mixed lines: the order letters are set in. */

import { describe, expect, it } from 'vitest';
import { resolveScene } from '../../src/canvas/render/resolved.js';
import { sceneToSvg } from '../../src/canvas/render/scene-svg.js';
import {
  type FontMetrics,
  createFontRegistry,
  layoutText,
  selectionRects,
  type TextBlock,
  type TextBox,
  type TextLine,
} from '../../src/canvas/text/index.js';
import { design } from './canvas-layout-support.js';

const fonts = createFontRegistry();
const set = (text: string, box: TextBox = {}, rest: Omit<TextBlock, 'text'> = {}) =>
  layoutText({ text, ...rest }, box, fonts);
/** The fragments that draw something, from left to right. */
const drawn = (line: TextLine | undefined) =>
  [...(line?.fragments ?? [])]
    .filter((f) => f.shaped !== '')
    .sort((a, b) => a.x - b.x)
    .map((f) => [f.shaped, f.rtl === true]);

const SHALOM = '\u05e9\u05dc\u05d5\u05dd';
const OLAM = '\u05e2\u05d5\u05dc\u05dd';
const MARHABA = '\u0645\u0631\u062d\u0628\u0627';

describe('right-to-left text', () => {
  // The bundled faces have no Hebrew or Arabic, so each letter is a missing glyph.
  it.each([SHALOM, MARHABA])('keeps %s whole, to be shaped and ordered as one', (word) => {
    const [line] = set(word).lines;
    expect(drawn(line)).toEqual([[word, true]]);
    expect(line?.fragments[0]?.width).toBeCloseTo(line?.width as number, 3);
  });

  it('orders words from the right in a right-to-left line', () => {
    expect(drawn(set(`${SHALOM} ${OLAM}!`).lines[0])).toEqual([
      ['!', true],
      [OLAM, true],
      [' ', true],
      [SHALOM, true],
    ]);
  });

  it('places a number and a Latin word within a Hebrew line', () => {
    expect(drawn(set(`${SHALOM} 2026 AK`).lines[0])).toEqual([
      ['AK', false],
      [' ', true],
      ['2026', false],
      [' ', true],
      [SHALOM, true],
    ]);
  });

  it('places a Hebrew phrase within a Latin line', () => {
    expect(drawn(set(`say ${SHALOM} ${OLAM}, ok`).lines[0])).toEqual([
      ['say ', false],
      [OLAM, true],
      [' ', true],
      [SHALOM, true],
      [', ok', false],
    ]);
  });

  it('keeps a pair of brackets around a Latin word in a Hebrew line', () => {
    expect(drawn(set(`${SHALOM} (AK) 2026`).lines[0])).toEqual([
      ['2026', false],
      [') ', true],
      ['AK', false],
      [' (', true],
      [SHALOM, true],
    ]);
  });

  it('puts the caret on the right of a right-to-left letter before it', () => {
    const layout = set(SHALOM);
    const [line] = layout.lines;
    const x = line?.stops.map((stop) => stop.x) as number[];
    expect(x[0]).toBeCloseTo(line?.width as number, 3);
    expect(x).toEqual([...x].sort((a, b) => b - a));
    expect(x.at(-1)).toBe(0);
    const [rect] = selectionRects(layout, 0, 2);
    expect(rect?.x).toBeCloseTo(x[2] as number, 3);
    expect((rect?.x ?? 0) + (rect?.width ?? 0)).toBeCloseTo(x[0] as number, 3);
  });

  it('no longer reports the letters as set left to right', () => {
    expect(set(SHALOM).diagnostics.map((d) => d.code)).toEqual(['missing-glyph']);
  });
});

describe('wrapped right-to-left lines', () => {
  it.each(['left', 'center', 'right', 'justify'] as const)(
    'share the last line\'s ink edge when %s aligned',
    (align) => {
      const text = [SHALOM, SHALOM, SHALOM].join(' ');
      const width = set(SHALOM).width * 1.5;
      const { lines } = set(text, { width }, { align });
      expect(lines.map((line) => line.breakKind)).toEqual(['wrap', 'wrap', 'end']);
      const edges = lines.map((line) => {
        const solid = line.start + text.slice(line.start, line.end).trimEnd().length;
        const xs = line.stops
          .filter((s) => s.end !== undefined && s.offset < solid)
          .flatMap((s) => [s.x, s.end as number]);
        return [Math.min(...xs), Math.max(...xs)];
      });
      for (const [left, right] of edges) {
        expect(left).toBeCloseTo(edges[2]?.[0] as number, 3);
        expect(right).toBeCloseTo(edges[2]?.[1] as number, 3);
      }
      const [left, right] = edges[2] as [number, number];
      if (align === 'right') expect(right).toBeCloseTo(width, 3);
      else if (align === 'center') expect(left + right).toBeCloseTo(width, 3);
      else expect(left).toBeCloseTo(0, 3);
    },
  );
});

describe('bracket pairing cost', () => {
  const half = 50_000;
  it.each([
    ['nested brackets', `\u05d0${'('.repeat(half)}${')'.repeat(half)}`],
    ['many pairs', `\u05d0 ${'()'.repeat(half)}`],
    ['closers that match nothing', `\u05d0${'('.repeat(half)}${']'.repeat(half)}`],
    ['one pair around another, repeatedly', `\u05d0${'(a)'.repeat(half / 1.5)}`],
  ])('stays bounded for %s', (_name, text) => {
    const started = performance.now();
    set(text.slice(0, 100_000), { width: 400 });
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

describe('joined letters measured unjoined', () => {
  // A face of the design with its own Arabic glyphs: each is measured by itself.
  const mine: FontMetrics = {
    ...(fonts.resolve('AK Geist', 400, false).face as FontMetrics),
    id: 'asset:mine',
    family: 'Mine',
    source: 'asset',
    advance: () => 600,
  };
  const own = createFontRegistry([mine]);
  const textStyle = { fontFamily: 'Mine', fontSize: 20 };

  it('fits the drawn run to the width it was set in', () => {
    const doc = design({ id: 't', type: 'text', text: MARHABA, textStyle, width: 200, height: 40 });
    const svg = sceneToSvg(resolveScene(doc, own));
    const { width } = layoutText({ text: MARHABA, textStyle }, { width: 200 }, own);
    expect(svg).toContain(`textLength="${width}" lengthAdjust="spacingAndGlyphs"`);
  });

  it('reports it', () => {
    const layout = layoutText({ text: `ab ${MARHABA}`, textStyle }, {}, own);
    expect(layout.missing).toEqual([]);
    expect(layout.diagnostics.map((d) => [d.code, d.start, d.end])).toEqual([
      ['joined-width-estimated', 3, 3 + MARHABA.length],
    ]);
  });

  it('leaves letters that do not join alone', () => {
    const layout = layoutText({ text: SHALOM, textStyle }, {}, own);
    expect(layout.diagnostics).toEqual([]);
    const doc = design({ id: 't', type: 'text', text: SHALOM, textStyle, width: 200, height: 40 });
    expect(sceneToSvg(resolveScene(doc, own))).not.toContain('textLength');
  });
});
