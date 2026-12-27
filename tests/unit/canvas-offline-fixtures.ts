import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { board } from './canvas-export-fixtures.js';

/** A private design with an independent embedded font and a hidden print note. */
export function postcard() {
  const bytes = readFileSync(new URL('../../assets/fonts/geist/latin.woff2', import.meta.url));
  const fill = (color: string) => [{ kind: 'solid', color }];
  return board(
    [
      {
        id: 'paper',
        type: 'shape',
        shape: 'rectangle',
        x: 0,
        y: 0,
        width: 700,
        height: 390,
        fills: fill('#F9F0D9'),
        locks: { geometry: true },
      },
      {
        id: 'leaf',
        type: 'shape',
        shape: 'ellipse',
        x: 415,
        y: 54,
        width: 230,
        height: 230,
        fills: fill('#196356'),
      },
      {
        id: 'circle',
        type: 'shape',
        shape: 'ellipse',
        x: 460,
        y: 142,
        width: 176,
        height: 176,
        fills: fill('#EE8A56'),
      },
      {
        id: 'edition',
        type: 'text',
        text: 'PRINT   /   06',
        x: 48,
        y: 80,
        width: 295,
        height: 55,
        textStyle: { fontFamily: 'Press Sans', fontSize: 20, fontWeight: 600, color: '#936426' },
      },
      {
        id: 'title',
        type: 'text',
        name: 'Title',
        text: 'Mùa vàng',
        x: 45,
        y: 151,
        width: 340,
        height: 142,
        textStyle: { fontSize: 54, fontWeight: 700, color: '#163C36' },
      },
      {
        id: 'hidden-note',
        type: 'text',
        hidden: true,
        x: 20,
        y: 120,
        width: 150,
        height: 45,
        text: 'PRIVATE PRESS NOTE',
      },
    ],
    {
      id: 'press-private',
      name: 'Autumn print',
      assets: {
        brand: {
          mime: 'font/woff2',
          family: 'Press Sans',
          weight: [100, 900],
          fontStyle: 'normal',
          data: bytes.toString('base64'),
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        },
      },
    },
    { width: 700, height: 390 },
  );
}
