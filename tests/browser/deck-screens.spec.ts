/** What a deck shows on a phone, with forced colours and right to left. */
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { slideDeck } from '../helpers/deck-slides.js';

const PHONE = { width: 390, height: 844 };
const title = { type: 'text', slot: 'title', text: 'Claim the event first' };
const body = (block: Record<string, unknown>) => ({ type: 'block', slot: 'body', block });
const html = (
  objects: Record<string, unknown>[],
  layout = 'title-content',
  theme = 'terminal-mono',
  lang?: string,
): string => {
  const deck = slideDeck(layout, objects, theme);
  if (lang) Object.assign(deck, { meta: { title: 'Room', lang } });
  return compileDeck(deck, { allowOverflow: true }).html;
};

const CODE = {
  type: 'code',
  language: 'ts',
  text: [
    'const claimed = await events.insert({ provider, eventId, receivedAt }).onConflictDoNothing();',
    '  if (claimed.rowCount === 0) return respond(200, { duplicate: true, eventId, provider });',
  ].join('\n'),
};

for (const [screen, viewport, media] of [
  ['the stage', { width: 1280, height: 720 }, 'screen'],
  ['a phone', PHONE, 'screen'],
  ['paper', { width: 1280, height: 720 }, 'print'],
] as const) {
  test(`a wrapped code line goes on under its own text on ${screen}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ media });
    await page.setContent(html([title, body(CODE)]));
    const found = await page.locator('.ak-line').evaluateAll((lines) =>
      lines.map((line) => {
        const range = document.createRange();
        range.selectNodeContents(line);
        const rects = [...range.getClientRects()].filter((r) => r.width > 1);
        const first = rects[0] as DOMRect;
        return {
          column: first.left,
          wraps: rects.filter((r) => r.top >= first.bottom - 2).map((r) => r.left),
        };
      }),
    );
    expect(found.flatMap((line) => line.wraps).length).toBeGreaterThan(0);
    // The second line starts with two spaces of its own, the first with none.
    const column = found[0]?.column as number;
    for (const line of found) {
      for (const left of line.wraps) expect(left).toBeGreaterThanOrEqual(column - 1);
    }
  });
}

test('the resume notice covers neither the title nor the controls of a phone', async ({ page }) => {
  await page.setViewportSize(PHONE);
  const deck = slideDeck('title-content', [title, body(CODE)], 'terminal-mono');
  (deck.slides as unknown[]).push({ id: 'b', layout: 'title-content', objects: [title] });
  const source = compileDeck(deck, { allowOverflow: true }).html;
  await page.route('https://deck.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: source }),
  );
  await page.goto('https://deck.test/');
  await page.keyboard.press('ArrowRight');
  await page.reload();
  const toast = page.locator('.ak-toast');
  await expect(toast).toBeVisible();
  const box = async (selector: string) =>
    (await page.locator(selector).first().boundingBox()) as { y: number; height: number };
  const notice = await box('.ak-toast');
  const heading = await box('.ak-slide.is-current .ak-slot-title');
  expect(notice.y).toBeGreaterThan(heading.y + heading.height);
  expect(notice.y + notice.height).toBeLessThanOrEqual((await box('body > .ak-bar')).y);
});

const TABLE = {
  type: 'table',
  columns: ['Plan', 'Price', 'Seats', 'Status'],
  rows: [
    ['Free', '0', '1', 'live'],
    ['Team', '12', '10', 'live'],
  ],
};

test('a short table fits the width of a phone', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.setContent(html([title, body(TABLE)]));
  const wrap = await page
    .locator('.ak-widget .ak-table-wrap')
    .evaluate((e) => [e.scrollWidth, e.clientWidth]);
  expect(wrap[0]).toBeLessThanOrEqual((wrap[1] as number) + 1);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`bullets and card edges stay with forced colours in ${scheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.emulateMedia({ forcedColors: 'active', colorScheme: scheme });
    const side = (slot: string) => ({ type: 'text', slot, items: ['one', 'two'] });
    await page.setContent(html([title, side('left'), side('right')], 'comparison', 'editorial'));
    const found = await page.evaluate(() => {
      const ground = getComputedStyle(document.querySelector('.ak-stage') as Element);
      const card = document.querySelector('.ak-slot-left.ak-obj-text') as Element;
      const bullet = getComputedStyle(card.querySelector('li') as Element, '::before');
      const edge = getComputedStyle(card, '::before');
      return {
        ground: ground.backgroundColor,
        bullet: bullet.backgroundColor,
        edge: [edge.borderTopStyle, Number.parseFloat(edge.borderTopWidth)] as const,
      };
    });
    expect(found.bullet).not.toBe(found.ground);
    expect(found.edge[0]).toBe('solid');
    expect(found.edge[1]).toBeGreaterThanOrEqual(1);
  });
}

test('a text cell of a right-to-left table aligns to the right', async ({ page }) => {
  const table = {
    type: 'table',
    slot: 'body',
    columns: ['الخطة', 'السعر'],
    rows: [['الفريق', '12']],
  };
  await page.setContent(html([title, table], 'title-content', 'editorial', 'ar'));
  const aligned = await page.locator('.ak-obj-table td').evaluateAll((cells) =>
    cells.map((cell) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const text = range.getBoundingClientRect();
      const box = cell.getBoundingClientRect();
      return { left: text.left - box.left, right: box.right - text.right };
    }),
  );
  const first = aligned[0] as { left: number; right: number };
  expect(first.right).toBeLessThan(first.left);
});

const SENTENCES = {
  ar: 'يمكن للعملاء الآن إلغاء خطتهم من صفحة الإعدادات دون الاتصال بفريق الدعم لدينا',
  he: 'לקוחות יכולים כעת לבטל את התוכנית שלהם מדף ההגדרות בלי לפנות אלינו בכלל',
  th: 'ลูกค้าสามารถยกเลิกแผนของตนได้จากหน้าการตั้งค่าโดยไม่ต้องติดต่อเรา',
} as const;

for (const [lang, sentence] of Object.entries(SENTENCES)) {
  test(`${lang} text that a browser draws whole is not refused`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.emulateMedia({ media: 'print' });
    const text = Array.from({ length: 30 }, () => sentence).join(' ');
    const deck = slideDeck(
      'title-content',
      [title, { type: 'text', slot: 'body', text }],
      'swiss-clean',
    );
    Object.assign(deck, { meta: { title: 'Room', lang } });
    const result = compileDeck(deck, { allowOverflow: true });
    await page.setContent(result.html);
    const drawn = await page.locator('.ak-slot-body p').evaluate((p) => {
      const frame = (p.closest('.ak-obj') as Element).getBoundingClientRect();
      return p.getBoundingClientRect().bottom - frame.bottom;
    });
    expect(drawn).toBeLessThanOrEqual(3);
    expect(result.diagnostics.map((d) => d.details?.rule)).not.toContain('deck/text-overflow');
  });
}

test('a phone lets a risk table with written notes scroll instead of squeezing them', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const note = 'Hedge part of the foreign revenue and review the rate every month.';
  await page.setContent(
    html([
      title,
      body({
        type: 'risk-matrix',
        items: [{ area: 'Exchange rate', impact: 'high', likelihood: 'medium', note }],
      }),
    ]),
  );
  const width = await page.evaluate(
    () => document.querySelector('.ak-widget tbody td:last-child')?.getBoundingClientRect().width,
  );
  expect(width).toBeGreaterThan(150);
});
