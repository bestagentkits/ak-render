import { describe, expect, it } from 'vitest';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';

const text = (value: string) => ({
  layout: 'title-content',
  objects: [{ type: 'text', slot: 'body', text: value }],
});

describe('deck-wide notes', () => {
  it('names the authored slide when an earlier hidden one is left out', () => {
    const result = exportDeckPptx({
      version: 1,
      kind: 'deck',
      meta: { title: 'T' },
      slides: [text('One'), { ...text('Two'), hidden: true }, text('Three \u{1F680}')],
    });
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const found = result.report?.deck.filter((note) => note.code === 'missing-glyph');
    expect(found?.map((note) => note.message.split(':')[0])).toEqual(['slides[2]']);
  });
});

describe('shares of very large values', () => {
  it.each(['pie', 'doughnut'])('splits a %s of two equal huge values in half', (chart) => {
    const result = exportDeckPptx({
      version: 1,
      kind: 'deck',
      meta: { title: 'T' },
      slides: [
        {
          layout: 'chart',
          objects: [
            {
              type: 'chart',
              slot: 'chart',
              chart,
              categories: ['a', 'b'],
              series: [{ name: 's', values: [1e308, 1e308] }],
            },
          ],
        },
      ],
    });
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(result.ok).toBe(true);
    const xml = new TextDecoder().decode(result.bytes);
    expect(xml).not.toContain('(0%)');
    expect(xml).toContain('formatCode="0%"');
    expect(xml).not.toContain('Infinity');
  });
});
