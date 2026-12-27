import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, type TestInfo, test } from '@playwright/test';
import { compilePrototype } from '../../src/canvas/prototype/compile.js';
import { parseDesign } from '../../src/design/index.js';

async function open(page: Page, info: TestInfo, hover = false) {
  const parsed = parseDesign(readFileSync('fixtures/canvas/prototype/fieldnotes.akdesign', 'utf8'));
  if (!parsed.ok) throw new Error('invalid prototype fixture');
  const link = parsed.document.nodes.enter?.links?.[0];
  if (!link) throw new Error('missing login');
  if (hover) link.on = 'hover';
  const file = info.outputPath('preview.html');
  writeFileSync(file, compilePrototype(parsed.document, 'login').html);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('request', (request) => {
    if (!/^(file|data):/.test(request.url())) errors.push(request.resourceType());
  });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
  return errors;
}

test('walks the entire guest flow by keyboard with focus restoration and a modal overlay', async ({
  page,
}, info) => {
  const errors = await open(page, info);
  const count = page.locator('#count');
  const back = page.getByRole('button', { name: 'Back', exact: true });
  const dialog = page.getByRole('dialog');
  const login = page.getByRole('link', { name: 'Log in as guest' });
  const logout = page.getByRole('link', { name: 'Log out', exact: true });
  await expect(count).toHaveText('Screen 1 of 3');
  await expect(back).toBeDisabled();
  await page.keyboard.press('Tab');
  await expect(login).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(count).toHaveText('Screen 2 of 3');
  await expect(page.locator('#s2 figure')).toHaveCSS('animation-name', 'proto-in-left');
  await page.keyboard.press('Tab');
  await expect(logout).toBeFocused();
  await page.keyboard.press('Space');
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(dialog).toBeFocused();
  await expect(page.locator('#s2')).toHaveJSProperty('inert', true);
  await expect(page.locator('header')).toHaveJSProperty('inert', true);
  await page.keyboard.press('Escape');
  await expect(logout).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('link', { name: 'Stay on the trail' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(logout).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('link', { name: 'Confirm log out' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(count).toHaveText('Screen 1 of 3');
  await page.keyboard.press('Backspace');
  await expect(logout).toBeFocused();
  await page.getByRole('link', { name: 'Back to welcome' }).click();
  await expect(login).toBeFocused();
  await expect(back).toBeDisabled();
  expect(errors).toEqual([]);
});

test('offers hover, touch-friendly links, restart and hints without motion or network', async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = await open(page, info, true);
  const hints = page.getByRole('button', { name: 'Highlight hotspots' });
  await hints.click();
  await expect(hints).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#s1 .hit')).toHaveCSS('outline-style', 'dashed');
  await hints.click();
  const button = await page.locator('#s1 .hit').boundingBox();
  if (!button) throw new Error('missing hover target');
  // A real mouse move replaces the hovered screen before Playwright can
  // re-check that the original target still receives pointer events.
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
  await expect(page.locator('#s2 figure')).toBeVisible();
  await expect(page.locator('#s2 figure')).toHaveCSS('animation-name', 'none');
  await page.getByRole('link', { name: 'Log out', exact: true }).click();
  await expect(page.locator('#s3 figure')).toHaveCSS('animation-name', 'none');
  await page.getByRole('button', { name: 'Close overlay' }).click();
  await page.getByRole('button', { name: 'Restart' }).click();
  await expect(page.locator('#s1')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('section:visible')).toHaveCount(3);
  await expect(page.locator('nav:visible a')).toHaveCount(5);
  expect(errors).toEqual([]);
});

for (const width of [375, 768, 1440]) {
  test(`keeps every screen and target region aligned at ${width}px`, async ({ page }, info) => {
    const errors = await open(page, info);
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.mouse.move(0, 0);
      for (const id of ['s1', 's2', 's3']) {
        const figure = page.locator(`#${id} figure`);
        await expect(figure).toBeInViewport({ ratio: 0.99 });
        const box = await figure.boundingBox();
        const hit = page.locator(`#${id} .hit`).first();
        const bounds = await hit.boundingBox();
        if (!box || !bounds) throw new Error('missing action');
        const [x, y, w, h] =
          id === 's1'
            ? ([28, 503, 328, 60] as const)
            : id === 's2'
              ? ([270, 19, 88, 40] as const)
              : ([22, 178, 272, 55] as const);
        const scale = box.width / (id === 's3' ? 316 : 384);
        for (const delta of [
          bounds.x - box.x - x * scale,
          bounds.y - box.y - y * scale,
          bounds.width - w * scale,
          bounds.height - h * scale,
        ])
          expect(Math.abs(delta)).toBeLessThan(1);
        await page.screenshot({ path: info.outputPath(`${width}-${colorScheme}-${id}.png`) });
        await page.mouse.click(box.x + (x + w / 2) * scale, box.y + (y + h / 2) * scale);
        await page.mouse.move(0, 0);
      }
      await expect(page.locator('#s1')).toBeVisible();
      await page.getByRole('button', { name: 'Restart' }).click();
    }
    expect(errors).toEqual([]);
  });
}

test.describe('script-free prototype', () => {
  test.use({ javaScriptEnabled: false });
  test('renders all screens and numbered fragment links even with scripting disabled', async ({
    page,
  }, info) => {
    const errors = await open(page, info);
    await expect(page.locator('.tools')).toBeHidden();
    await expect(page.locator('section:visible figure svg')).toHaveCount(3);
    await expect(page.locator('nav:visible a')).toHaveCount(5);
    await page.locator('#s1 nav a').click();
    await expect(page).toHaveURL(/#s2$/);
    await page.locator('#s2 nav a').first().click();
    await expect(page).toHaveURL(/#s3$/);
    await page.locator('#s3 nav a').first().click();
    await expect(page).toHaveURL(/#s1$/);
    expect(errors).toEqual([]);
  });
});
