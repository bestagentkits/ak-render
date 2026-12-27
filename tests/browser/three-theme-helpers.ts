import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { createPointCloudResolver } from '../../src/assets/point-cloud-assets.js';
import { compile } from '../../src/index.js';
import type { BrowserWorkspace } from './browser-workspace.js';

// Shared by the specs that check how live 3D widgets follow the page's theme.
const fixtureDir = fileURLToPath(new URL('../../fixtures/3d/', import.meta.url));
const LIVE = ['ready', 'frozen'];

/** Compiles `fixtures/3d/<name>.yaml` into the workspace and returns its file URL. */
export function pageFor(workspace: BrowserWorkspace, name: string): string {
  const spec = readFileSync(join(fixtureDir, `${name}.yaml`), 'utf8');
  const html = compile(spec, {
    source: name,
    modelResolver: createModelResolver(fixtureDir),
    pointCloudResolver: createPointCloudResolver(fixtureDir),
  }).html;
  return `file://${workspace.write(name, html)}`;
}

/** Waits until every widget on the page is live, then lets a model or font paint its first frame. */
export async function settle(page: Page): Promise<void> {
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
  await page.waitForTimeout(400);
}

/** Mean RGB of the painted pixels of each widget's live canvas. */
export async function tones(page: Page): Promise<number[][]> {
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

export function distance(a: number[] = [], b: number[] = []): number {
  if (a.length !== 3 || b.length !== 3) return 0;
  return Math.hypot(
    (a[0] ?? 0) - (b[0] ?? 0),
    (a[1] ?? 0) - (b[1] ?? 0),
    (a[2] ?? 0) - (b[2] ?? 0),
  );
}

interface Runtime3d {
  akRender3d: { stats(): { mounts: number }; mountAll(): void; unmountAll(): void };
}

/** How many widgets the 3D runtime has live. */
export function mounts(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as Runtime3d).akRender3d.stats().mounts);
}

/** Tags every live canvas, so a later `remounted` call can tell a rebuilt widget from a kept one. */
export function tagCanvases(page: Page): Promise<void> {
  return page.evaluate(() => {
    for (const canvas of document.querySelectorAll('canvas.ak-3d-canvas'))
      (canvas as HTMLCanvasElement & { akTag?: boolean }).akTag = true;
  });
}

/** How many widgets have a canvas that was not there at the last `tagCanvases`. */
export function remounted(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      [...document.querySelectorAll('[data-ak-3d]')].filter((el) => {
        const canvas = el.querySelector('canvas.ak-3d-canvas') as
          | (HTMLCanvasElement & { akTag?: boolean })
          | null;
        return canvas && !canvas.akTag;
      }).length,
  );
}

/** A changed theme must replace every tagged canvas and keep the same live widgets. */
export async function expectRemount(page: Page, live: number): Promise<void> {
  expect(live).toBeGreaterThan(0);
  // The theme attribute changes before software WebGL has finished rebuilding.
  // Use the theme watch's 30 s budget for new canvases, then check the painted frame.
  await expect.poll(() => remounted(page), { timeout: 30_000 }).toBe(live);
  await settle(page);
  expect(await mounts(page)).toBe(live);
  expect(await page.locator('canvas.ak-3d-canvas').count()).toBe(live);
}
