import { expect, test } from '@playwright/test';
import { browserWorkspace } from './browser-workspace.js';
import { THREE_FIXTURES } from './three-fixtures.js';
import {
  distance,
  mounts,
  pageFor,
  remounted,
  settle,
  tagCanvases,
  tones,
} from './three-theme-helpers.js';

// The page's light/dark toggle must recolour every live 3D widget without a
// reload: after the toggle, each canvas should look like the same widget loaded
// fresh in the new scheme, not like the scheme it mounted in.
const workspace = browserWorkspace('three-theme-sync');
const VIEWPORT = { width: 1024, height: 900 };
// WebGL on CI runners is software-rendered, so one widget rebuild can take
// longer than expect.poll's 5 s default when the runner is busy.
const GL_WAIT_MS = 30_000;

test.describe('3d theme toggle', { tag: '@gl' }, () => {
  for (const name of THREE_FIXTURES) {
    for (const [from, to] of [
      ['light', 'dark'],
      ['dark', 'light'],
    ] as const) {
      test(`${name} recolours when the page theme is toggled ${from} to ${to}`, async ({
        browser,
      }) => {
        const url = pageFor(workspace, name);
        const options = { viewport: VIEWPORT, reducedMotion: 'reduce' as const };
        const fresh = await browser.newContext({ ...options, colorScheme: to });
        const freshPage = await fresh.newPage();
        await freshPage.goto(url);
        await settle(freshPage);
        const target = await tones(freshPage);
        await fresh.close();

        const context = await browser.newContext({ ...options, colorScheme: from });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(url);
        await settle(page);
        const before = await tones(page);
        const live = await mounts(page);

        await page.locator('[data-ak-theme-toggle]').first().click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', to);
        await settle(page);
        const toggled = await tones(page);

        expect(errors).toEqual([]);
        // Remounting replaces widgets one for one: nothing leaks, nothing is lost.
        expect(await mounts(page)).toBe(live);
        for (let i = 0; i < before.length; i += 1) {
          const shift = distance(before[i], target[i]);
          // A widget whose tones do not depend on the scheme has nothing to recolour.
          if (shift < 6) continue;
          expect(
            distance(toggled[i], target[i]),
            `widget ${i} after the toggle is closer to a fresh ${to} load than to ${from}`,
          ).toBeLessThan(shift / 2);
        }
        await context.close();
      });
    }
  }
});

test.describe('3d theme watch', { tag: '@gl' }, () => {
  const NAME = 'network-3d-basic';

  test('follows the system scheme until a theme is stored, then ignores it', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      reducedMotion: 'reduce',
      colorScheme: 'light',
    });
    const page = await context.newPage();
    await page.goto(pageFor(workspace, NAME));
    await settle(page);
    const live = await mounts(page);
    const light = await tones(page);

    // Nothing stored: the system's scheme decides, and the widget follows it.
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /./);
    await tagCanvases(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => remounted(page), { timeout: GL_WAIT_MS }).toBe(live);
    await settle(page);
    expect(await mounts(page)).toBe(live);
    const dark = await tones(page);
    expect(distance(dark[0], light[0])).toBeGreaterThan(6);

    // A stored choice owns the scheme: the system changing again rebuilds nothing.
    await page.locator('[data-ak-theme-toggle]').first().click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await settle(page);
    await tagCanvases(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.emulateMedia({ colorScheme: 'dark' });
    // matchMedia `change` fires on a rendering frame; let two frames pass so a
    // regression that rebuilds on it would show up before the check.
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await page.waitForTimeout(600);
    expect(await remounted(page)).toBe(0);
    expect(await mounts(page)).toBe(live);
    await context.close();
  });

  test('unmountAll stops watching; mountAll installs one watcher however often it runs', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      reducedMotion: 'reduce',
      colorScheme: 'light',
    });
    // Count the theme watchers the runtime installs and removes.
    await context.addInitScript(() => {
      const counts = { observe: 0, disconnect: 0, listen: 0, unlisten: 0 };
      (window as unknown as { akWatch: typeof counts }).akWatch = counts;
      const watched = new WeakSet<MutationObserver>();
      const observe = MutationObserver.prototype.observe;
      MutationObserver.prototype.observe = function (target, options) {
        if (
          target === document.documentElement &&
          options?.attributeFilter?.includes('data-theme')
        ) {
          counts.observe += 1;
          watched.add(this);
        }
        return observe.call(this, target, options);
      };
      const disconnect = MutationObserver.prototype.disconnect;
      MutationObserver.prototype.disconnect = function () {
        if (watched.delete(this)) counts.disconnect += 1;
        return disconnect.call(this);
      };
      const add = MediaQueryList.prototype.addEventListener;
      MediaQueryList.prototype.addEventListener = function (
        this: MediaQueryList,
        ...args: Parameters<MediaQueryList['addEventListener']>
      ) {
        if (args[0] === 'change' && this.media.includes('prefers-color-scheme')) counts.listen += 1;
        return add.apply(this, args);
      } as MediaQueryList['addEventListener'];
      const remove = MediaQueryList.prototype.removeEventListener;
      MediaQueryList.prototype.removeEventListener = function (
        this: MediaQueryList,
        ...args: Parameters<MediaQueryList['removeEventListener']>
      ) {
        if (args[0] === 'change' && this.media.includes('prefers-color-scheme'))
          counts.unlisten += 1;
        return remove.apply(this, args);
      } as MediaQueryList['removeEventListener'];
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(pageFor(workspace, NAME));
    await settle(page);
    const live = await mounts(page);
    type Watch = { observe: number; disconnect: number; listen: number; unlisten: number };
    const watch = () => page.evaluate(() => (window as unknown as { akWatch: Watch }).akWatch);
    const start = await watch();

    // Unmounting everything removes the observer and the media listener it installed.
    await page.evaluate(() =>
      (window as unknown as { akRender3d: { unmountAll(): void } }).akRender3d.unmountAll(),
    );
    const stopped = await watch();
    expect(stopped.disconnect - start.disconnect).toBe(1);
    expect(stopped.unlisten - start.unlisten).toBe(1);
    expect(await mounts(page)).toBe(0);
    // With nothing mounted, a toggle and a system change bring nothing back.
    await page.locator('[data-ak-theme-toggle]').first().click();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(600);
    expect(await mounts(page)).toBe(0);
    expect(await page.locator('canvas.ak-3d-canvas').count()).toBe(0);

    // Mounting twice installs one watcher, and a toggle rebuilds each widget once.
    await page.evaluate(() => {
      const runtime = (window as unknown as { akRender3d: { mountAll(): void } }).akRender3d;
      runtime.mountAll();
      runtime.mountAll();
    });
    await settle(page);
    const again = await watch();
    expect(again.observe - stopped.observe).toBe(1);
    expect(again.listen - stopped.listen).toBe(1);
    expect(await mounts(page)).toBe(live);
    await tagCanvases(page);
    await page.locator('[data-ak-theme-toggle]').first().click();
    await expect.poll(() => remounted(page), { timeout: GL_WAIT_MS }).toBe(live);
    await settle(page);
    expect(await mounts(page)).toBe(live);
    expect(await page.locator('canvas.ak-3d-canvas').count()).toBe(live);
    expect(errors).toEqual([]);
    await context.close();
  });
});
