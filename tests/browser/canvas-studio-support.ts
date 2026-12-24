import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';
import type { StudioIo } from '../../src/canvas/studio/studio-files.js';
import { nodeIo } from '../../src/canvas/studio/studio-files.js';
import { type CanvasStudio, startCanvasStudio } from '../../src/canvas/studio/studio-server.js';

export const FIXTURE = fileURLToPath(
  new URL('../../fixtures/canvas/studio/demo.akdesign', import.meta.url),
);

export interface Studio {
  folder: string;
  server: CanvasStudio;
  /** Set to make the next writes fail, as a full disk would. */
  disk: { fail: boolean };
  /** Requests the page made to anything but the Studio. */
  foreign: string[];
  errors: string[];
  open(page: Page): Promise<void>;
}

export const test = base.extend<{ studio: Studio }>({
  studio: async ({ page }, use) => {
    const folder = mkdtempSync(join(tmpdir(), 'ak-canvas-studio-'));
    copyFileSync(FIXTURE, join(folder, 'demo.akdesign'));
    const disk = { fail: false };
    const io: StudioIo = {
      replace(file, text, check) {
        if (disk.fail) throw new Error('disk full');
        nodeIo.replace(file, text, check);
      },
      create(file, text) {
        if (disk.fail) throw new Error('disk full');
        nodeIo.create(file, text);
      },
    };
    const server = await startCanvasStudio({ root: folder, io });
    const foreign: string[] = [];
    const errors: string[] = [];
    const origin = `http://127.0.0.1:${server.port}`;
    await use({
      folder,
      server,
      disk,
      foreign,
      errors,
      async open(target) {
        target.on('request', (request) => {
          const url = request.url();
          if (!url.startsWith(origin) && !url.startsWith('data:')) foreign.push(url);
        });
        target.on('pageerror', (error) => errors.push(error.message));
        // A refused save is an expected HTTP answer, which Chromium also logs.
        target.on('console', (message) => {
          if (message.type() === 'error' && !message.text().startsWith('Failed to load resource'))
            errors.push(message.text());
        });
        await target.goto(server.url);
        await ready(target);
      },
    });
    await page.close();
    await server.close();
    rmSync(folder, { recursive: true, force: true });
    expect(foreign).toEqual([]);
    expect(errors).toEqual([]);
  },
});

export const ready = (page: Page) => expect(page.locator('body[data-ready=true]')).toBeAttached();

/** The row of a layer in the layers panel. */
export const row = (page: Page, id: string) => page.locator(`.tree [data-id="${id}"]`);
/** The drawn layer on the canvas. */
export const layer = (page: Page, id: string) => page.locator(`.stage .world [data-key="${id}"]`);
export const field = (page: Page, label: string) =>
  page.locator(`.inspector [data-field="${label}"]`);
export const state = (page: Page) => page.locator('.status .state');

const holding = async (page: Page, url: string, fail: boolean) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(url, async (route) => {
    await held;
    await (fail ? route.abort() : route.continue());
  });
  return release;
};
/** Hold a request until released. */
export const holdRequest = (page: Page, url: string) => holding(page, url, false);
/** Hold a request, and let it fail when released. */
export const holdFailure = (page: Page, url: string) => holding(page, url, true);
