/** Right-to-left and mixed lines: the order letters are set in. */

import { describe, expect, it } from 'vitest';
import {
  createFontRegistry,
  layoutText,
  selectionRects,
  type TextBlock,
  type TextBox,
  type TextLine,
} from '../../src/canvas/text/index.js';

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
