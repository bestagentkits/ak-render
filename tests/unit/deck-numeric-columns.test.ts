import { describe, expect, it } from 'vitest';
import { type ResolvedObject, resolveDeck } from '../../src/deck/geometry.js';
import { compileDeck } from '../../src/deck/html/index.js';
import { fitRows } from '../../src/deck/html/rows.js';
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
  const resolved = (first: string, words: string) =>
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
    } as never).slides[0]?.objects[0] as ResolvedObject;

  /** The row height the shared geometry gives. */
  const geometry = (first: string, words: string) =>
    resolved(first, words).table?.rowHeights[1] as number;

  /**
   * The row height the web deck measures. A header row said to be as tall as the
   * frame makes it write its own rows.
   */
  const web = (first: string, words: string) => {
    const object = resolved(first, words);
    const table = object.table as NonNullable<ResolvedObject['table']>;
    const full = { ...object, table: { ...table, rowHeights: [object.frame.h, 0] } };
    return fitRows('blank', full, table.font).object.table?.rowHeights[1] as number;
  };

  it.each([
    ['the shared geometry', geometry],
    ['the web deck', web],
  ])('is measured with the room it gives up in %s', (_, height) => {
    const words = Array.from({ length: 90 }, (_, i) => 'i '.repeat(45).slice(0, i + 1));
    const after = words.map((w) => height('18%', w) - height('Now', w));
    expect(Math.min(...after)).toBe(0);
    expect(Math.max(...after)).toBeGreaterThan(0);
  });
});
