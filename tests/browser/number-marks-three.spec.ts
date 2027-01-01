/** Figures the 3D runtime writes on a page in a language that marks decimals with a comma. */
import { expect, test } from '@playwright/test';
import { compile } from '../../src/index.js';

const data = { x: [0.5, 3.5], y: [1.5, 4.5], z: [2.5, 5.5] };
const axes = { x: { label: 'East' }, y: { label: 'North' }, z: { label: 'Height', unit: 'm' } };

test('the 3D runtime and a slider write with the page language marks', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { html } = compile({
    akRender: '1',
    meta: { title: 'Số liệu', locale: 'vi' },
    blocks: [
      { type: 'slider', label: 'Rate', min: 0, max: 5, step: 0.5, value: 2.5 },
      { type: 'point-cloud-3d', id: 'cloud', summary: 'Cloud', axes, data },
    ],
  });
  await page.route('http://page.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.goto('http://page.test/');

  await page.locator('input[data-ak-slider]').fill('3.5');
  await expect(page.locator('[data-ak-slider-output]')).toHaveText('3,5');

  const cloud = page.locator('.ak-pc');
  await cloud.scrollIntoViewIfNeeded();
  await expect(cloud).toHaveAttribute('data-ak-3d-state', 'ready');
  const height = cloud.locator('.ak-pc-tools output');
  await expect(height).toHaveText(/^\d+,\d+ m$/u);
  // The section keeps the tick decimals, read from ticks written with a comma.
  await cloud.locator('.ak-pc-tools input').fill('0');
  await expect(height).toHaveText(/^\d+,\d+ m$/u);
  await expect(cloud.locator('.ak-pc-status')).toContainText(/phía trên \d+,\d+ m/u);
  expect(errors).toEqual([]);
});
