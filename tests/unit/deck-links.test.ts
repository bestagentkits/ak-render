import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';

const slide = (id: string, href: string, extra: Record<string, unknown> = {}) => ({
  id,
  layout: 'title-content',
  ...extra,
  objects: [
    { type: 'text', slot: 'title', text: 'Title' },
    { type: 'text', slot: 'body', text: [{ text: 'follow', href }] },
  ],
});

const deck = (...slides: object[]) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Links' },
  slides,
});

describe('links between slides', () => {
  it('points an id at its slide', () => {
    const result = compileDeck(deck(slide('a', '#b'), slide('b', '#a')));
    expect(result.html).toContain('href="#s-b"');
    expect(result.html).toContain('href="#s-a"');
    expect(result.diagnostics).toEqual([]);
  });

  it.each(['#sekret-merger', '#s-sekret-merger', '#nowhere', '#'])(
    'keeps the words and drops %s, which leads to no slide in the file',
    (href) => {
      const result = compileDeck(
        deck(slide('a', href), slide('sekret-merger', '#a', { hidden: true })),
      );
      expect(result.html).toContain('follow');
      expect(result.html).not.toMatch(/<a\b[^>]*href="#/u);
      expect(result.html).not.toContain('sekret-merger');
      expect(result.diagnostics.map((d) => d.details?.rule)).toEqual(['deck/dead-link']);
    },
  );
});
