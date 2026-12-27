import { chromium } from '@playwright/test';

/** A PNG and a JPEG with enough detail that half a file is plainly not the picture. */
export async function drawnPictures(): Promise<Record<'image/png' | 'image/jpeg', string>> {
  const browser = await chromium.launch({ executablePath: chromium.executablePath() });
  const page = await browser.newPage();
  const made = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    const ink = canvas.getContext('2d') as CanvasRenderingContext2D;
    for (let i = 0; i < 400; i += 3) {
      ink.fillStyle = `hsl(${i}, 70%, 50%)`;
      ink.fillRect(i, (i * 7) % 200, 20, 100);
    }
    return ['image/png', 'image/jpeg'].map((type) => canvas.toDataURL(type).split(',')[1] ?? '');
  });
  await browser.close();
  return { 'image/png': made[0] as string, 'image/jpeg': made[1] as string };
}

export const half = (bytes: Buffer): Buffer => bytes.subarray(0, bytes.length >> 1);
