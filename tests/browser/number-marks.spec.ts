/** Figures on a page in a language that marks decimals with a comma. */
import { expect, test } from '@playwright/test';
import { compile } from '../../src/index.js';

test('a counting figure rolls with the page language marks', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver((changes) => {
      for (const change of changes) {
        const target = change.target as Element;
        if (target.getAttribute?.('aria-hidden') === 'true' && target.textContent) {
          seen.push(target.textContent);
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const { html } = compile({
    akRender: '1',
    meta: { title: 'Doanh thu', locale: 'vi' },
    blocks: [{ type: 'kpi', items: [{ label: 'Tổng', value: '14.800,5 đ' }] }],
  });
  await page.route('http://page.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.goto('http://page.test/');
  const read = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  await expect.poll(async () => (await read()).length).toBeGreaterThan(3);
  await expect(page.locator('.ak-kpi-card')).toContainText('14.800,5 đ');
  for (const figure of await read()) expect(figure).toMatch(/^\d{1,3}(\.\d{3})*,\d đ$/u);
  expect(errors).toEqual([]);
});
