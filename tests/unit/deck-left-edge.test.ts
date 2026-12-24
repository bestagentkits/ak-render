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
