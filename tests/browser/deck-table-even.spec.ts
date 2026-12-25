/**
 * A table stretched over its frame shares the room by what its rows hold, not
 * by how many lines a cautious estimate expected of them.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

test.use({ viewport: { width: 1280, height: 720 } });

const words = 'Regional partner onboarding and support programme';

for (const theme of ['editorial', 'blueprint', 'terminal-mono']) {
  test(`rows of one line each are equally tall (${theme})`, async ({ page }) => {
    // Lengths around one line: the estimate expects two of some that take one.
    const made = compileDeck({
      kind: 'deck',
      version: 1,
      theme,
      meta: { title: 'Rows', lang: 'en' },
      slides: Array.from({ length: 16 }, (_, i) => ({
        id: `t${i}`,
        layout: 'blank',
        objects: [
          {
            id: `o${i}`,
            type: 'table',
            frame: { x: 80, y: 100, w: 720, h: 380 },
            columns: ['Workstream', 'Owner', 'Start'],
            rows: [
              ...Array.from({ length: 4 }, () => ['Billing', words.slice(0, 16 + i), 'Jan']),
              ['Billing', 'Lan', 'Jan'],
            ],
          },
        ],
      })),
    });
    const file = test.info().outputPath('rows.html');
    writeFileSync(file, made.html);
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    const spreads = await page.locator('.ak-obj-table table').evaluateAll((tables) =>
      tables.flatMap((table) => {
        (table.closest('.ak-slide') as HTMLElement).classList.add('is-current');
        const rows = [...((table as HTMLTableElement).tBodies[0]?.rows ?? [])];
        const lines = (cell: HTMLTableCellElement) => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          return range.getClientRects().length;
        };
        if (rows.some((row) => [...row.cells].some((cell) => lines(cell) > 1))) return [];
        const heights = rows.map((row) => row.offsetHeight);
        return [Math.max(...heights) - Math.min(...heights)];
      }),
    );
    expect(spreads.length).toBeGreaterThan(3);
    expect(spreads.filter((spread) => spread > 2)).toEqual([]);
  });
}
