/**
 * A slide the fonts of common systems would cut is not told apart from a merely
 * tight one by its chances alone: it is named, and strict mode refuses it.
 */
import { describe, expect, it } from 'vitest';
import { renderDeckCommand, validateDeckCommand } from '../../src/deck/html/cli.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/export.js';
import { HEAVY, heavyDeck } from '../helpers/deck-heavy.js';

const LONG = {
  en: 'What customers told us about the way their weekly reports reach the people who decide, and why that takes so long today',
  vi: 'Những điều khách hàng chia sẻ về cách báo cáo hằng tuần đến tay người quyết định, và vì sao việc đó đang mất nhiều thời gian đến vậy',
};

const agenda = (language: 'en' | 'vi', count: number) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Agenda', lang: language },
  slides: [
    {
      id: 'a',
      layout: 'agenda',
      objects: [
        { type: 'text', slot: 'title', text: 'Agenda' },
        { type: 'text', slot: 'body', items: Array.from({ length: count }, () => LONG[language]) },
      ],
    },
  ],
});

const rules = (diagnostics: readonly { details?: Record<string, unknown> | undefined }[]) =>
  diagnostics.map((d) => String(d.details?.rule));

const alert = (language: 'en' | 'vi') =>
  heavyDeck(HEAVY.find((item) => item.name === `alert 20 ${language}`) as (typeof HEAVY)[number]);

describe.each(['en', 'vi'] as const)('a slide likely to be cut (%s)', (language) => {
  it.each([
    ['a 12-item agenda', () => agenda(language, 12), 'deck/text-likely-cut'],
    ['an alert of 20 lines', () => alert(language), 'deck/block-likely-cut'],
  ])('%s compiles with its own warning, saying by how much', (_, deck, rule) => {
    const { diagnostics } = compileDeck(deck());
    const found = diagnostics.filter((d) => d.details?.rule === rule);
    expect(found.map((d) => d.severity)).toEqual(['warning']);
    expect(found[0]?.message).toMatch(/likely be cut off by about \d+ of its \d+ units/);
    expect(rules(diagnostics).filter((r) => r.endsWith('-tight'))).toEqual([]);
  });

  it.each([
    ['a 12-item agenda', () => agenda(language, 12)],
    ['an alert of 20 lines', () => alert(language)],
  ])('%s fails strict mode, with or without allowOverflow', (_, deck) => {
    expect(() => compileDeck(deck(), { strict: true })).toThrow(/likely be cut off/);
    expect(() => compileDeck(deck(), { strict: true, allowOverflow: true })).toThrow(
      /likely be cut off/,
    );
  });
});

describe('the PowerPoint export', () => {
  it('writes a likely cut text with its warning, and refuses it in strict mode', () => {
    const found = exportDeckPptx(agenda('en', 12));
    expect(found.ok).toBe(true);
    expect(rules(found.diagnostics)).toContain('deck/text-likely-cut');
    expect(rules(found.diagnostics)).not.toContain('deck/text-tight');
    expect(exportDeckPptx(agenda('en', 12), { strict: true }).ok).toBe(false);
  });
});

describe('the command line', () => {
  it.each([
    ['render', renderDeckCommand],
    ['validate', validateDeckCommand],
  ])('%s --strict exits 1 and writes nothing for a likely cut slide', (_, command) => {
    const run = (strict: boolean): { code: number; written: string } => {
      let written = '';
      const code = command({
        text: JSON.stringify(agenda('en', 12)),
        source: 'agenda.json',
        dir: '.',
        json: false,
        strict,
        io: { stdout: (text) => (written += text), stderr: () => {} },
      });
      return { code, written };
    };
    expect(run(false).code).toBe(0);
    expect(run(true)).toEqual({ code: 1, written: '' });
  });
});

describe('text no reference face speaks about', () => {
  it('stays merely tight', () => {
    const thai = 'ลูกค้าบอกเราเกี่ยวกับรายงานประจำสัปดาห์ของพวกเขาและเหตุผลที่ใช้เวลานานมาก';
    const deck = agenda('en', 12);
    const body = deck.slides[0]?.objects[1] as { items: string[] };
    body.items = body.items.map(() => thai);
    const { diagnostics } = compileDeck(deck, { allowOverflow: true, strict: true });
    expect(rules(diagnostics)).not.toContain('deck/text-likely-cut');
  });
});
