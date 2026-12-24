/** Menus, focus, first run, plain errors, drawers, hit areas and touch. */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { field, row, type Studio, state, test } from './canvas-studio-support.js';

const read = (studio: Studio, name = 'demo.akdesign') =>
  readFileSync(join(studio.folder, name), 'utf8');
const action = (page: Page, name: string) => page.locator(`[data-action="${name}"]`);
const focused = (page: Page) =>
  page.evaluate(
    () =>
      (document.activeElement as HTMLElement | null)?.dataset.action ??
      document.activeElement?.getAttribute('data-id') ??
      document.activeElement?.tagName,
  );

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test('moving through a menu changes nothing until an item is chosen', async ({ page, studio }) => {
  await studio.open(page);
  const before = read(studio);
  const add = action(page, 'add');
  await add.focus();
  await page.keyboard.press('ArrowDown');
  await expect(add).toHaveAttribute('aria-expanded', 'true');
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(page.locator('.menu:visible')).toHaveCount(0);
  expect(await focused(page)).toBe('add');
  await expect(state(page)).toHaveText('Saved');
  expect(read(studio)).toBe(before);
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(state(page)).toHaveText('Unsaved changes');
});

test('focus stays somewhere useful after deleting and after a dialog', async ({ page, studio }) => {
  await studio.open(page);
  await row(page, 'title').click();
  await row(page, 'title').focus();
  await page.keyboard.press('Delete');
  await expect(row(page, 'title')).toHaveCount(0);
  await expect(page.locator('.tree [tabindex="0"]')).toBeFocused();
  await action(page, 'file').click();
  await page.locator('.menu [data-action=newFile]').click();
  await page.locator('dialog.ask').getByRole('button', { name: 'Cancel' }).click();
  await expect(action(page, 'file')).toBeFocused();
});

test('every tool is named, says its key on focus and is disabled when it cannot act', async ({
  page,
  studio,
}) => {
  await studio.open(page);
  const hand = action(page, 'hand');
  await hand.focus();
  await expect(page.getByRole('tooltip', { name: /\(H\)/u })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip', { name: /\(H\)/u })).toBeHidden();
  await page.locator('.stage').focus();
  await page.keyboard.press('h');
  await expect(hand).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('v');
  await expect(action(page, 'select')).toHaveAttribute('aria-pressed', 'true');
  await expect(action(page, 'undo')).toBeDisabled();
  await row(page, 'title').click();
  await expect(page.getByRole('group', { name: 'Distribute' }).locator('button')).toHaveCount(2);
  await expect(action(page, 'distributeH')).toBeDisabled();
  await expect(action(page, 'alignLeft')).toBeEnabled();
});

test('an empty folder offers a new design, and an empty design its first artboard', async ({
  page,
  studio,
}) => {
  rmSync(join(studio.folder, 'demo.akdesign'));
  await studio.open(page);
  await expect(action(page, 'save')).toBeDisabled();
  await expect(action(page, 'add')).toBeDisabled();
  await page.locator('.start').getByRole('button', { name: 'New design' }).click();
  await page.locator('dialog.ask').getByRole('textbox').fill('first');
  await page.locator('dialog.ask button[type=submit]').click();
  await expect(page.locator('.start')).toContainText('Add artboard');
  await page.locator('.start [data-preset]').first().click();
  await expect(page.locator('.start')).toBeHidden();
  await expect(page.locator('.tree [role=treeitem]')).toHaveCount(1);
});

test('a file that cannot be opened is named, and the open one stays chosen', async ({
  page,
  studio,
}) => {
  writeFileSync(join(studio.folder, 'zz.akdesign'), '{ half');
  await studio.open(page);
  await action(page, 'file').click();
  await page.locator('.menu [data-action="zz.akdesign"]').click();
  const notice = page.locator('.notice.bad');
  await expect(notice).toContainText('zz.akdesign cannot be opened');
  await expect(notice.locator('details')).not.toHaveAttribute('open', '');
  await expect(notice.locator('summary')).toHaveText('Details');
  await expect(notice.locator('code')).toContainText('DESIGN_');
  await expect(action(page, 'file')).toHaveAttribute('data-value', 'demo.akdesign');
  await expect(row(page, 'title')).toBeVisible();
});

test('a lock says which layer refused, and the message leaves with the next step', async ({
  page,
  studio,
}) => {
  await studio.open(page);
  await row(page, 'locked').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.notices')).toContainText('“Locked” is locked.');
  await row(page, 'title').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.notices')).not.toContainText('is locked');
});

test('the save state and the selection are said once', async ({ page, studio }) => {
  await studio.open(page);
  await page.evaluate(() => {
    const said = document.querySelector('p.sr[role=status]') as HTMLElement;
    (window as unknown as { heard: string[] }).heard = [];
    new MutationObserver(() =>
      (window as unknown as { heard: string[] }).heard.push(said.textContent ?? ''),
    ).observe(said, { childList: true, characterData: true, subtree: true });
  });
  await row(page, 'title').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(state(page)).toHaveText('Unsaved changes');
  const heard = await page.evaluate(() => (window as unknown as { heard: string[] }).heard);
  expect(new Set(heard).size).toBe(heard.length);
  await expect(page.locator('.stage')).toHaveAccessibleDescription(/V/u);
});

for (const [width, rows] of [
  [390, 2],
  [768, 2],
  [1024, 1],
  [1440, 1],
] as const)
  test(`at ${width} wide the toolbar takes at most ${rows} rows in both languages`, async ({
    page,
    studio,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await studio.open(page);
    for (const language of ['en', 'vi']) {
      await action(page, 'language').click();
      await page.locator(`.menu [data-action="${language}"]`).click();
      const tops = await page
        .locator('.toolbar button:visible')
        .evaluateAll((all) =>
          all.map((b) => Math.round(b.getBoundingClientRect().y / 10)).sort((a, b) => a - b),
        );
      const lines = tops.filter((y, i) => i === 0 || y - (tops[i - 1] as number) > 1).length;
      expect(lines, language).toBeLessThanOrEqual(rows);
      const small = await page.locator('.toolbar button:visible, .row .mini:visible').evaluateAll(
        (all) =>
          all.filter((b) => {
            const box = b.getBoundingClientRect();
            return box.width < 24 || box.height < 24;
          }).length,
      );
      expect(small).toBe(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
  });

test('a drawer has a close button and closes on Escape, giving focus back', async ({
  page,
  studio,
}) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await studio.open(page);
  const toggle = action(page, 'showLayers');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.locator('.panel.left').getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.panel.left')).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.panel.left')).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
});

test('resize handles answer well outside what is drawn', async ({ page, studio }) => {
  await studio.open(page);
  await row(page, 'title').click();
  await page.locator('[data-action=zoomSelection]').click();
  const handle = page.locator('.stage .handle.e:not(.hit)');
  const box = (await handle.boundingBox()) as { x: number; y: number; width: number };
  const before = Number(await field(page, 'Width').inputValue());
  const y = box.y + box.width / 2;
  // Thirteen pixels from the middle of the handle, outward.
  await page.mouse.move(box.x + box.width / 2 + 13, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, y, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await field(page, 'Width').inputValue()))
    .toBeGreaterThan(before);
});

test.describe('by touch', () => {
  test.use({ hasTouch: true });

  test('the toolbar stays compact on narrow windows', async ({ page, studio }) => {
    await studio.open(page);
    for (const [width, rows] of [
      [768, 1],
      [320, 2],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      const tops = await page
        .locator('.toolbar button:visible')
        .evaluateAll((all) => all.map((b) => b.getBoundingClientRect().top));
      expect(
        new Set(tops.map((top) => Math.round(top / 20))).size,
        `${width}px`,
      ).toBeLessThanOrEqual(rows);
    }
  });

  test('two fingers zoom and pan without moving a layer', async ({ page, studio }) => {
    await studio.open(page);
    const before = read(studio);
    const zoom = page.locator('.toolbar .zoom');
    const was = await zoom.textContent();
    const stage = (await page.locator('.stage').boundingBox()) as { x: number; y: number };
    const touch = await page.context().newCDPSession(page);
    const fingers = (type: string, ...points: Array<[number, number]>) =>
      touch.send('Input.dispatchTouchEvent', {
        type: type as 'touchStart',
        touchPoints: points.map(([x, y], id) => ({ x: stage.x + x, y: stage.y + y, id })),
      });
    await fingers('touchStart', [300, 300]);
    await fingers('touchStart', [300, 300], [400, 300]);
    for (let step = 1; step <= 5; step += 1)
      await fingers('touchMove', [300 - step * 20, 300], [400 + step * 20, 300]);
    await fingers('touchEnd');
    await expect(zoom).not.toHaveText(was ?? '');
    await expect(state(page)).toHaveText('Saved');
    expect(read(studio)).toBe(before);
  });
});

test('forced colours still mark what is selected and pressed', async ({ page, studio }) => {
  await studio.open(page);
  await page.emulateMedia({ forcedColors: 'active' });
  await row(page, 'title').click();
  const paint = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(await paint('.tree [aria-selected=true]')).not.toBe(
    await paint('.tree [aria-selected=false]'),
  );
  expect(await paint('[data-action=select]')).not.toBe(await paint('[data-action=hand]'));
});

test('a commit keeps every row and drawn layer it did not change', async ({ page, studio }) => {
  await studio.open(page);
  await row(page, 'title').click();
  const drawn = () => page.locator('.stage .world').evaluate((world) => world.innerHTML);
  await page.evaluate(() => {
    const kept = [...document.querySelectorAll('.tree [data-id], .world [data-key]')];
    Object.assign(window, { kept });
  });
  const before = await page.locator('.tree [data-id], .stage .world [data-key]').count();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  const replaced = await page.evaluate(
    () => (window as unknown as { kept: Element[] }).kept.filter((el) => !el.isConnected).length,
  );
  expect(before).toBeGreaterThan(5);
  expect(replaced).toBe(0);
  // What was patched in place is what a fresh drawing of the same file shows.
  const patched = await drawn();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(state(page)).toHaveText('Saved');
  await page.reload();
  await expect(page.locator('body[data-ready=true]')).toBeAttached();
  expect(await drawn()).toBe(patched);
});

test('a name that asks for a missing folder says so, and what to do', async ({ page, studio }) => {
  await studio.open(page);
  for (const [item, submit] of [
    ['newFile', 'Create'],
    ['saveAs', 'Save'],
  ] as const) {
    await action(page, 'file').click();
    await page.locator(`.menu [data-action=${item}]`).click();
    const dialog = page.locator('dialog.ask');
    await dialog.getByRole('textbox').fill('missing/one');
    await dialog.getByRole('button', { name: submit }).click();
    await expect(dialog.getByRole('alert')).toContainText(
      'does not exist. Use a name without “/”, or make the folder first.',
    );
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  }
});

for (const width of [320, 390])
  test(`at ${width} wide every menu and tooltip stays inside the window`, async ({
    page,
    studio,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await studio.open(page);
    const inside = async (selector: string, what: string) => {
      const box = (await page.locator(selector).boundingBox()) as { x: number; width: number };
      expect.soft(box.x, `${what}, left`).toBeGreaterThanOrEqual(3.9);
      expect.soft(box.x + box.width, `${what}, right`).toBeLessThanOrEqual(width - 3.9);
    };
    for (const language of ['en', 'vi']) {
      await action(page, 'language').click();
      await page.locator(`.menu [data-action="${language}"]`).click();
      const controls = page.locator('.tool > button:visible');
      const names = await controls.evaluateAll((all) =>
        all.map((one) => (one as HTMLElement).dataset.action ?? ''),
      );
      expect(names.length).toBeGreaterThan(5);
      for (const name of names) {
        const control = page.locator(`.tool > button[data-action="${name}"]:visible`).first();
        await control.hover();
        const tip = await control.getAttribute('aria-describedby');
        await inside(`#${tip}`, `${language} tooltip ${name}`);
        if ((await control.getAttribute('aria-haspopup')) !== 'menu') continue;
        if (await control.isDisabled()) continue;
        await control.click();
        await inside('.menu:visible', `${language} menu ${name}`);
        await page.keyboard.press('Escape');
      }
      await page.mouse.move(width / 2, 790);
    }
  });

test('the order and grouping buttons say their keys', async ({ page, studio }) => {
  await studio.open(page);
  await row(page, 'title').click();
  for (const [name, keys] of [
    ['toFront', 'Shift+]'],
    ['forward', ']'],
    ['backward', '['],
    ['toBack', 'Shift+['],
  ] as const) {
    await expect(page.locator(`.inspector [data-action=${name}]`)).toHaveAttribute(
      'aria-keyshortcuts',
      keys,
    );
  }
  for (const [name, keys] of [
    ['Group', 'Control+G'],
    ['Ungroup', 'Control+Shift+G'],
    ['Duplicate', 'Control+D'],
  ] as const) {
    const control = page.locator('.inspector').getByRole('button', { name, exact: true });
    await expect(control).toHaveAttribute('aria-keyshortcuts', keys);
    await expect(control).toHaveAccessibleDescription(new RegExp(name));
  }
});

test('Escape closes an open drawer from anywhere', async ({ page, studio }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await studio.open(page);
  for (const name of ['showLayers', 'showProperties']) {
    const toggle = action(page, name);
    await toggle.click();
    await page.locator('.stage').focus();
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
  }
});

test('both dialogs are named by a heading, and the tree takes several', async ({
  page,
  studio,
}) => {
  // No browser storage, so that leaving unsaved work has to ask.
  await page.addInitScript("Object.defineProperty(window, 'indexedDB', { value: undefined });");
  await studio.open(page);
  await expect(page.locator('.tree')).toHaveAttribute('aria-multiselectable', 'true');
  await action(page, 'file').click();
  await page.locator('.menu [data-action=newFile]').click();
  await expect(page.getByRole('dialog', { name: 'New design' })).toBeVisible();
  await expect(page.locator('dialog.ask').getByRole('heading')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.lose')).toBeHidden();
  await row(page, 'title').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await action(page, 'file').click();
  await page.locator('.menu [data-action=newFile]').click();
  const losing = page.locator('dialog.lose');
  await expect(losing).toHaveAccessibleName('Unsaved changes');
  await expect(losing.getByRole('heading')).toBeVisible();
  await losing.getByRole('button', { name: 'Cancel' }).click();
});

test('the page keeps a level-one heading where the toolbar has no room to show it', async ({
  page,
  studio,
}) => {
  await studio.open(page);
  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  }
});
