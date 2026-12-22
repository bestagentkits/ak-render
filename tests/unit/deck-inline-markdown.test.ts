import { describe, expect, it } from 'vitest';
import { visibleText as inlineText } from '../../src/deck/agent/report-tree.js';

describe('inline Markdown to text', () => {
  it.each([
    'a < b and c > d',
    'snake_case_name and __init__',
    'Use Map<string> and List<b> here',
    '~5 USD, 3 * 4 = 12 and <5% or >10%',
    'if x<y then z>0',
    '2*3*4 = 24',
    'match *.ts and *.js under src/**/* and lib/**/*',
    'footnote a* and b*',
    'an unclosed `tick and **pair',
    'a [bracket] and (paren) [not](a link',
    '&unknown; stays',
  ])('keeps %j as it is', (source) => {
    expect(inlineText(source)).toBe(source);
  });

  it.each([
    ['**bold** and *em* and _em_', 'bold and em and em'],
    ['(**strong**), ***both***.', '(strong), both.'],
    ['~~gone~~ stays', 'gone stays'],
    ['`a_b * <c>` code', 'a_b * <c> code'],
    ['[the guide](https://example.com/a_(b) "T") now', 'the guide now'],
    ['see ![a chart](c.png) here', 'see here'],
    ['<em>one</em><br/><a href="x">two</a>', 'one two'],
    ['<https://example.com/x>', 'https://example.com/x'],
    ['\\*not em\\* and &lt;tag&gt; &amp;', '*not em* and <tag> &'],
    ['**a *b* c**', 'a b c'],
  ])('reads %j', (source, text) => {
    expect(inlineText(source)).toBe(text);
  });

  /** A small seeded generator, so a failure repeats. */
  const random = (seed: number) => () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const WORDS = ['growth', 'đơn', 'hàng', '42', '3.5', 'a', 'b', 'i', 'x_y', 'Map', 'string'];
  const WRAPS = [
    (w: string) => w,
    (w: string) => `**${w}**`,
    (w: string) => `*${w}*`,
    (w: string) => `\`${w}\``,
    (w: string) => `[${w}](u/p)`,
    (w: string) => `<b>${w}</b>`,
    (w: string) => `Map<${w}>`,
    (w: string) => `~${w}`,
  ];
  const NOISE = [
    '<',
    '>',
    '*',
    '**',
    '_',
    '~',
    '`',
    '|',
    '(',
    ')',
    '=',
    '\\',
    '.',
    '/',
    '<=',
    '->',
  ];
  const words = (text: string) => text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const inOrder = (needles: string[], text: string) => {
    let at = 0;
    for (const needle of needles) {
      const found = text.indexOf(needle, at);
      if (found < 0) return needle;
      at = found + needle.length;
    }
    return undefined;
  };

  it('keeps every word and number of generated paragraphs', () => {
    const next = random(7);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T;
    for (let run = 0; run < 3000; run += 1) {
      const used: string[] = [];
      const parts = Array.from({ length: 1 + Math.floor(next() * 12) }, () => {
        if (next() < 0.35) return pick(NOISE);
        const word = pick(WORDS);
        used.push(word);
        return pick(WRAPS)(word);
      });
      const source = parts.join(next() < 0.8 ? ' ' : '');
      // Words written as such, markup characters and link targets left out.
      const expected = used.flatMap(words);
      expect({ source, lost: inOrder(expected, inlineText(source)) }).toEqual({
        source,
        lost: undefined,
      });
    }
  });
});
