import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';

const slideXml = (layout: string, objects: unknown[]) => {
  const result = exportDeckPptx({
    kind: 'deck',
    version: 1,
    meta: { title: 'T', lang: 'vi' },
    slides: [{ layout, objects }],
  });
  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const file = new TextDecoder().decode(result.bytes);
  const xml = file.slice(file.indexOf('<p:sld '), file.indexOf('</p:sld>'));
  return { xml, report: result.report };
};

describe('pptx layout type', () => {
  it('numbers agenda rows natively, spread down the slide with a rule between them', () => {
    const items = ['Mở đầu', 'Thị trường', 'Kế hoạch', 'Hỏi đáp'];
    const { xml, report } = slideXml('agenda', [{ type: 'text', slot: 'body', items }]);
    expect(xml.match(/<a:buAutoNum type="arabicPlain"\/>/gu)).toHaveLength(4);
    expect(xml).not.toContain('<a:buChar');
    expect(xml.match(/name="Decoration \d+ row rule"/gu)).toHaveLength(3);
    // Rows of 104: the space between paragraphs is what one row leaves free.
    const before = [...xml.matchAll(/<a:spcBef><a:spcPts val="(\d+)"/gu)].map((m) => Number(m[1]));
    expect(before.filter((v) => v > 3000)).toHaveLength(3);
    expect(JSON.stringify(report?.deck)).not.toContain('row rules');
  });

  it.each(['cover', 'section'])('sets the %s kicker in capitals and spaced letters', (layout) => {
    const { xml, report } = slideXml(layout, [
      { type: 'text', slot: 'kicker', text: 'Báo cáo quý' },
      { type: 'text', slot: 'title', text: 'Tăng trưởng' },
    ]);
    const run = xml.split('<a:r>').find((part) => part.includes('<a:t>Báo cáo quý</a:t>'));
    expect(run).toMatch(/ cap="all" spc="\d+"/u);
    // The same weight and colour the web deck gives it.
    expect(run).toMatch(/ b="1"/u);
    expect(run).toContain('<a:schemeClr val="accent1"');
    const { html } = compileDeck({
      kind: 'deck',
      version: 1,
      meta: { title: 'Kicker' },
      slides: [
        {
          id: 'a',
          layout,
          objects: [{ id: 'k', type: 'text', slot: 'kicker', text: 'Báo cáo quý' }],
        },
      ],
    });
    expect(html).toMatch(/#ak-o-k\{[^}]*font-weight:700;[^}]*--ink:var\(--ak-deck-accent-text\)/u);
    expect(JSON.stringify(report?.deck)).not.toContain('kicker');
  });
});
