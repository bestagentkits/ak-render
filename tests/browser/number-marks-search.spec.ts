/** A figure typed with a keyboard's space or apostrophe finds the one the page wrote. */
import { expect, test } from '@playwright/test';
import { compile } from '../../src/index.js';

const sales = [
  { item: 'Alpha', total: 1480.5 },
  // Enough rows for the table to offer its search.
  ...Array.from({ length: 12 }, (_, i) => ({ item: `Item ${i}`, total: 9.5 })),
];

for (const [locale, figure, typed] of [
  ['fr', '1\u00a0480,5', '1 480'],
  ['de-CH', '1\u2019480.5', "1'480"],
] as const) {
  test(`searches find ${typed} on a ${locale} page`, async ({ page }) => {
    const { html } = compile({
      akRender: '1',
      meta: { title: 'Sales', locale },
      datasets: { sales },
      blocks: [
        { type: 'data-table', id: 'table', dataRef: 'sales' },
        {
          type: 'search',
          id: 'find',
          label: 'Find',
          on: { filter: { action: 'filter', target: 'listed', match: 'text' } },
        },
        {
          type: 'list',
          id: 'listed',
          items: [{ text: `Alpha ${figure}` }, { text: 'Beta 9' }],
        },
        {
          type: 'filter-bar',
          id: 'bar',
          title: 'Filter',
          target: 'filtered',
          blocks: [{ type: 'search', id: 'anything', label: 'Anything' }],
        },
        { type: 'data-table', id: 'filtered', dataRef: 'sales' },
      ],
    });
    await page.setContent(html);

    await page.locator('[data-ak-id="table"] [data-ak-dt-search]').fill(typed);
    await expect(page.locator('[data-ak-id="table"] [data-ak-dt-count]')).toHaveText(
      '1 of 13 rows',
    );

    await page.getByLabel('Find').fill(typed);
    await expect(page.locator('[data-ak-id="listed"] li:not([hidden])')).toHaveCount(1);
    await page.getByLabel('Anything').fill(typed);
    await expect(page.locator('[data-ak-filter-count]')).toContainText('1 of 13');
  });
}
