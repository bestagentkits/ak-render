import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';

// The gallery's 3D cards show each widget's poster as an <img> SVG that carries
// both palettes behind `prefers-color-scheme`. Inside an image that query
// follows the embedding page's used `color-scheme`, so the page's manual
// light/dark toggle must set `color-scheme` on the root, not only the tokens.
const gallery = `file://${fileURLToPath(new URL('../../docs/gallery/index.html', import.meta.url))}`;
const PREVIEW = 'img[src="3d-model-3d-crate.svg"]';

/** Mean RGB of the preview image as painted on the page. */
async function previewTone(page: Page): Promise<number[]> {
  const image = page.locator(PREVIEW);
  await image.scrollIntoViewIfNeeded();
  await expect(image).toHaveJSProperty('complete', true);
  const png = await image.screenshot();
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    context.drawImage(img, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4)
      for (let c = 0; c < 3; c += 1) sum[c] = (sum[c] ?? 0) + (data[i + c] ?? 0);
    return sum.map((v) => v / (data.length / 4));
  }, png.toString('base64'));
}

const distance = (a: number[], b: number[]) =>
  Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0));

test.describe('gallery 3D previews follow the page theme', () => {
  for (const [system, other] of [
    ['light', 'dark'],
    ['dark', 'light'],
  ] as const) {
    test(`the toggle switches a preview from ${system} to ${other}`, async ({ browser }) => {
      const fresh = await browser.newContext({ colorScheme: other, reducedMotion: 'reduce' });
      const freshPage = await fresh.newPage();
      await freshPage.goto(gallery);
      const target = await previewTone(freshPage);
      await fresh.close();

      const context = await browser.newContext({ colorScheme: system, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(gallery);
      const before = await previewTone(page);
      await page.locator('[data-ak-theme-toggle]').first().click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', other);
      expect(
        await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),
      ).toBe(other);
      const after = await previewTone(page);
      expect(distance(before, target), 'the two schemes differ').toBeGreaterThan(20);
      expect(
        distance(after, target),
        'the preview matches a fresh load in the new scheme',
      ).toBeLessThan(4);
      await context.close();
    });
  }
});
