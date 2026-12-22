import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { validateDeck } from '../../src/deck/validate.js';

const deck = (slides: unknown[], extra: object = {}) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides,
  ...extra,
});

/** Each slide part of the stored (uncompressed) package, in file order. */
const slidesOf = (bytes: Uint8Array | undefined): string[] => {
  const file = new TextDecoder().decode(bytes);
  return [...file.matchAll(/<p:sld [\s\S]*?<\/p:sld>/gu)].map((m) => m[0]);
};

const multiline = [
  {
    layout: 'title-content',
    objects: [
      { id: 'title', type: 'text', slot: 'title', text: 'Lines' },
      {
        id: 'list',
        type: 'text',
        slot: 'body',
        items: ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'].map(
          (name) => `${name}\nfirst\nsecond\nthird`,
        ),
      },
    ],
  },
  {
    layout: 'title-content',
    objects: [
      { id: 'heading', type: 'text', slot: 'title', text: 'Cells' },
      {
        id: 'table',
        type: 'table',
        slot: 'body',
        columns: ['A', 'B'],
        rows: ['A', 'B', 'C', 'D'].map((row) => [row, 'one\ntwo\nthree\nfour\nfive']),
      },
    ],
  },
];

describe('line breaks the author wrote', () => {
  it('are counted when the text is measured, and too much is reported', () => {
    const result = validateDeck(deck(multiline));
    const rules = result.diagnostics.map((d) => [d.nodeId, d.details?.rule]);
    expect(rules).toContainEqual(['list', 'deck/text-overflow']);
    expect(rules).toContainEqual(['table', 'deck/table-overflow']);
    expect(validateDeck(deck(multiline), { strict: true }).ok).toBe(false);
    expect(exportDeckPptx(deck(multiline), { strict: true }).ok).toBe(false);
  });

  it('are kept as breaks, and the estimate covers every drawn line', () => {
    const items = ['One\ntwo', 'Three'];
    const input = deck([
      {
        layout: 'title-content',
        objects: [
          { id: 'list', type: 'text', slot: 'body', items },
          {
            id: 'table',
            type: 'table',
            columns: ['A'],
            rows: [['x\ny\nz']],
            frame: { x: 80, y: 500, w: 400, h: 200 },
          },
        ],
      },
    ]);
    const [xml = ''] = slidesOf(exportDeckPptx(input).bytes);
    expect(xml.match(/<a:br>/gu)).toHaveLength(3);
    const resolved = compileDeck(input);
    expect(resolved.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    // The row of three lines is three lines of 18 units, padding included.
    expect(Number(/<a:tr h="(\d+)"[\s\S]*<a:tr h="(\d+)"/u.exec(xml)?.[2])).toBeGreaterThanOrEqual(
      Math.floor((3 * 18 * 1.3 + 16) * 9525),
    );
  });
});

describe('numbers on slides when hidden slides travel', () => {
  const section = (title: string, hidden = false) => ({
    layout: 'section',
    ...(hidden ? { hidden } : {}),
    objects: [{ type: 'text', slot: 'title', text: title }],
  });
  const input = deck([
    section('One'),
    section('Two', true),
    section('Three'),
    { layout: 'kpi', objects: [{ type: 'text', slot: 'title', text: 'Figures' }] },
  ]);
  const big = (xml: string) => /<a:t>(0\d)<\/a:t>/u.exec(xml)?.[1];

  it('count only what the slideshow shows, as the web deck does', () => {
    const slides = slidesOf(exportDeckPptx(input, { includeHidden: true }).bytes);
    // A hidden slide shows the number the next shown slide takes.
    expect(slides.slice(0, 3).map(big)).toEqual(['01', '02', '02']);
    // PowerPoint's own field counts hidden slides, so the number is written.
    expect(slides[3]).not.toContain('type="slidenum"');
    expect(slides[3]).toMatch(/name="Decoration \d+ page number"[\s\S]*?<a:t>3<\/a:t>/u);
  });

  it('stay live fields while nothing hidden comes before', () => {
    const slides = slidesOf(exportDeckPptx(input).bytes);
    expect(slides[2]).toContain('type="slidenum"');
  });
});

describe('card layouts', () => {
  it.each([
    ['comparison', ['left', 'right']],
    ['process', ['steps', 'steps', 'steps']],
    ['roadmap', ['phases', 'phases', 'phases']],
  ])('sets %s text at the size the web deck sets', (layout, slots) => {
    const input = deck([
      {
        layout,
        objects: [
          { id: 'title', type: 'text', slot: 'title', text: 'Cards' },
          ...slots.map((slot, i) => ({
            id: `card-${i}`,
            type: 'text',
            slot,
            text: `Head ${i}\nA short line\nAnother one`,
          })),
        ],
      },
    ]);
    const [xml = ''] = slidesOf(exportDeckPptx(input).bytes);
    const web = Number(/#ak-o-card-0\{--fs:([\d.]+)px/u.exec(compileDeck(input).html)?.[1]);
    const shape = xml.split('<p:sp>').find((part) => part.includes('name="card-0"')) ?? '';
    expect(Number(/ sz="(\d+)"/u.exec(shape)?.[1])).toBe(Math.round(web * 75));
    // The web draws cards here, and no rule between the columns.
    expect(xml).not.toContain(' divider"');
    if (layout !== 'roadmap') {
      expect(xml.match(/name="Decoration \d+ card"/gu)).toHaveLength(slots.length);
    }
  });
});

describe('minimum sizes', () => {
  const table = (rows: number) =>
    deck([
      {
        layout: 'title-content',
        objects: [
          {
            id: 'grid',
            type: 'table',
            slot: 'body',
            columns: ['Name', 'Value'],
            rows: Array.from({ length: rows }, (_, i) => [`Row ${i}`, i]),
          },
        ],
      },
    ]);

  it('never draws a table cell under 16 units, and says how to split', () => {
    for (let rows = 6; rows <= 16; rows += 1) {
      const result = validateDeck(table(rows));
      const [xml = ''] = slidesOf(exportDeckPptx(table(rows), { allowFallback: true }).bytes);
      const sizes = [...xml.matchAll(/ sz="(\d+)"/gu)].map((m) => Number(m[1]));
      // 16 units are 12 pt; the footer is the only smaller text.
      expect(sizes.filter((v) => v !== 1050 && v < 1200)).toEqual([]);
      const found = result.diagnostics.find((d) => d.details?.rule === 'deck/table-overflow');
      if (found) expect(found.message).toMatch(/16 units.*split/u);
    }
    expect(validateDeck(table(16), { strict: true }).ok).toBe(false);
  });

  it('warns when an author size is under the minimum of its place', () => {
    const input = deck([
      {
        layout: 'title-content',
        objects: [
          { id: 'small', type: 'text', slot: 'body', text: 'Tiny', fontSize: 12 },
          { id: 'fine', type: 'text', slot: 'title', text: 'Big', fontSize: 30 },
        ],
      },
    ]);
    const result = validateDeck(input, { strict: true });
    expect(result.ok).toBe(true);
    const found = result.diagnostics.filter(
      (d) => d.details?.rule === 'deck/font-size-below-minimum',
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.severity).toBe('warning');
    expect(found[0]?.message).toContain('"small"');
    expect(found[0]?.message).toMatch(/12.*16/u);
  });
});
