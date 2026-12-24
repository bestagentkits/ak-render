/**
 * A slide is refused only for what certainly does not fit: content a browser
 * may well draw whole is at most warned about.
 */

import { describe, expect, it } from 'vitest';
import { certainLines, createMeasurer, fontFromStack } from '../../src/deck/text-metrics.js';
import { presetNames } from '../../src/theme/presets.js';
import { compiled, slideDeck, words } from '../helpers/deck-slides.js';

const errors = (deck: unknown): string[] =>
  compiled(deck)
    .filter((d) => d.severity === 'error')
    .map((d) => d.rule);
const phase = (text: string) => ({ type: 'text', slot: 'phases', text });
const title = { type: 'text', slot: 'title', text: 'Plan' };

const SENTENCES = {
  ar: 'يمكن للعملاء الآن إلغاء خطتهم من صفحة الإعدادات دون الاتصال بفريق الدعم لدينا',
  he: 'לקוחות יכולים כעת לבטל את התוכנית שלהם מדף ההגדרות בלי לפנות אלינו בכלל',
  th: 'ลูกค้าสามารถยกเลิกแผนของตนได้จากหน้าการตั้งค่าโดยไม่ต้องติดต่อเรา',
} as const;

describe('text in a script no table measures', () => {
  it.each(Object.entries(SENTENCES))('is not refused at a length that fits: %s', (lang, text) => {
    const body = Array.from({ length: 30 }, () => text).join(' ');
    const deck = slideDeck(
      'title-content',
      [title, { type: 'text', slot: 'body', text: body }],
      'swiss-clean',
    );
    Object.assign(deck, { meta: { title: 'Room', lang } });
    expect(errors(deck)).toEqual([]);
  });

  it('counts no width it cannot know, only the lines the author wrote', () => {
    const measurer = createMeasurer(fontFromStack('system-ui, sans-serif'), 400);
    expect(certainLines(`${SENTENCES.ar}\n${SENTENCES.th}`, 100, 18, measurer)).toBeLessThan(6);
    expect(certainLines('漢字'.repeat(20), 90, 18, measurer)).toBeGreaterThan(5);
  });
});

describe('a list block in a narrow column', () => {
  const list = {
    type: 'block',
    slot: 'phases',
    block: {
      type: 'list',
      items: Array.from({ length: 5 }, () => ({
        text: 'Customers can cancel from the settings page without asking',
      })),
    },
  };

  it.each(['blueprint', 'warm-signal', 'data-console', 'product-studio'])(
    'is not refused: %s',
    (theme) => {
      const deck = slideDeck(
        'roadmap',
        [title, list, phase('Now\nShip'), phase('Next\nMeasure'), phase('Later\nGrow')],
        theme,
      );
      expect(errors(deck)).toEqual([]);
    },
  );
});

describe('a long table that certainly does not fit', () => {
  it('is still refused', () => {
    const table = {
      type: 'table',
      slot: 'body',
      columns: ['Area', 'Change'],
      rows: Array.from({ length: 14 }, (_, i) => [`${i}`, words(100)]),
    };
    expect(errors(slideDeck('title-content', [title, table]))).toEqual(['deck/table-overflow']);
  });
});

describe('a block drawn whole on its slide', () => {
  const api = {
    type: 'api-endpoint',
    method: 'POST',
    path: '/v1/webhooks/{provider}',
    summary: 'Accepts one delivery and answers quickly.',
    params: [
      { name: 'provider', in: 'path', type: 'string', required: true, description: 'polar' },
      { name: 'signature', in: 'header', type: 'string', required: true, description: 'HMAC' },
    ],
    responses: [
      { status: 200, description: 'Accepted or already seen' },
      { status: 401, description: 'Bad signature' },
    ],
  };
  const columns = ['To do', 'In progress', 'Review', 'Done'];
  const kanban = {
    type: 'kanban',
    columns: columns.map((label, i) => ({ id: `c${i}`, title: label })),
    cards: ['Press briefing', 'Docs site', 'Pricing page', 'Demo video', 'Email sequence'].map(
      (label, i) => ({ title: label, column: `c${i % 4}`, owner: 'Lan' }),
    ),
  };

  it.each([
    ['title-content', 'body', api],
    ['comparison', 'left', kanban],
  ])('has no warning in %s', (layout, slot, block) => {
    for (const theme of presetNames()) {
      const deck = slideDeck(layout, [title, { type: 'block', slot, block }], theme);
      expect(compiled(deck)).toEqual([]);
    }
  });
});
