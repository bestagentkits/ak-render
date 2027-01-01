import { describe, expect, it } from 'vitest';
import { pageIndex } from '../../src/render/page-index.js';
import { normalize } from '../../src/spec/normalize.js';
import { validate } from '../../src/spec/validate.js';

const SPEC = `version: 1
meta:
  title: Index
policy:
  network: deny
blocks:
  - type: story
    id: opener
    title: Before any section
    summary: Two words
  - type: section
    id: models
    title: Models
    blocks:
      - type: editorial-layout
        lead:
          - type: story
            id: gemma
            title: Gemma ships
            summary: A smaller model.
            body: It runs on one laptop.
        aside:
          - type: card
            id: aside-card
            title: Numbers
            text: [{ text: 'Four ' }, { text: 'sizes', marks: ['strong'] }]
      - type: card
        text: A card with no title is not an entry.
  - type: section
    blocks:
      - type: card
        id: untitled-section-card
        title: In a section with no title
  - type: section
    id: tools
    title: Tools
    blocks:
      - type: card
        id: cli
        title: Command line
`;

describe('page index', () => {
  const index = pageIndex(normalize(SPEC));

  it('lists the titled top-level sections in document order with their entry counts', () => {
    expect(index.sections).toEqual([
      { id: 'models', ordinal: 1, title: 'Models', anchor: 'ak-sec-models', entryCount: 2 },
      { id: 'tools', ordinal: 2, title: 'Tools', anchor: 'ak-sec-tools', entryCount: 1 },
    ]);
  });

  it('lists every story and titled card, inside slots too, in document order', () => {
    expect(index.entries.map((entry) => [entry.id, entry.anchor, entry.sectionOrdinal])).toEqual([
      ['opener', 'opener-title', undefined],
      ['gemma', 'gemma-title', 1],
      ['aside-card', 'aside-card-title', 1],
      ['untitled-section-card', 'untitled-section-card-title', undefined],
      ['cli', 'cli-title', 2],
    ]);
  });

  it('names each entry by its headline and counts the words of its own text', () => {
    const byId = new Map(index.entries.map((entry) => [entry.id, entry]));
    expect(byId.get('gemma')).toMatchObject({
      type: 'story',
      headline: 'Gemma ships',
      wordCount: 10,
    });
    expect(byId.get('aside-card')).toMatchObject({
      type: 'card',
      headline: 'Numbers',
      wordCount: 3,
    });
  });
});

describe('an id that an entry headline already takes', () => {
  const page = (blocks: unknown[]) =>
    validate({ version: 1, meta: { title: 'Index' }, blocks }).diagnostics;
  const story = (id: string) => ({ type: 'story', id, title: `Story ${id}`, summary: 'One.' });
  const digest = {
    type: 'digest-list',
    id: 'list',
    title: 'Briefs',
    items: [{ title: 'A brief' }],
  };

  it.each([
    ['a story', story('a-title')],
    ['a card', { type: 'card', id: 'a-title', title: 'Card' }],
    ['a section', { type: 'section', id: 'a-title', title: 'Section' }],
  ])('warns when %s has it', (_kind, block) => {
    expect(page([story('a'), block])).toEqual([
      expect.objectContaining({
        severity: 'warning',
        path: '$.blocks[1].id',
        message: expect.stringContaining('#a-title lands on the headline of "a"'),
      }),
    ]);
  });

  it('warns when the headline is the title of a digest list', () => {
    expect(page([digest, story('list-title')]).map((found) => found.path)).toEqual([
      '$.blocks[1].id',
    ]);
  });

  it('says nothing about ids no headline takes', () => {
    // No title, so the digest list takes no id; nothing else is named `x`.
    const untitled = { ...digest, title: undefined };
    expect(page([untitled, story('list-title'), story('x-title'), story('a')])).toEqual([]);
    // A block that no link can be aimed at does not miss one.
    expect(page([story('a'), { type: 'text', id: 'a-title', text: 'Words' }])).toEqual([]);
  });
});
