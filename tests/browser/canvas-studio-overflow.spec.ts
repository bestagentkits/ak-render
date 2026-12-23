/** A shadowed frame whose text runs past it: drawn whole, and picked and selected as before. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { board, text } from '../unit/canvas-export-fixtures.js';
import { field, layer, row, test } from './canvas-studio-support.js';

const design = board(
  [
    {
      id: 'card',
      type: 'frame',
      x: 20,
      y: 20,
      width: 160,
      height: 60,
      fills: [{ kind: 'solid', color: '#eef2ff' }],
      shadows: [{ x: 4, y: 4, blur: 6, color: '#00000040' }],
      children: ['words'],
    },
    text('words', 'one two three four five six seven eight nine ten eleven twelve', {
      x: 8,
      y: 8,
      width: 80,
      height: 40,
      textStyle: { fontSize: 20, color: '#000000' },
    }),
  ],
  {},
  { width: 220, height: 300 },
);

test('overflowing text in a shadowed card is drawn, and the layers are still picked', async ({
  page,
  studio,
}) => {
  writeFileSync(join(studio.folder, 'demo.akdesign'), JSON.stringify(design));
  await studio.open(page);
  const card = layer(page, 'card');
  // The shadows are cast over all the text, so no filter cuts any of it.
  const covered = () =>
    card.evaluate((drawn) => {
      const filter = drawn.querySelector('filter') as SVGFilterElement;
      const last = [...drawn.querySelectorAll('text')].at(-1) as SVGTextElement;
      const box = last.getBBox();
      return filter.y.baseVal.value + filter.height.baseVal.value - (box.y + box.height + 8);
    });
  expect(await covered()).toBeGreaterThanOrEqual(0);

  const place = await layer(page, 'words').locator('text').first().boundingBox();
  if (!place) throw new Error('the text is not shown');
  const point = { x: place.x + 4, y: place.y + place.height / 2 };
  await page.mouse.click(point.x, point.y);
  await expect(row(page, 'card')).toHaveAttribute('aria-selected', 'true');
  await page.mouse.dblclick(point.x, point.y);
  await expect(row(page, 'words')).toHaveAttribute('aria-selected', 'true');
  await expect(field(page, 'Width')).toHaveValue('80');

  // A change of the text redraws the card with a region that fits it again.
  await field(page, 'Width').fill('40');
  await field(page, 'Width').press('Enter');
  await expect(field(page, 'Width')).toHaveValue('40');
  expect(await covered()).toBeGreaterThanOrEqual(0);
});
