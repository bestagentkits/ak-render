import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { compile } from '../../src/index.js';
import { browserWorkspace } from './browser-workspace.js';

// A 3D widget's readable table folds past 20 rows behind a native disclosure.
// Without JavaScript the reader can open it and reach every row, and print
// shows every row with the disclosure gone.
const fixtures = fileURLToPath(new URL('../../fixtures/3d/', import.meta.url));
const workspace = browserWorkspace('three-table-disclosure');

function pageUrl(name = 'network-3d-stress'): string {
  const html = compile(readFileSync(`${fixtures}${name}.yaml`, 'utf8'), { source: name }).html;
  return `file://${workspace.write(name, html)}`;
}

const visibleRows = (page: import('@playwright/test').Page) =>
  page
    .locator('.ak-net-table tbody tr')
    .evaluateAll((rows) => rows.filter((row) => getComputedStyle(row).display !== 'none').length);

test.describe('3d table disclosure', () => {
  test('folds a 1,000-row table to 20 rows and opens to every row without JavaScript', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      viewport: { width: 375, height: 812 },
    });
    const page = await context.newPage();
    await page.goto(pageUrl());
    expect(await page.locator('.ak-net-table tbody tr').count()).toBe(1000);
    expect(await visibleRows(page)).toBe(20);
    const summary = page.locator('.ak-3d-more summary');
    await expect(summary.locator('.ak-3d-more-show')).toHaveText('Show 980 more rows');
    await expect(summary.locator('.ak-3d-more-hide')).toBeHidden();
    await summary.click();
    expect(await visibleRows(page)).toBe(1000);
    await expect(summary.locator('.ak-3d-more-hide')).toHaveText('Show the first 20 rows only');
    await expect(summary.locator('.ak-3d-more-show')).toBeHidden();
    await summary.focus();
    await page.keyboard.press('Enter');
    expect(await visibleRows(page)).toBe(20);
    await context.close();
  });

  test('keeps a selected row in view while the rest stay folded', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(pageUrl());
    await page
      .locator('.ak-net-table tbody tr')
      .nth(500)
      .locator('[data-ak-3d-pick]')
      .evaluate((button) => button.setAttribute('aria-pressed', 'true'));
    expect(await visibleRows(page)).toBe(21);
    await context.close();
  });

  test('prints every row and hides the disclosure', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(pageUrl());
    await page.emulateMedia({ media: 'print' });
    expect(await visibleRows(page)).toBe(1000);
    await expect(page.locator('.ak-3d-more')).toBeHidden();
    await context.close();
  });
});

/** Per folded table: rows on screen, rows that match the widget's filter, and the summary. */
function folds(page: import('@playwright/test').Page) {
  return page.locator('details.ak-3d-more').evaluateAll((all) =>
    all.map((details) => {
      const rows = [...(details.previousElementSibling?.querySelectorAll('tbody > tr') ?? [])];
      const shown = rows.filter((row) => getComputedStyle(row).display !== 'none').length;
      const matching = rows.filter(
        (row) => !row.getAttributeNames().some((name) => /^data-ak-[a-z0-9-]+-out$/.test(name)),
      ).length;
      return {
        shown,
        matching,
        hidden: (details as HTMLDetailsElement).hidden,
        summary: details.querySelector('.ak-3d-more-show')?.textContent ?? '',
      };
    }),
  );
}

async function live(page: import('@playwright/test').Page): Promise<void> {
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('[data-ak-3d]')].every(
        (el) => el.getAttribute('data-ak-3d-state') === 'ready',
      ),
    null,
    { timeout: 90_000 },
  );
}

test.describe('3d table disclosure follows the live widget', { tag: '@gl' }, () => {
  test('a filter folds after the first 20 matching rows and counts what it hides', async ({
    browser,
  }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(pageUrl('globe-3d-stress'));
    await live(page);
    const before = await folds(page);
    expect(before.map((f) => f.summary)).toEqual(['Show 480 more rows', 'Show 180 more rows']);
    for (const layer of ['stations', 'buoys']) {
      await page.locator(`[data-ak-globe-layer="${layer}"]`).click();
      for (const fold of await folds(page)) {
        expect(fold.matching).toBeGreaterThan(0);
        if (fold.matching > 25) {
          // The first 20 matching rows show, and the summary names the rest that still match.
          expect(fold.shown).toBe(20);
          expect(fold.hidden).toBe(false);
          expect(fold.summary).toBe(`Show ${fold.matching - 20} more rows`);
        } else {
          // Few enough to read at once: every matching row shows and the disclosure goes.
          expect(fold.shown).toBe(fold.matching);
          expect(fold.hidden).toBe(true);
        }
      }
    }
    // Turning the layers back on restores the original fold.
    await page.locator('[data-ak-globe-layer="stations"]').click();
    await page.locator('[data-ak-globe-layer="buoys"]').click();
    expect((await folds(page)).map((f) => [f.shown, f.summary])).toEqual([
      [20, 'Show 480 more rows'],
      [20, 'Show 180 more rows'],
    ]);
    await context.close();
  });

  test('a selected row past the fold shows and leaves the count', async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(pageUrl());
    await live(page);
    await page
      .locator('.ak-net-table tbody tr')
      .nth(500)
      .locator('[data-ak-3d-pick]')
      .evaluate((button) => (button as HTMLButtonElement).click());
    const [fold] = await folds(page);
    expect(fold?.shown).toBe(21);
    expect(fold?.summary).toBe('Show 979 more rows');
    // Opening still reaches every row.
    await page.locator('.ak-3d-more summary').click();
    expect(await visibleRows(page)).toBe(1000);
    await context.close();
  });
});
