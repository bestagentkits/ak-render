/** Editing as a person does it: where focus stays and what a gesture leaves behind. */
import { expect } from '@playwright/test';
import { field, row, test } from './canvas-studio-support.js';

test.beforeEach(async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await studio.open(page);
});

test('typing a value and tabbing on keeps typing in the next field', async ({ page }) => {
  await row(page, 'screen').click();
  await row(page, 'screen').press('ArrowRight');
  await row(page, 'tilted').click();
  await field(page, 'X').fill('90');
  await page.keyboard.press('Tab');
  await expect(field(page, 'Y')).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('270');
  await page.keyboard.press('Tab');
  await expect(field(page, 'X')).toHaveValue('90');
  await expect(field(page, 'Y')).toHaveValue('270');
  await expect(field(page, 'Width')).toBeFocused();
});

test('clicking another field after typing deletes no layer', async ({ page }) => {
  await row(page, 'screen').click();
  await row(page, 'screen').press('ArrowRight');
  await row(page, 'tilted').click();
  await field(page, 'X').fill('100');
  await field(page, 'Width').click();
  await expect(field(page, 'Width')).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await expect(field(page, 'Width')).toHaveValue('');
  await expect(row(page, 'tilted')).toBeVisible();
});

test('a button used from the keyboard keeps focus', async ({ page }) => {
  await row(page, 'screen').click();
  await row(page, 'screen').press('ArrowRight');
  await row(page, 'tilted').click();
  const flip = page.locator('.inspector').getByRole('button', { name: 'Flip horizontal' });
  await flip.focus();
  await flip.press('Enter');
  await expect(flip).toHaveAttribute('aria-pressed', 'true');
  await expect(flip).toBeFocused();
});
