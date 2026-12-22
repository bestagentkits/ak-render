import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';
import { compile } from '../../src/render/render.js';

const code = {
  type: 'code',
  language: 'go',
  text: Array.from({ length: 9 }, (_, i) => `v${i} := queue.Next(ctx)`).join('\n'),
};
const terminal = { type: 'terminal', title: 'Build', lines: [{ kind: 'command', text: 'make' }] };

const deck = (block: object) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Code' },
  slides: [
    {
      id: 'a',
      layout: 'title-content',
      objects: [
        { type: 'text', slot: 'title', text: 'The worker' },
        { type: 'block', slot: 'body', block },
      ],
    },
  ],
});

describe('code on a slide', () => {
  it.each([
    ['code', code],
    ['terminal', terminal],
  ])('%s has no copy button, which a deck cannot serve', (_, block) => {
    expect(compileDeck(deck(block)).html).not.toMatch(/<button[^>]*ak-code-copy/u);
  });

  it('keeps the copy button on an ordinary page', () => {
    const page = { version: 1, meta: { title: 'Code' }, blocks: [code] };
    expect(compile(page).html).toMatch(/<button[^>]*ak-code-copy/u);
  });

  it('is set larger when the frame has room', () => {
    expect(compileDeck(deck(code)).html).toMatch(/\.ak-widget\{zoom:1\.[1-5]\}/u);
  });
});
