/** One component with its own font and picture, drawn locally and drawn from a library. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument } from '../../src/design/index.js';
import { box, design, instance, library, run, taken } from './canvas-library-fixture.js';

const asset = (bytes: Buffer, more: object) => ({
  ...more,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  size: bytes.length,
  data: bytes.toString('base64'),
});

// A 4 by 4 red square.
const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGO4o6YGRwzEcQDsoxKBT+rXhgAAAABJRU5ErkJggg==',
  'base64',
);
const FONT = readFileSync(new URL('../../assets/fonts/fraunces/latin.woff2', import.meta.url));

const BOARD = { id: 'board', type: 'artboard', ...box(0, 0, 320, 200), children: [] } as const;
const placed = (component: string): Command => ({
  type: 'insert',
  parent: 'board',
  nodes: [instance('hero', component, { x: 20, y: 20, width: 280, height: 160 })],
});

/** The component authored in the design that shows it. */
export function local(): DesignDocument {
  return run(
    design(
      [
        { ...BOARD, children: [] },
        {
          id: 'promo',
          type: 'component',
          ...box(400, 0, 280, 160),
          children: ['words', 'picture'],
        },
        {
          id: 'words',
          type: 'text',
          ...box(0, 0, 280, 40),
          text: 'Summer offer',
          textStyle: { fontFamily: 'Library Serif', fontSize: 28 },
        },
        { id: 'picture', type: 'image', ...box(0, 60, 100, 100), asset: 'photo' },
      ],
      ['board', 'promo'],
      {
        assets: {
          face: asset(FONT, {
            mime: 'font/woff2',
            family: 'Library Serif',
            weight: 400,
            fontStyle: 'normal',
          }),
          photo: asset(PICTURE, { mime: 'image/png' }),
        },
      },
    ),
    [{ type: 'set', id: 'promo', props: { hidden: true } }, placed('promo')],
  );
}

/** The same component taken from a library, which is then gone. */
export function fromLibrary(): DesignDocument {
  const empty = design([{ ...BOARD, children: [] }], ['board']);
  return run(taken(empty, library(local(), { components: ['promo'] })), [placed('ui:promo')]);
}
