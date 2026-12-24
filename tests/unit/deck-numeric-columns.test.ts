import { describe, expect, it } from 'vitest';
import { resolveDeck } from '../../src/deck/geometry.js';
import { compileDeck } from '../../src/deck/html/index.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';

const MISSING = ['n/a', 'N/A', 'na', '–', '—', '-', '−', ''];

const table = {
  type: 'table',
  frame: { x: 80, y: 80, w: 1100, h: 560 },
  columns: ['Name', 'Figures', 'Nothing'],
  rows: MISSING.map((missing, i) => [`Row ${i}`, i === 0 ? '12%' : missing, missing]),
};
const deck = (rows: string[][]) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides: [{ layout: 'blank', objects: [{ ...table, rows }] }],
});

/** Whether each body cell is right aligned, row by row. */
function aligned(rows: string[][]) {
  const page = compileDeck(deck(rows));
  const web = [...(page.html ?? '').matchAll(/<td(?: class="(ak-num|ak-after-num)")?>/gu)].map(
    (m) => m[1] === 'ak-num',
  );
  const file = new TextDecoder().decode(exportDeckPptx(deck(rows)).bytes);
  const cells = [...file.matchAll(/<a:tc>[\s\S]*?<a:pPr algn="([lr])"/gu)].map((m) => m[1] === 'r');
  return { web, file: cells.slice(table.columns.length) };
}

describe('the alignment of table columns', () => {
  it('reads cells with no figure the same in both outputs', () => {
    const { web, file } = aligned(table.rows);
    expect(web).toEqual(table.rows.flatMap(() => [false, true, false]));
    expect(file).toEqual(web);
  });
});

describe('a column that starts after a column of figures', () => {
  const resolve = (first: string, words: string) =>
    resolveDeck({
      kind: 'deck',
      version: 1,
      meta: { title: 'T' },
      slides: [
        {
          id: 's',
          layout: 'blank',
          objects: [
            {
              type: 'table',
              frame: { x: 80, y: 100, w: 400, h: 560 },
              columns: ['A', 'B'],
              rows: [[first, words]],
            },
          ],
        },
      ],
    } as never).slides[0]?.objects[0]?.table?.rowHeights[1] as number;

  it('is measured with the room it gives up', () => {
    const words = Array.from({ length: 90 }, (_, i) => 'i '.repeat(45).slice(0, i + 1));
    const after = words.map((w) => resolve('18%', w) - resolve('Now', w));
    expect(Math.min(...after)).toBe(0);
    expect(Math.max(...after)).toBeGreaterThan(0);
  });
});
