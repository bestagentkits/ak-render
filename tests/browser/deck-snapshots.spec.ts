/**
 * Structural checks of the keynote fixtures on a projector and on paper, plus
 * the committed contact sheets. The sheets are for people to look at; nothing
 * compares pixels. Regenerate them with:
 *
 *   UPDATE_DECK_SNAPSHOTS=1 pnpm exec playwright test tests/browser/deck-snapshots.spec.ts --workers=1
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

const SHEETS = [
  { name: 'en-light', locale: 'en', scheme: 'light', media: 'screen' },
  { name: 'en-dark', locale: 'en', scheme: 'dark', media: 'screen' },
  { name: 'vi-light', locale: 'vi', scheme: 'light', media: 'screen' },
  { name: 'en-print', locale: 'en', scheme: 'light', media: 'print' },
] as const;
const DIRECTORY = 'fixtures/decks/snapshots';
const update = process.env.UPDATE_DECK_SNAPSHOTS === '1';

interface Frozen {
  akDeck: { freeze(target: { slideId: string }): unknown };
}

/** What is wrong with the current slide, in projected pixels. */
function faults(): string[] {
  const slide = document.querySelector('.ak-slide.is-current') as HTMLElement;
  const stage = (slide.querySelector('.ak-stage') as HTMLElement).getBoundingClientRect();
  const k = stage.width / 1280;
  const found: string[] = [];
  for (const object of slide.querySelectorAll<HTMLElement>('.ak-obj')) {
    const box = object.getBoundingClientRect();
    if (box.width === 0) continue;
    const out =
      box.left < stage.left - 1 ||
      box.top < stage.top - 1 ||
      box.right > stage.right + 1 ||
      box.bottom > stage.bottom + 1;
    if (out) found.push(`${object.id} leaves the stage`);
  }
  for (const element of slide.querySelectorAll<HTMLElement | SVGElement>('.ak-stage *')) {
    const text = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== '',
    );
    if (!text || element.closest('.ak-sr, .ak-section-no, .ak-mark, defs, title, desc')) continue;
    const box = element.getBoundingClientRect();
    if (box.width <= 1 || getComputedStyle(element).visibility === 'hidden') continue;
    const scale =
      element instanceof SVGElement ? ((element as SVGTextElement).getScreenCTM()?.a ?? k) : k;
    const size = Number.parseFloat(getComputedStyle(element).fontSize) * scale;
    const least = element.closest('.ak-foot, .ak-page-no')
      ? 16
      : element.closest('.ak-obj-text.ak-slot-body')
        ? 24
        : 20;
    if (size < least - 0.5) {
      found.push(`"${element.textContent?.trim().slice(0, 30)}" is ${size.toFixed(1)}px`);
    }
  }
  return found;
}

async function sheet(page: Page, shots: Buffer[], path: string): Promise<void> {
  const cells = shots
    .map((shot) => `<img src="data:image/jpeg;base64,${shot.toString('base64')}">`)
    .join('');
  await page.emulateMedia({ media: 'screen' });
  await page.setViewportSize({ width: 1304, height: 400 });
  await page.setContent(
    `<body style="margin:0;background:#888"><div style="display:grid;grid-template-columns:repeat(4,320px);gap:8px;width:1304px;justify-content:center">${cells}</div></body>`,
  );
  await page.evaluate(() =>
    Promise.all([...document.images].map((image) => image.decode().then(() => {}))),
  );
  writeFileSync(path, await page.screenshot({ type: 'jpeg', quality: 72, fullPage: true }));
}

for (const { name, locale, scheme, media } of SHEETS) {
  test(`keynote ${name} fits its stage and reads from the back of a room`, async ({ browser }) => {
    const { html, diagnostics } = compileDeck(
      readFileSync(`fixtures/decks/keynote-${locale}.yaml`, 'utf8'),
    );
    expect(diagnostics).toEqual([]);
    const file = test.info().outputPath('deck.html');
    writeFileSync(file, html);
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      colorScheme: scheme,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(file).href);
    const ids = await page
      .locator('.ak-slide')
      .evaluateAll((slides) => slides.map((slide) => slide.getAttribute('data-ak-slide') ?? ''));
    const shots: Buffer[] = [];
    for (const id of ids) {
      await page.evaluate((slideId) => {
        (window as unknown as Frozen).akDeck.freeze({ slideId });
      }, id);
      if (media === 'screen') {
        expect(await page.evaluate(faults), id).toEqual([]);
      }
      if (update) {
        await page.emulateMedia({ media });
        const slide = page.locator(`[data-ak-slide="${id}"] .ak-frame`);
        shots.push(await slide.screenshot({ type: 'jpeg', quality: 90 }));
        await page.emulateMedia({ media: 'screen' });
      }
    }
    if (update) {
      // A fresh page: the deck's content policy would refuse the sheet's styles.
      const plain = await browser.newPage();
      await sheet(plain, await shrink(plain, shots), `${DIRECTORY}/keynote-${name}.jpg`);
      await plain.close();
    }
    await context.close();
    const image = readFileSync(`${DIRECTORY}/keynote-${name}.jpg`);
    expect(image.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(image.length).toBeLessThan(200_000);
  });
}

/** Each slide shot at 320 x 180, scaled by the browser so no image library is needed. */
async function shrink(page: Page, shots: Buffer[]): Promise<Buffer[]> {
  const small: Buffer[] = [];
  await page.setViewportSize({ width: 320, height: 180 });
  for (const shot of shots) {
    await page.setContent(
      `<body style="margin:0"><img style="display:block;width:320px;height:180px" src="data:image/jpeg;base64,${shot.toString('base64')}"></body>`,
    );
    await page.evaluate(() => document.images[0]?.decode().then(() => {}));
    small.push(await page.screenshot({ type: 'jpeg', quality: 92 }));
  }
  return small;
}
