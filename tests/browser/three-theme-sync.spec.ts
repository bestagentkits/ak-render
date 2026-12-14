import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { createPointCloudResolver } from '../../src/assets/point-cloud-assets.js';
import { compile } from '../../src/index.js';
import { browserWorkspace } from './browser-workspace.js';
import { THREE_FIXTURES } from './three-fixtures.js';

// The page's light/dark toggle must recolour every live 3D widget without a
// reload: after the toggle, each canvas should look like the same widget loaded
// fresh in the new scheme, not like the scheme it mounted in.
const fixtureDir = fileURLToPath(new URL('../../fixtures/3d/', import.meta.url));
const workspace = browserWorkspace('three-theme-sync');
const LIVE = ['ready', 'frozen'];

function pageFor(name: string): string {
  const spec = readFileSync(join(fixtureDir, `${name}.yaml`), 'utf8');
  const html = compile(spec, {
    source: name,
    modelResolver: createModelResolver(fixtureDir),
    pointCloudResolver: createPointCloudResolver(fixtureDir),
  }).html;
  return `file://${workspace.write(name, html)}`;
}

async function settle(page: Page): Promise<void> {
  await page.waitForFunction(
    (live: string[]) => {
      const els = [...document.querySelectorAll('[data-ak-3d]')];
      return (
        els.length > 0 &&
        els.every((el) => live.includes(el.getAttribute('data-ak-3d-state') ?? ''))
      );
    },
    LIVE,
    { timeout: 90_000 },
  );
  // Let a model or font finish its first full frame.
  await page.waitForTimeout(400);
}

/** Mean RGB of the painted pixels of each widget's live canvas. */
async function tones(page: Page): Promise<number[][]> {
  return page.locator('[data-ak-3d]').evaluateAll((els) =>
    els.map((el) => {
      const canvas = el.querySelector('canvas.ak-3d-canvas') as HTMLCanvasElement | null;
      if (!canvas) return [];
      const copy = document.createElement('canvas');
      copy.width = 160;
      copy.height = Math.max(1, Math.round((160 * canvas.height) / canvas.width));
      const context = copy.getContext('2d') as CanvasRenderingContext2D;
      context.drawImage(canvas, 0, 0, copy.width, copy.height);
      const data = context.getImageData(0, 0, copy.width, copy.height).data;
      const sum = [0, 0, 0];
      let painted = 0;
      for (let i = 0; i < data.length; i += 4) {
        const alpha = (data[i + 3] ?? 0) / 255;
        if (alpha < 0.5) continue;
        painted += 1;
        for (let c = 0; c < 3; c += 1) sum[c] = (sum[c] ?? 0) + (data[i + c] ?? 0) / alpha;
      }
      return painted ? sum.map((value) => value / painted) : [];
    }),
  );
}

function distance(a: number[] = [], b: number[] = []): number {
  if (a.length !== 3 || b.length !== 3) return 0;
  return Math.hypot(
    (a[0] ?? 0) - (b[0] ?? 0),
    (a[1] ?? 0) - (b[1] ?? 0),
    (a[2] ?? 0) - (b[2] ?? 0),
  );
}

test.describe('3d theme toggle', { tag: '@gl' }, () => {
  for (const name of THREE_FIXTURES) {
    test(`${name} recolours when the page theme is toggled`, async ({ browser }) => {
      const url = pageFor(name);
      const options = {
        viewport: { width: 1024, height: 900 },
        colorScheme: 'light' as const,
        reducedMotion: 'reduce' as const,
      };
      const fresh = await browser.newContext({ ...options, colorScheme: 'dark' });
      const darkPage = await fresh.newPage();
      await darkPage.goto(url);
      await settle(darkPage);
      const dark = await tones(darkPage);
      await fresh.close();

      const context = await browser.newContext(options);
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(url);
      await settle(page);
      const light = await tones(page);
      const mounts = await page.evaluate(
        () =>
          (window as unknown as { akRender3d: { stats(): { mounts: number } } }).akRender3d.stats()
            .mounts,
      );

      await page.locator('[data-ak-theme-toggle]').first().click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await settle(page);
      const toggled = await tones(page);

      expect(errors).toEqual([]);
      // Remounting replaces widgets one for one: nothing leaks, nothing is lost.
      expect(
        await page.evaluate(
          () =>
            (
              window as unknown as { akRender3d: { stats(): { mounts: number } } }
            ).akRender3d.stats().mounts,
        ),
      ).toBe(mounts);
      for (let i = 0; i < light.length; i += 1) {
        const shift = distance(light[i], dark[i]);
        // A widget whose tones do not depend on the scheme has nothing to recolour.
        if (shift < 6) continue;
        expect(
          distance(toggled[i], dark[i]),
          `widget ${i} after the toggle is closer to a fresh dark load than to light`,
        ).toBeLessThan(shift / 2);
      }
      await context.close();
    });
  }
});
