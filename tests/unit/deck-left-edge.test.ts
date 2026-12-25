import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';

const deck = (layout: string, title: string) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides: [{ id: 's', layout, objects: [{ type: 'text', slot: 'title', text: title }] }],
});

/** The insets of the one title, in the PowerPoint file and in the page's markup. */
const insets = (layout: string, title: string) => ({
  file: /lIns="(\d+)" tIns="\d+" rIns="(\d+)" bIns="\d+" anchor="\w+" rtlCol/u
    .exec(new TextDecoder().decode(exportDeckPptx(deck(layout, title)).bytes))
    ?.slice(1),
  web: /class="ak-obj [^"]*ak-at-edge/u.test(compileDeck(deck(layout, title)).html),
});

describe("a slide's left column", () => {
  it('starts at the edge of its frame, with the same room for a line', () => {
    expect(insets('title-content', 'Plan')).toEqual({ file: ['0', `${16 * 9525}`], web: true });
  });

  it.each([
    ['closing', 'Thank you'],
    ['title-content', 'תוכנית'],
  ])('keeps both insets for %s: %s', (layout, title) => {
    expect(insets(layout, title)).toEqual({ file: [`${8 * 9525}`, `${8 * 9525}`], web: false });
  });
});

const xml = (value: unknown) => new TextDecoder().decode(exportDeckPptx(value).bytes);

describe('the rest of the left column', () => {
  it('starts a chart caption at the edge', () => {
    const made = compileDeck({
      ...deck('chart', 'Plan'),
      slides: [
        {
          id: 's',
          layout: 'chart',
          objects: [{ type: 'text', slot: 'caption', text: 'Source: ledger' }],
        },
      ],
    });
    expect(made.html).toMatch(/class="ak-obj [^"]*ak-slot-caption ak-at-edge/u);
  });

  it('draws comparison cards between the edges of the title', () => {
    const file = xml({
      ...deck('comparison', 'Plan'),
      slides: [
        {
          id: 's',
          layout: 'comparison',
          objects: [
            { type: 'text', slot: 'left', text: 'Before' },
            { type: 'text', slot: 'right', text: 'After' },
          ],
        },
      ],
    });
    const cards = [
      ...file.matchAll(/name="Decoration \d+ card".*?<a:off x="(\d+)"[^>]*\/><a:ext cx="(\d+)"/gu),
    ].map(([, x, w]) => [Number(x) / 9525, (Number(x) + Number(w)) / 9525]);
    expect(cards[0]?.[0]).toBe(80);
    expect(cards.at(-1)?.[1]).toBe(1200);
  });
});
