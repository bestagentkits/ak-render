import { describe, expect, it } from 'vitest';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';

interface Slide {
  notes?: string;
}

const spoken = (blocks: unknown[], locale?: string) => {
  const result = composeDeckOutline({
    report: {
      version: 1,
      meta: { title: 'Notes', ...(locale === undefined ? {} : { locale }) },
      blocks: [{ type: 'section', title: 'Tools', blocks }],
    },
  });
  expect(result.ok).toBe(true);
  const slides = (result.spec?.slides ?? []) as unknown as Slide[];
  return slides.map((slide) => slide.notes ?? '').join('\n');
};

const NOTES = {
  status: ['unconfirmed'],
  why: 'It changes the price.',
  caveat: 'One source only.',
};

describe('deck outline from a page with entry notes', () => {
  it('says why, the caveat, the signals and keeps the status by the headline', () => {
    const notes = spoken([
      {
        type: 'story',
        title: 'A leaked price',
        summary: 'A new tier.',
        ...NOTES,
        signals: [{ source: 'Forum', value: 554, unit: 'points', basis: 'reported' }],
      },
    ]);
    expect(notes.split('\n').filter(Boolean)).toEqual([
      'A leaked price (Unconfirmed)',
      'A new tier.',
      'Why it matters: It changes the price.',
      'Caveat: One source only.',
      'Forum: 554 points (reported)',
    ]);
  });

  it('does the same for a card and for the cards of a grid, in the page language', () => {
    const notes = spoken(
      [
        { type: 'card', title: 'Thẻ', ...NOTES },
        { type: 'card-grid', items: [{ title: 'Ô', caveat: 'Một nguồn.' }] },
      ],
      'vi',
    );
    expect(notes).toContain('Thẻ (Chưa xác nhận)');
    expect(notes).toContain('Vì sao đáng chú ý: It changes the price.');
    expect(notes).toContain('Lưu ý: Một nguồn.');
  });

  it('leaves a status of another block alone', () => {
    const notes = spoken([
      { type: 'timeline', items: [{ title: 'Shipped', text: 'Done.', status: 'updated' }] },
    ]);
    expect(notes).not.toContain('(');
  });
});
