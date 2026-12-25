import type { DeckDocument } from '../../src/deck/types.js';

/** Text that must never reach a published deck or the audience window. */
export const PRIVATE_SENTINELS = [
  'SENTINEL-NOTES-ONE',
  'SENTINEL-NOTES-TWO',
  'SENTINEL-HIDDEN-OBJECT',
  'SENTINEL-HIDDEN-SLIDE',
  'SENTINEL-HIDDEN-NOTES',
  'SENTINEL-SOURCE',
];

/** Three visible slides with notes, timing and a reveal, and one hidden. */
export function rehearsalDeck(): DeckDocument {
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Rehearsal', lang: 'en' },
    slides: [
      {
        id: 'intro',
        layout: 'title-content',
        section: 'Opening',
        duration: 60,
        notes: 'SENTINEL-NOTES-ONE\nBreathe, then start.',
        sources: [{ ref: 'SENTINEL-SOURCE' }],
        objects: [
          { id: 'title', type: 'text', slot: 'title', text: 'Where we are' },
          {
            id: 'ghost',
            type: 'text',
            text: 'SENTINEL-HIDDEN-OBJECT',
            hidden: true,
            frame: { x: 640, y: 560, w: 560, h: 80 },
          },
        ],
      },
      {
        id: 'secret',
        layout: 'title-content',
        hidden: true,
        duration: 500,
        notes: 'SENTINEL-HIDDEN-NOTES',
        objects: [{ id: 's-title', type: 'text', slot: 'title', text: 'SENTINEL-HIDDEN-SLIDE' }],
      },
      {
        id: 'steps',
        layout: 'title-content',
        section: 'Plan',
        duration: 90,
        notes: 'SENTINEL-NOTES-TWO </script><img src=x onerror=alert(1)>',
        objects: [
          { id: 'steps-title', type: 'text', slot: 'title', text: 'Three things' },
          {
            id: 'first',
            type: 'text',
            text: 'Ship',
            step: 1,
            frame: { x: 80, y: 240, w: 500, h: 80 },
          },
          {
            id: 'second',
            type: 'text',
            text: 'Listen',
            step: 2,
            frame: { x: 80, y: 360, w: 500, h: 80 },
          },
        ],
      },
      {
        id: 'close',
        layout: 'title-content',
        duration: 30,
        objects: [{ id: 'close-title', type: 'text', slot: 'title', text: 'Thank you' }],
      },
    ],
  };
}
