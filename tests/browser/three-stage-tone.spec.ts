import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { compile } from '../../src/index.js';
import { presetNames } from '../../src/theme/presets.js';
import { browserWorkspace } from './browser-workspace.js';

// The 3D stage behind scene-3d and model-3d must sit in the page's own light,
// not as a cool grey slab on a warm page. At the stage centre, in light themes,
// the colour stays within ΔE 6 of the page background and is never cooler than
// the page: b* ≥ min(0, page b*) − 0.1, for every preset. Measured on the painted stage with its drawing
// hidden, so the test reads the stylesheet, not WebGL.
const workspace = browserWorkspace('three-stage-tone');
const fixtureDir = fileURLToPath(new URL('../../fixtures/3d/', import.meta.url));

function spec(preset: string): string {
  return `version: 1
meta:
  title: Stage tone
theme:
  preset: ${preset}
blocks:
  - type: scene-3d
    id: scene
    title: Stage
    summary: One box on the stage.
    objects:
      - { id: box, label: Box, shape: box }
  - type: model-3d
    id: model
    title: Model
    summary: A crate on the model stage.
    src: models/crate.glb
`;
}

type Lab = [number, number, number];

function lab([r, g, b]: number[]): Lab {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r ?? 0), lin(g ?? 0), lin(b ?? 0)];
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

function deltaE(a: Lab, b: Lab): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** RGB of the page background and of each stage's centre pixel. */
async function measure(page: Page): Promise<{ page: number[]; stages: number[][] }> {
  // The page's CSP refuses injected style sheets; CSSOM writes are allowed.
  await page.evaluate(() => {
    for (const child of document.querySelectorAll<HTMLElement>('.ak-3d-stage > *'))
      child.style.setProperty('visibility', 'hidden', 'important');
  });
  const pagePixel = await page.evaluate(() => {
    const probe = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
    probe.fillStyle = getComputedStyle(document.body).backgroundColor;
    probe.fillRect(0, 0, 1, 1);
    return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3);
  });
  const stages: number[][] = [];
  for (const stage of await page.locator('.ak-3d-stage').all()) {
    await stage.scrollIntoViewIfNeeded();
    const box = await stage.boundingBox();
    if (!box) continue;
    const shot = await page.screenshot({
      clip: { x: box.x + box.width / 2 - 2, y: box.y + box.height / 2 - 2, width: 4, height: 4 },
    });
    stages.push(
      await page.evaluate(async (png) => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d') as CanvasRenderingContext2D;
        context.drawImage(image, 0, 0);
        return [...context.getImageData(1, 1, 1, 1).data].slice(0, 3);
      }, shot.toString('base64')),
    );
  }
  return { page: pagePixel, stages };
}

test.describe('3d stage tone', () => {
  for (const preset of presetNames()) {
    test(`${preset}: the light stage centre sits in the page's warmth`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 1024, height: 800 },
        colorScheme: 'light',
        deviceScaleFactor: 1,
        javaScriptEnabled: false,
      });
      const page = await context.newPage();
      const html = compile(spec(preset), {
        source: `stage-${preset}`,
        modelResolver: createModelResolver(fixtureDir),
      }).html;
      await page.goto(`file://${workspace.write(`stage-${preset}`, html)}`);
      const { page: background, stages } = await measure(page);
      const ground = lab(background);
      expect(stages.length).toBe(2);
      for (const centre of stages) {
        const tone = lab(centre);
        test.info().annotations.push({
          type: 'stage',
          description: `${preset} ΔE ${deltaE(tone, ground).toFixed(2)} b* ${tone[2].toFixed(2)} (page b* ${ground[2].toFixed(2)})`,
        });
        expect(deltaE(tone, ground), 'ΔE to the page background').toBeLessThanOrEqual(6);
        // The stage is never cooler than its page: a warm or neutral page gets a stage with
        // b* at or above zero, and a cool page may keep its own tint, no cooler.
        expect(tone[2], 'b* at the stage centre').toBeGreaterThanOrEqual(
          Math.min(0, ground[2]) - 0.1,
        );
      }
      await context.close();
    });
  }
});
