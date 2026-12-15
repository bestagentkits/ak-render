import { describe, expect, it } from 'vitest';
import {
  foldDisclosure,
  foldRows,
  TABLE_VISIBLE_ROWS,
} from '../../src/blocks/three/table-disclosure.js';

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => `<tr data-id="r${i}"><td>${i}</td></tr>`);

describe('3d table disclosure', () => {
  it('leaves a short table alone', () => {
    expect(foldRows(rows(25))).not.toContain('data-ak-3d-more');
    expect(foldDisclosure(25)).toBe('');
  });

  it('marks every row past the visible ones and keeps their own attributes first', () => {
    const html = foldRows(rows(1000));
    expect(html.match(/data-ak-3d-more/gu)?.length).toBe(1000 - TABLE_VISIBLE_ROWS);
    expect(html).toContain('<tr data-id="r19"><td>');
    expect(html).toContain('<tr data-id="r20" data-ak-3d-more><td>');
  });

  it('says how many rows the closed disclosure hides', () => {
    const html = foldDisclosure(1000);
    expect(html).toMatch(/^<details class="ak-3d-more"><summary>/u);
    expect(html).toContain('Show 980 more rows');
    expect(html).toContain('Show the first 20 rows only');
    expect(foldDisclosure(26)).toContain('Show 6 more rows');
  });
});
