/** Moving, resizing, turning and flipping by number, pointer and keys, at any zoom and density. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { field, layer, ready, row, state, test } from './canvas-studio-support.js';

const FIELDS = ['X', 'Y', 'Width', 'Height', 'Rotation°'] as const;

const values = (page: Page) =>
  Promise.all(FIELDS.map((label) => field(page, label).inputValue())).then((v) => v.map(Number));

const set = async (page: Page, label: string, value: number) => {
  await field(page, label).fill(String(value));
  await field(page, label).press('Enter');
  await expect(field(page, label)).toHaveValue(String(value));
};

const centre = async (page: Page, selector: string) => {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`not shown: ${selector}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Drag by a distance in canvas units, without snapping. */
const drag = async (page: Page, from: { x: number; y: number }, dx: number, dy: number) => {
  await page.mouse.move(from.x, from.y);
  await page.keyboard.down('Control');
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Control');
};

for (const density of [1, 2]) {
  test.describe(`device scale ${density}`, () => {
    test.use({ deviceScaleFactor: density, viewport: { width: 1440, height: 900 } });

    for (const zoom of [0.25, 1, 4]) {
      test(`numbers stay exact at zoom ${zoom}`, async ({ page, studio }) => {
        await studio.open(page);
        await row(page, 'title').click();
        await page.locator('[data-action="zoomSelection"]').click();
        await page.locator('.stage').focus();
        await page.keyboard.press('1');
        // Zoom about the bottom right corner, which then stays in view.
        const corner = await centre(page, '.stage [data-handle="se"]');
        // A wheel event with exact deltas: the driver scales its own by the device density.
        await page
          .locator('.stage')
          .evaluate(
            (stage, wheel) =>
              stage.dispatchEvent(
                new WheelEvent('wheel', { ...wheel, ctrlKey: true, cancelable: true }),
              ),
            { clientX: corner.x, clientY: corner.y, deltaY: -200 * Math.log(zoom) },
          );
        await expect(page.locator('.zoom')).toHaveText(`${zoom * 100}%`);
        expect(await values(page)).toEqual([40, 510, 300, 40, 0]);

        const se = await centre(page, '.stage [data-handle="se"]');
        const inside = { x: se.x - 90 * zoom, y: se.y - 20 * zoom };
        await drag(page, inside, 30 * zoom, -20 * zoom);
        expect(await values(page)).toEqual([70, 490, 300, 40, 0]);

        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Shift+ArrowDown');
        expect(await values(page)).toEqual([71, 500, 300, 40, 0]);

        await drag(page, await centre(page, '.stage [data-handle="se"]'), 20 * zoom, 12 * zoom);
        expect(await values(page)).toEqual([71, 500, 320, 52, 0]);

        await set(page, 'X', -50.5);
        await set(page, 'Y', -12);
        await set(page, 'Width', 77);
        await set(page, 'Height', 33.25);
        await set(page, 'Rotation°', 90);
        await page.getByRole('button', { name: 'Flip vertical' }).click();
        const before = await values(page);
        expect(before).toEqual([-50.5, -12, 77, 33.25, 90]);
        await page.keyboard.press('Control+s');
        await expect(state(page)).toHaveText('Saved');
        const node = JSON.parse(readFileSync(join(studio.folder, 'demo.akdesign'), 'utf8')).nodes
          .title;
        expect(node).toMatchObject({
          x: -50.5,
          y: -12,
          width: 77,
          height: 33.25,
          rotation: 90,
          flipY: true,
        });

        await page.reload();
        await ready(page);
        await row(page, 'title').click();
        expect(await values(page)).toEqual(before);
        await expect(page.getByRole('button', { name: 'Flip vertical' })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
      });
    }
  });
}

test('the rotate knob turns a layer, in steps of 15 degrees with shift', async ({
  page,
  studio,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await studio.open(page);
  await row(page, 'title').click();
  const knob = await centre(page, '.stage [data-handle="rotate"]');
  const nw = await centre(page, '.stage [data-handle="nw"]');
  const se = await centre(page, '.stage [data-handle="se"]');
  const middle = { x: (nw.x + se.x) / 2, y: (nw.y + se.y) / 2 };
  const radius = middle.y - knob.y;
  await page.mouse.move(knob.x, knob.y);
  await page.mouse.down();
  await page.keyboard.down('Shift');
  const angle = (52 * Math.PI) / 180;
  await page.mouse.move(middle.x + radius * Math.sin(angle), middle.y - radius * Math.cos(angle), {
    steps: 4,
  });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(field(page, 'Rotation°')).toHaveValue('45');
});
