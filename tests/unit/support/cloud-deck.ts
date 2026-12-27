/** One picture for the audience and another for the author. No external files. */
export const PUBLIC_DOT =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+P+/HgAFhAJ/wlseKgAAAABJRU5ErkJggg==';
export const PRIVATE_DOT =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

export const cloudDeck = (notes = 'PRIVATE-SPEAKER-NOTES') => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Shared deck', lang: 'en' },
  assets: {
    dot: { type: 'image/png', data: PUBLIC_DOT },
    hidden: { type: 'image/png', data: PRIVATE_DOT },
  },
  slides: [
    {
      id: 'start',
      layout: 'title-content',
      notes,
      objects: [
        { id: 'heading', type: 'text', slot: 'title', text: 'Hello harbor', locks: ['content'] },
        { id: 'picture', type: 'image', slot: 'body', src: 'asset:dot', alt: 'Public dot' },
      ],
    },
    {
      id: 'end',
      layout: 'title-content',
      objects: [
        { id: 'close', type: 'text', slot: 'title', text: 'Thank you' },
        { id: 'summary', type: 'text', slot: 'body', text: 'Any questions?' },
      ],
    },
    {
      id: 'hidden',
      layout: 'title-content',
      hidden: true,
      objects: [
        { id: 'secret', type: 'text', slot: 'title', text: 'PRIVATE-SLIDE' },
        {
          id: 'private-picture',
          type: 'image',
          slot: 'body',
          src: 'asset:hidden',
          alt: 'Private dot',
        },
      ],
    },
  ],
});
