import { describe, expect, it } from 'vitest';
import { BUNDLED_FACES, createFontRegistry, layoutText } from '../../src/canvas/text/index.js';

const fonts = createFontRegistry();
const set = (text: string, fontFamily = 'AK Geist', width?: number, fontSize = 20) =>
  layoutText({ text, textStyle: { fontFamily, fontSize } }, { width }, fonts);

describe('special spaces', () => {
  it.each(BUNDLED_FACES.map((face) => face.family))(
    'have the widths a browser gives, %s',
    (family) => {
      const face = BUNDLED_FACES.find((f) => f.family === family);
      const unit = (c: string) =>
        (face?.advance(c.codePointAt(0) as number, 400) as number) / (face?.unitsPerEm as number);
      const em: Array<[string, number]> = [
        ['\u2000', 1 / 2],
        ['\u2001', 1],
        ['\u2002', 1 / 2],
        ['\u2003', 1],
        ['\u2004', 1 / 3],
        ['\u2005', 1 / 4],
        ['\u2006', 1 / 6],
        ['\u2007', unit('0')],
        ['\u2008', unit('.')],
        ['\u2009', 1 / 5],
        ['\u200a', 1 / 16],
        ['\u202f', unit(' ') / 2],
      ];
      for (const [space, ems] of em) {
        const layout = set(`1${space}0`, family);
        expect(layout.missing).toEqual([]);
        const gap = layout.lines[0]?.fragments.find((f) => f.gap);
        expect(gap?.shaped).toBe('');
        expect(gap?.width).toBeCloseTo(ems * 20, 1);
      }
    },
  );

  it('keeps a no-break one between its neighbours', () => {
    const layout = set('aaaa 1\u202f000', 'AK Geist', 60);
    expect(layout.lines.map((l) => l.start)).toEqual([0, 5]);
  });

  it('draws a non-breaking hyphen with the hyphen the face has', () => {
    const layout = set('e\u2011mail');
    expect(layout.missing).toEqual([]);
    expect(layout.lines[0]?.fragments.map((f) => f.shaped).join('')).toBe('e-mail');
    expect(layout.width).toBe(set('e-mail').width);
  });
});

describe('a line that ends at a soft hyphen', () => {
  it('breaks earlier when the hyphen has no room', () => {
    const layout = set('nghi\u00eangijklmnop\u00ad\u00a0x', 'AK Geist', 125, 16);
    for (const line of layout.lines) expect(line.width).toBeLessThanOrEqual(125.001);
    expect(layout.lines.map((l) => l.start)[0]).toBe(0);
  });

  it('never leaves the box in any arrangement', () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const pieces = ['a', 'm', 'W', 'i', ' ', '-', '\u00ad', '\u00ad', '\u00a0', '\u2060', '\u2011'];
    for (let round = 0; round < 4000; round += 1) {
      let text = '';
      for (let n = 2 + random(20); n > 0; n -= 1) text += pieces[random(pieces.length)];
      const width = 20 + random(100);
      for (const line of set(text, 'AK Geist', width, 16).lines) {
        const hyphenated = text[line.end - 1] === '\u00ad' && line.breakKind === 'wrap';
        if (hyphenated && line.end - line.start > 1 && line.width > 0)
          expect([text, width, line.width <= width + 0.001]).toEqual([text, width, true]);
      }
    }
  });
});
