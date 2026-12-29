import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { compile } from '../../src/index.js';
import { presetNames } from '../../src/theme/presets.js';
import { browserWorkspace } from './browser-workspace.js';

// Every light 3D stage (the shared one behind scene-3d and model-3d, and each
// widget's own stage with its accent glow) must sit in the page's own light,
// not as a cool grey slab on a warm page. At the stage centre, in light themes,
// the colour stays within ΔE 6 of the page background and is never cooler than
// the page: b* ≥ min(0, page b*) − 0.1, for every preset. In dark schemes each
// widget's accent glow stays behind its subject, so the stage centre is lighter
// than its top-left corner (terrain, lit from the top: than its left edge).
// Measured on the painted stage with its drawing hidden, so the test reads the
// stylesheet, not WebGL.
const workspace = browserWorkspace('three-stage-tone');
const fixtureDir = fileURLToPath(new URL('../../fixtures/3d/', import.meta.url));

const SHARED = `blocks:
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

// Each widget's own stage, from its gallery fixture. Neon text keeps its night
// stage in both schemes (the glow needs it), so it is not measured.
const WIDGETS = [
  'network-3d-basic',
  'globe-3d-routes',
  'morph-3d-shapes',
  'timeline-3d-space',
  'terrain-3d-alpine',
  'product-3d-speaker',
  'text-3d-materials',
];

const GLOWING = [
  'network-3d-basic',
  'globe-3d-routes',
  'morph-3d-shapes',
  'timeline-3d-space',
  'terrain-3d-alpine',
];

/** The page's light stages: every stage except a night-only material's. */
const STAGES = '.ak-3d:not([data-material="neon"]) .ak-3d-stage';

function spec(source: string, preset: string): string {
  const body =
    source === 'shared'
      ? `meta:\n  title: Stage tone\n${SHARED}`
      : readFileSync(`${fixtureDir}${source}.yaml`, 'utf8').replace(/^version: 1\n/, '');
  return `version: 1\ntheme:\n  preset: ${preset}\n${body}`;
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

/** A stage's centre pixel, and pixels just inside its top-left corner and its left edge. */
interface StagePixels {
  centre: number[];
  corner: number[];
  edge: number[];
}

/**
 * RGB of the screen around (x, y): one pixel, or the mean of a `span` square.
 * Chromium dithers gradients, so one pixel of a flat-looking stage can sit a
 * whole channel step off the colour painted there.
 */
async function pixel(page: Page, x: number, y: number, span = 1): Promise<number[]> {
  const shot = await page.screenshot({
    clip: { x: x - 1, y: y - 1, width: span + 3, height: span + 3 },
  });
  return page.evaluate(
    async ({ png, span }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d') as CanvasRenderingContext2D;
      context.drawImage(image, 0, 0);
      const data = context.getImageData(1, 1, span, span).data;
      return [0, 1, 2].map((channel) => {
        let sum = 0;
        for (let at = channel; at < data.length; at += 4) sum += data[at] ?? 0;
        return sum / (span * span);
      });
    },
    { png: shot.toString('base64'), span },
  );
}

/** RGB of the page background and of each stage's centre and corner pixels. */
async function measure(page: Page): Promise<{ page: number[]; stages: StagePixels[] }> {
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
  const stages: StagePixels[] = [];
  for (const stage of await page.locator(STAGES).all()) {
    await stage.scrollIntoViewIfNeeded();
    const box = await stage.boundingBox();
    if (!box) continue;
    const centre = await pixel(page, box.x + box.width / 2 - 4, box.y + box.height / 2 - 4, 8);
    // Clear of the rounded border, inside the stage's own paint.
    const corner = await pixel(page, box.x + 12, box.y + 12);
    const edge = await pixel(page, box.x + 12, box.y + box.height / 2 - 1);
    stages.push({ centre, corner, edge });
  }
  return { page: pagePixel, stages };
}

async function open(
  browser: Browser,
  source: string,
  preset: string,
  colorScheme: 'light' | 'dark',
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 800 },
    colorScheme,
    deviceScaleFactor: 1,
    javaScriptEnabled: false,
  });
  const page = await context.newPage();
  const html = compile(spec(source, preset), {
    source: `stage-${source}-${preset}`,
    modelResolver: createModelResolver(fixtureDir),
  }).html;
  await page.goto(`file://${workspace.write(`stage-${source}-${preset}-${colorScheme}`, html)}`);
  return { context, page };
}

test.describe('3d stage tone', () => {
  for (const source of ['shared', ...WIDGETS])
    for (const preset of presetNames()) {
      test(`${source} ${preset}: the light stage centre sits in the page's warmth`, async ({
        browser,
      }) => {
        const { context, page } = await open(browser, source, preset, 'light');
        const { page: background, stages } = await measure(page);
        const ground = lab(background);
        expect(stages.length).toBeGreaterThan(0);
        for (const { centre } of stages) {
          const tone = lab(centre);
          test.info().annotations.push({
            type: 'stage',
            description: `${source} ${preset} ΔE ${deltaE(tone, ground).toFixed(2)} b* ${tone[2].toFixed(2)} (page b* ${ground[2].toFixed(2)})`,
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

  // Widgets that draw an accent glow behind their subject on the night stage.
  for (const source of GLOWING)
    for (const preset of presetNames()) {
      test(`${source} ${preset}: the dark stage keeps its accent glow behind the subject`, async ({
        browser,
      }) => {
        const { context, page } = await open(browser, source, preset, 'dark');
        const { stages } = await measure(page);
        expect(stages.length).toBeGreaterThan(0);
        for (const { centre, corner, edge } of stages) {
          const [centreL] = lab(centre);
          // Terrain's night sky is lit from the top, so its glow is measured
          // against the left edge on the centre's row.
          const [cornerL] = lab(source === 'terrain-3d-alpine' ? edge : corner);
          test.info().annotations.push({
            type: 'stage',
            description: `${source} ${preset} dark L* centre ${centreL.toFixed(2)} corner ${cornerL.toFixed(2)}`,
          });
          expect(
            centreL,
            'L* at the stage centre over the top-left corner (terrain: left edge)',
          ).toBeGreaterThan(cornerL);
        }
        await context.close();
      });
    }
});
