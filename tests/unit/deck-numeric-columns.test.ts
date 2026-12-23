import { describe, expect, it } from 'vitest';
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
  const web = [...(page.html ?? '').matchAll(/<td( class="ak-num")?>/gu)].map(
    (m) => m[1] !== undefined,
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
