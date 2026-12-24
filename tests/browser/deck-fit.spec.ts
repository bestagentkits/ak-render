/**
 * Page widgets on slides: whatever the compiler lets through without a finding
 * is completely visible in its frame, measured for every admitted type.
 */

import { readFileSync } from 'node:fs';
import { type BrowserContext, expect, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { createPointCloudResolver } from '../../src/assets/point-cloud-assets.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { ADMITTED_TYPES } from '../../src/deck/html/fit.js';
import { ADMITTED_EXAMPLES, blockDeck, exampleBlock, SIZES } from '../helpers/deck-blocks.js';

/** How far the widget's visible content reaches past its frame, in px. */
async function overflowOf(
  context: BrowserContext,
  html: string,
): Promise<{ bottom: number; right: number }> {
  // One page per document: a page that already holds a deck keeps its content
  // policy, which refuses the next deck's stylesheet.
  const page = await context.newPage();
  await page.emulateMedia({ media: 'print' });
  await page.setContent(html);
  // A deck that did not get its own stylesheet would pass every check below.
  const applied = await page.evaluate(() => {
    const frame = document.querySelector('.ak-obj-block') as HTMLElement;
    const sheet = [...document.querySelectorAll('style')].map((s) => s.textContent).join('');
    const wanted = new RegExp(`#${frame.id}\\{[^}]*?width:([\\d.]+)px`, 'u').exec(sheet)?.[1];
    return { wanted: Number(wanted), drawn: Number.parseFloat(getComputedStyle(frame).width) };
  });
  expect(applied.drawn, 'the deck stylesheet was applied').toBe(applied.wanted);
  const measured = await page.evaluate(() => {
    const frame = document.querySelector('.ak-obj-block') as HTMLElement;
    const widget = frame.querySelector('.ak-widget') as HTMLElement;
    const box = frame.getBoundingClientRect();
    let bottom = 0;
    let right = 0;
    for (const element of widget.querySelectorAll('*')) {
      if (element.tagName !== 'svg' && element.closest('svg') !== null) continue;
      // Text kept for screen readers only is not part of the drawing.
      let kept = false;
      for (let at: Element | null = element; at !== null && at !== widget; at = at.parentElement) {
        if (getComputedStyle(at).clipPath !== 'none') kept = true;
      }
      const rect = element.getBoundingClientRect();
      if (kept || rect.width <= 1) continue;
      bottom = Math.max(bottom, rect.bottom - box.bottom);
      right = Math.max(right, rect.right - box.right);
    }
    return { bottom: Math.round(bottom), right: Math.round(right) };
  });
  await page.close();
  return measured;
}

test.use({ viewport: { width: 1280, height: 720 } });

test('every admitted type has an example here', () => {
  expect([...ADMITTED_EXAMPLES].sort()).toEqual([...ADMITTED_TYPES].sort());
});

for (const type of ADMITTED_EXAMPLES) {
  test(`${type} is never clipped without a finding`, async ({ context }) => {
    for (const size of SIZES) {
      let block: Record<string, unknown>;
      let result: ReturnType<typeof compileDeck>;
      try {
        block = exampleBlock(type, size);
        result = compileDeck(blockDeck(block), {
          allowOverflow: true,
          modelResolver: createModelResolver('fixtures/3d'),
          pointCloudResolver: createPointCloudResolver('fixtures/3d'),
        });
      } catch (error) {
        // The page schema caps some lists below the long example.
        expect(String(error), `${type} ${size}`).toMatch(/limit is \d+/u);
        continue;
      }
      const flagged = result.diagnostics.some((d) =>
        /^deck\/block-(?:overflow|tight|likely-cut)$/u.test(String(d.details?.rule)),
      );
      if (size === 'small' && type !== 'test-results') expect(flagged, `${type} small`).toBe(false);
      if (flagged) continue;
      const over = await overflowOf(context, result.html);
      expect.soft(over.bottom, `${type} ${size} bottom`).toBeLessThanOrEqual(3);
      expect.soft(over.right, `${type} ${size} right`).toBeLessThanOrEqual(3);
    }
  });
}

for (const name of ['keynote-en', 'keynote-vi']) {
  test(`${name} compiles without a clipping finding`, () => {
    const result = compileDeck(readFileSync(`fixtures/decks/${name}.yaml`, 'utf8'));
    expect(result.diagnostics).toEqual([]);
  });
}
