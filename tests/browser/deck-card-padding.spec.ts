/**
 * Cards keep the same air above and below their words and at least 20 px at the
 * sides, and the large section number is painted to its last stroke.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

test.use({ viewport: { width: 1280, height: 720 } });

async function open(page: Page, layout: string, objects: object[]): Promise<void> {
  const file = test.info().outputPath('cards.html');
  const deck = {
    kind: 'deck',
    version: 1,
    meta: { title: 'Cards' },
    slides: [{ id: 'a', layout, objects }],
  };
  writeFileSync(file, compileDeck(deck).html);
  await page.goto(pathToFileURL(file).href);
}

/** For each card in `slots`, the space between its outline and its words. */
const padding = (page: Page, slots: string) =>
  page.locator(slots).evaluateAll((cards) =>
    cards.map((card) => {
      const outline = getComputedStyle(card, '::before');
      // An outline drawn behind the card reaches past it; else it is the box itself.
      const reach = (side: 'top' | 'bottom' | 'left') =>
        outline.position === 'absolute' && outline.width !== '52px' && outline[side].startsWith('-')
          ? -Number.parseFloat(outline[side])
          : 0;
      const box = card.getBoundingClientRect();
      const scale = box.width / (card as HTMLElement).offsetWidth;
      const words: DOMRect[] = [];
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        words.push(...range.getClientRects());
      }
      return {
        top: (Math.min(...words.map((r) => r.top)) - box.top) / scale + reach('top'),
        bottom: (box.bottom - Math.max(...words.map((r) => r.bottom))) / scale + reach('bottom'),
        left: (Math.min(...words.map((r) => r.left)) - box.left) / scale + reach('left'),
      };
    }),
  );

const title = { type: 'text', slot: 'title', text: 'Before and after' };

for (const [name, left, right] of [
  [
    'ruled rows',
    'Before\nManual exports\nWeekly builds\nOne region',
    'After\nLive exports\nDaily builds\nAll regions',
  ],
  [
    'short lists',
    { items: ['Manual exports', 'Weekly builds'] },
    { items: ['Live exports', 'Daily builds'] },
  ],
] as const) {
  test(`comparison cards with ${name} are padded evenly`, async ({ page }) => {
    await open(page, 'comparison', [
      title,
      ...[left, right].map((text, i) => ({
        type: 'text',
        slot: i ? 'right' : 'left',
        ...(typeof text === 'string' ? { text } : text),
      })),
    ]);
    for (const card of await padding(page, '.ak-slot-left, .ak-slot-right')) {
      expect(card.top).toBeGreaterThanOrEqual(18);
      expect(card.left).toBeGreaterThanOrEqual(20);
      expect(Math.abs(card.top - card.bottom)).toBeLessThanOrEqual(8);
    }
  });
}

test('roadmap words stand off the edges of their cards', async ({ page }) => {
  await open(page, 'roadmap', [
    title,
    ...['Now\nShip the editor', 'Next\nOpen the API', 'Later\nSell in shops'].map((text) => ({
      type: 'text',
      slot: 'phases',
      text,
    })),
  ]);
  for (const card of await padding(page, '.ak-slot-phases')) {
    expect(card.left).toBeGreaterThanOrEqual(20);
    expect(card.bottom).toBeGreaterThanOrEqual(12);
    expect(card.bottom).toBeLessThanOrEqual(28);
  }
});

test('the section number is painted to its last stroke', async ({ page }) => {
  await open(page, 'section', [title]);
  const { padding: right, tracking } = await page.locator('.ak-section-no').evaluate((number) => {
    const style = getComputedStyle(number);
    return {
      padding: Number.parseFloat(style.paddingRight),
      tracking: Number.parseFloat(style.letterSpacing),
    };
  });
  // The gradient paints only inside the box, which tracking makes narrower than the glyphs.
  expect(right).toBeGreaterThanOrEqual(-tracking);
});
