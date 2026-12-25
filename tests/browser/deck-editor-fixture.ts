import type { DeckDocument } from '../../src/deck/types.js';

const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+P+/HgAFhAJ/wlseKgAAAABJRU5ErkJggg==';

/** Text that must never reach a published deck or the reading view. */
export const PRIVATE = {
  notes: 'SENTINEL-NOTES',
  object: 'SENTINEL-HIDDEN-OBJECT',
  slide: 'SENTINEL-HIDDEN-SLIDE',
};

export function editorDeck(): DeckDocument {
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Quarterly review', lang: 'en' },
    assets: { dot: { type: 'image/png', data: PIXEL } },
    slides: [
      {
        id: 'intro',
        layout: 'title-content',
        notes: PRIVATE.notes,
        objects: [
          { id: 'title', type: 'text', slot: 'title', text: 'Where we are', locks: ['content'] },
          {
            id: 'body',
            type: 'text',
            slot: 'body',
            items: ['Imports are up', 'Support load is down', 'Two launches ahead'],
          },
          {
            id: 'ghost',
            type: 'text',
            text: PRIVATE.object,
            hidden: true,
            frame: { x: 640, y: 560, w: 560, h: 80 },
          },
        ],
      },
      {
        id: 'numbers',
        layout: 'title-content',
        objects: [
          { id: 'numbers-title', type: 'text', slot: 'title', text: 'Imports by month' },
          {
            id: 'chart',
            type: 'chart',
            slot: 'body',
            chart: 'column',
            categories: ['Jan', 'Feb', 'Mar'],
            series: [{ name: 'Imports', values: [120, 180, 260] }],
          },
        ],
      },
      {
        id: 'secret',
        layout: 'title-content',
        hidden: true,
        objects: [{ id: 'secret-title', type: 'text', slot: 'title', text: PRIVATE.slide }],
      },
      {
        id: 'close',
        layout: 'title-content',
        objects: [
          { id: 'close-title', type: 'text', slot: 'title', text: 'Next steps' },
          {
            id: 'mark',
            type: 'image',
            src: 'asset:dot',
            alt: 'Team mark',
            frame: { x: 520, y: 260, w: 240, h: 200 },
          },
          {
            id: 'aside',
            type: 'block',
            block: { type: 'callout', title: 'Next', text: 'Ship the importer first' },
            frame: { x: 80, y: 520, w: 640, h: 140 },
          },
        ],
      },
    ],
  };
}
