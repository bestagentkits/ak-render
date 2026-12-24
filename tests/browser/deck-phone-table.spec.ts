/** A four-column table is read whole on a phone, without sideways scrolling. */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

test.use({ viewport: { width: 390, height: 844 } });

for (const theme of ['blueprint', 'crimson-press', 'terminal-mono']) {
  test(`every column of a ${theme} table is on screen`, async ({ page }) => {
    const file = test.info().outputPath('table.html');
    const deck = {
      kind: 'deck',
      version: 1,
      theme,
      meta: { title: 'Outputs' },
      slides: [
        {
          id: 'a',
          layout: 'title-content',
          objects: [
            { type: 'text', slot: 'title', text: 'What each output keeps' },
            {
              type: 'table',
              slot: 'body',
              columns: ['Capability', 'Web deck', 'PowerPoint', 'Keynote'],
              rows: [
                ['Editable charts', 'Yes', 'Yes', 'Check'],
                ['3D scenes', 'Still image', 'Still image', 'Still image'],
              ],
            },
          ],
        },
      ],
    };
    writeFileSync(file, compileDeck(deck).html);
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    const past = await page.locator('.ak-obj-table').evaluate((frame) => {
      // The words must end inside the slide's own padding, or the stage cuts them.
      const stage = frame.closest('.ak-stage') as HTMLElement;
      const table = frame.querySelector('table') as HTMLElement;
      const inner = stage.getBoundingClientRect().right - 18;
      return table.getBoundingClientRect().right - inner;
    });
    expect(past).toBeLessThanOrEqual(1);
  });
}
