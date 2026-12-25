/**
 * On a phone no word of a table or a schema is cut in two: a table wider than
 * the screen scrolls, and shows that it does.
 */

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { caseDeck } from '../helpers/deck-corpus.js';

test.use({ viewport: { width: 390, height: 800 }, javaScriptEnabled: false });

const TYPES = [
  'table',
  'data-table',
  'diff-summary',
  'api-endpoint',
  'schema-viewer',
  'feature-matrix',
  'risk-matrix',
  'test-results',
];

const objectTable = {
  type: 'table',
  slot: 'body',
  columns: ['Parameter', 'Required', 'Change', 'Description', 'Environment', 'Rollback'],
  rows: [['timeout', 'integer', 'Added', 'Milliseconds', 'production', 'automatic']],
};

test('table words stay whole on a phone', async ({ page }) => {
  const slides = [
    { id: 'object', layout: 'title-content', objects: [objectTable] },
    ...TYPES.map((type) => {
      const deck = caseDeck({ type, length: 'typical', language: 'en', frame: [1120, 456] }) as {
        slides: Record<string, unknown>[];
      };
      return { ...deck.slides[0], id: type };
    }),
  ];
  const file = test.info().outputPath('words.html');
  writeFileSync(
    file,
    compileDeck(
      { kind: 'deck', version: 1, meta: { title: 'Words' }, slides },
      { allowOverflow: true },
    ).html,
  );
  await page.goto(pathToFileURL(file).href);
  const cut = await page.evaluate(() => {
    const out: string[] = [];
    const cells = '.ak-doc :is(th,td,[class*="ak-schema-"],[class*="ak-api-"] code)';
    for (const cell of document.querySelectorAll(cells)) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const word of (node.textContent ?? '').matchAll(/\p{L}{2,16}(?![\p{L}])/gu)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
          if (lines.size > 1) out.push(`${cell.closest('.ak-slide')?.id} ${word[0]}`);
        }
      }
    }
    return out;
  });
  expect(cut).toEqual([]);
});
