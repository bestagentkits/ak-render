/** A file tree where the text runs right to left. */
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { compile } from '../../src/index.js';
import { slideDeck } from '../helpers/deck-slides.js';

test.use({ viewport: { width: 1280, height: 720 } });

const items = [
  { path: 'src/billing/index.ts', status: 'added', note: 'جديد' },
  { path: 'مجلد/notes.md', status: 'modified' },
];

/** Where the slash sits against its folder name, and the icon against both. */
const folders = (page: Page) =>
  page.locator('.ak-tree-name[data-kind="folder"]').evaluateAll((names) =>
    names.map((name) => {
      const text: Text[] = [];
      const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) text.push(walker.currentNode as Text);
      const box = (node: Text, from: number, to: number) => {
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        return range.getBoundingClientRect();
      };
      const last = text[text.length - 1] as Text;
      const slash = box(last, last.length - 1, last.length);
      const whole = name.textContent ?? '';
      const first = text[0] as Text;
      const word = box(first, 0, first.length - 1);
      return {
        name: whole,
        slashRight: slash.left >= word.right - 1,
        slashLeft: slash.right <= word.left + 1,
        iconRight: name.getBoundingClientRect().right - Math.max(slash.right, word.right),
      };
    }),
  );

test('a slide tree writes the folder slash after the name', async ({ page }) => {
  const tree = { type: 'block', slot: 'body', block: { type: 'file-tree', items } };
  const title = { type: 'text', slot: 'title', text: 'صفحة لدينا' };
  const heading = { ...tree, block: { type: 'file-tree', title: 'بفريق الآن', items } };
  await page.setContent(compileDeck(slideDeck('title-content', [title, heading])).html);
  await expect(page.locator('.ak-widget[dir="rtl"] .ak-tree').first()).toBeAttached();
  const drawn = await folders(page);
  const of = (name: string) => drawn.find((folder) => folder.name === name);
  // A Latin path runs left to right; a right-to-left name has its slash after it,
  // which in that script is on the left.
  expect(of('src/billing/')?.slashRight).toBe(true);
  expect(of('مجلد/')?.slashLeft).toBe(true);
  // The icon stays at the start of the row, on the right.
  for (const folder of drawn) expect(folder.iconRight, folder.name).toBeGreaterThan(8);
});

const arabic = {
  akRender: '1',
  meta: { title: 'ملفات', locale: 'ar' },
  blocks: [{ type: 'file-tree', title: 'بفريق الآن', items }],
};

test('a page tree writes the slash after a right-to-left folder name', async ({ page }) => {
  await page.setContent(compile(arabic).html);
  const drawn = await folders(page);
  expect(drawn.find((folder) => folder.name === 'src/billing/')?.slashRight).toBe(true);
  expect(drawn.find((folder) => folder.name === 'مجلد/')?.slashLeft).toBe(true);
});

test('a page in a right-to-left language keeps its tree inside the panel', async ({ page }) => {
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await page.setContent(compile(arabic).html);
    // Pages are laid out left to right in every language, so the rows that
    // indent from the left cannot run past the panel's right edge.
    expect(await page.evaluate(() => getComputedStyle(document.body).direction)).toBe('ltr');
    const over = await page.locator('.ak-tree-panel').evaluate((panel) => {
      const edge = panel.getBoundingClientRect();
      return [...panel.querySelectorAll('*')].filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && (box.left < edge.left - 0.5 || box.right > edge.right + 0.5);
      }).length;
    });
    expect(over, `${width}px`).toBe(0);
  }
});
