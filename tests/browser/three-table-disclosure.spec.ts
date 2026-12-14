import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { compile } from '../../src/index.js';
import { browserWorkspace } from './browser-workspace.js';

// A 3D widget's readable table folds past 20 rows behind a native disclosure.
// Without JavaScript the reader can open it and reach every row, and print
// shows every row with the disclosure gone.
const fixture = fileURLToPath(new URL('../../fixtures/3d/network-3d-stress.yaml', import.meta.url));
const workspace = browserWorkspace('three-table-disclosure');

function pageUrl(): string {
  const html = compile(readFileSync(fixture, 'utf8'), { source: 'network-3d-stress' }).html;
  return `file://${workspace.write('network-3d-stress', html)}`;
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
