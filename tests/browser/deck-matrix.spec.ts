/** The pull-request subset of the deck matrix; docs/deck-support.md describes it. */
import { test } from '@playwright/test';
import {
  checkEditedReopen,
  checkEditing,
  checkFixtures,
  checkHtmlPrivacy,
  checkKeyboard,
  checkPageCount,
  checkPlayback,
  checkPptx,
  checkPrintEdited,
  checkReducedMotion,
  checkStatic,
} from './deck-matrix-support.js';

test.use({ viewport: { width: 1280, height: 720 } });
// The slowest test here took 42 s on a saturated four-core machine, most of it
// printing and rendering the deck several times.
test.describe.configure({ timeout: 180_000 });

test('deck fixtures are generated, valid, complete and private', async () => {
  await checkFixtures();
});

test('a hand edit and a scoped update keep everything else', async () => {
  await checkEditing();
});

for (const viewport of ['720p', 'mobile'] as const) {
  test(`plays offline without clipping at ${viewport}`, async ({ page }, info) => {
    await checkPlayback(page, 'vi', viewport, info);
  });
}

test('is reachable by keyboard', async ({ page }, info) => {
  await checkKeyboard(page, 'en', info);
});

test('reads without script', async ({ page }, info) => {
  await checkStatic(page, 'vi', info);
});

test('stops moving under reduced motion', async ({ page }, info) => {
  await checkReducedMotion(page, 'en', info);
});

test('shows both edits after reopening', async ({ page }, info) => {
  await checkEditedReopen(page, 'en', info);
});

test('keeps private content out of the HTML', async () => {
  await checkHtmlPrivacy('en');
});

test('prints one page per visible slide', async ({ page }, info) => {
  await checkPageCount(page, 'vi', info);
});

test('prints both edits', async ({ page }, info) => {
  await checkPrintEdited(page, 'en', info);
});

test('exports an intact, editable and private PowerPoint file', async ({ page }) => {
  await checkPptx('en', page);
});
