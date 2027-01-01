import { describe, expect, it } from 'vitest';
import { pageIndex } from '../../src/render/page-index.js';
import { normalize } from '../../src/spec/normalize.js';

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
