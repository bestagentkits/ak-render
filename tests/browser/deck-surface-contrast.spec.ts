/**
 * Every word a deck draws reads against what is painted behind it: all block
 * types, deck objects and shape fills, on every slide background, in every
 * theme and both schemes. `DECK_FIT_CORPUS=full` puts every block type on every
 * background; the default gives each background a share of them.
 */

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { createPointCloudResolver } from '../../src/assets/point-cloud-assets.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { COLOR_ROLES } from '../../src/deck/types.js';
import { type Faint, faintText } from '../helpers/deck-contrast.js';
import { slidesOfBlocks, slidesOfObjects } from '../helpers/deck-surfaces.js';
import { THEMES } from '../helpers/deck-sweep.js';

const full = process.env.DECK_FIT_CORPUS === 'full';

test.use({ viewport: { width: 1360, height: 820 }, javaScriptEnabled: false });

for (const [index, theme] of THEMES.entries()) {
  test(`every word reads on its surface: ${theme}`, async ({ page }) => {
    test.setTimeout(900_000);
    const slides = COLOR_ROLES.flatMap((background, at) => [
      ...slidesOfObjects(background),
      ...slidesOfBlocks(background, full ? undefined : (at + index) % COLOR_ROLES.length),
    ]);
    const found: (Faint & { scheme: string })[] = [];
    // A deck holds a hundred slides at most.
    for (let from = 0; from < slides.length; from += 90) {
      const part = slides.slice(from, from + 90);
      const file = test.info().outputPath(`contrast-${from}.html`);
      const result = compileDeck(
        { kind: 'deck', version: 1, meta: { title: 'Contrast' }, theme, slides: part },
        {
          allowOverflow: true,
          modelResolver: createModelResolver('fixtures/3d'),
          pointCloudResolver: createPointCloudResolver('fixtures/3d'),
        },
      );
      writeFileSync(file, result.html);
      await page.goto(pathToFileURL(file).href);
      await page.evaluate(() => document.fonts.ready);
      // The stage, and the column a phone reads; no motion, so no half-faded ink.
      for (const [width, height] of [
        [1360, 820],
        [390, 800],
      ] as const) {
        await page.setViewportSize({ width, height });
        for (const scheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
          const { faint, read } = await page.evaluate(faintText);
          expect(read).toBeGreaterThan(part.length);
          found.push(...faint.map((f) => ({ ...f, scheme: `${scheme} ${width}` })));
        }
      }
    }
    if (process.env.DECK_CONTRAST_LIST) {
      writeFileSync(`${process.env.DECK_CONTRAST_LIST}/${theme}.json`, JSON.stringify(found));
    }
    expect(
      found.slice(0, 12).map((f) => `${f.scheme} ${f.slide} ${f.where} "${f.text}" ${f.ratio}`),
    ).toEqual([]);
  });
}

test('the label of a line or an arrow stands clear of its stroke', async ({ page }) => {
  const file = test.info().outputPath('lines.html');
  const result = compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'Lines' },
    slides: [{ id: 'lines', layout: 'blank', objects: slidesOfObjects('background')[0]?.objects }],
  });
  writeFileSync(file, result.html);
  await page.goto(pathToFileURL(file).href);
  await page.locator('.ak-doc').scrollIntoViewIfNeeded();
  const gaps = await page.evaluate(() =>
    [...document.querySelectorAll('.ak-doc .ak-obj-shape.ak-linear')].map((shape) => {
      const stroke = shape.getBoundingClientRect();
      const label = shape.querySelector('.ak-shape-text p') as Element;
      return stroke.top + stroke.height / 2 - label.getBoundingClientRect().bottom;
    }),
  );
  expect(gaps).toHaveLength(2);
  for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(6);
});
