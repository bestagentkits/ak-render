/**
 * The live preview shell in a real browser, against the local loopback
 * server: a simulated long-running agent commits blocks while a viewer
 * watches, pauses, disables animations and reconnects.
 */

import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/index.js';
import { type LocalLiveServer, startLocalLiveServer } from '../../src/live/live-local-server.js';

let server: LocalLiveServer;

test.beforeEach(async () => {
  server = await startLocalLiveServer();
});

test.afterEach(async () => {
  await server.close();
});

async function start(input: Record<string, unknown> = {}) {
  const outcome = await server.registry.start('local', {
    title: 'Live',
    theme: 'swiss-clean',
    ...input,
  });
  if (!('previewUrl' in outcome)) throw new Error('no preview');
  return outcome;
}

function commit(sessionId: string, baseRevision: number, id: string, text: string) {
  const outcome = server.registry.update('local', {
    sessionId,
    baseRevision,
    ops: [{ op: 'add', path: '/blocks/-', value: { type: 'text', id, text } }],
    idempotencyKey: `${id}-${baseRevision}`,
  });
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return outcome.revision;
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

const frame = (page: Page) => page.frameLocator('#stage iframe:not(.incoming)').last();

test('shows a usable empty state, then each committed block without reloading', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  // Usable before the first block: skeleton, status and controls.
  await expect(page.locator('.empty')).toBeVisible();
  await expect(page.locator('#label')).toHaveText('Live');
  await expect(page.getByRole('button', { name: 'Pause updates' })).toBeVisible();
  // The capability left the address bar.
  expect(page.url()).not.toContain('#t=');
  await page.evaluate(() => {
    (window as unknown as { marker: number }).marker = 42;
  });

  let revision = 0;
  for (const [index, text] of [
    'First block arrives',
    'Second block arrives',
    'Third block arrives',
  ].entries()) {
    revision = commit(sessionId, revision, `b${index}`, text);
    await expect(frame(page).getByText(text)).toBeVisible();
    await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
  }
  // Same document the whole time: no reload.
  expect(await page.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(42);

  // The final page is the plain compile of the same spec.
  const snapshot = server.registry.snapshot('local', sessionId);
  if (!('spec' in snapshot)) throw new Error('no spec');
  const receipt = await server.registry.finish('local', sessionId);
  expect(receipt).toMatchObject({ ok: true, hash: compile(snapshot.spec).hash });
  await expect(page.locator('#label')).toHaveText('Completed');
  expect(errors).toEqual([]);
});

test('pause holds updates for this viewer; resume catches up', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  let revision = commit(sessionId, 0, 'a', 'Before pause');
  await expect(frame(page).getByText('Before pause')).toBeVisible();
  await page.getByRole('button', { name: 'Pause updates' }).click();
  await expect(page.locator('#label')).toHaveText('Paused');
  revision = commit(sessionId, revision, 'b', 'While paused');
  revision = commit(sessionId, revision, 'c', 'Also while paused');
  await page.waitForTimeout(300);
  await expect(page.locator('#rev')).toHaveText('Revision 1');
  await page.getByRole('button', { name: 'Resume updates' }).click();
  await expect(frame(page).getByText('Also while paused')).toBeVisible();
  await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
});

test('disable animations loads the motion-off page; a motion:false session starts that way', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  commit(sessionId, 0, 'a', 'Moving page');
  await expect(frame(page).getByText('Moving page')).toBeVisible();
  await page.getByRole('button', { name: 'Disable animations' }).click();
  await expect(page.locator('#motion')).toHaveAttribute('aria-pressed', 'true');
  await expect(frame(page).locator('html[data-motion="none"]')).toHaveCount(1);

  const still = await start({ motion: false });
  const other = await page.context().newPage();
  await other.goto(still.previewUrl);
  commit(still.sessionId, 0, 'a', 'Still page');
  await expect(frame(other).getByText('Still page')).toBeVisible();
  await expect(frame(other).locator('html[data-motion="none"]')).toHaveCount(1);
});

test('reduced motion turns animations off by default', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  commit(sessionId, 0, 'a', 'Reduced');
  await expect(frame(page).locator('html[data-motion="none"]')).toHaveCount(1);
  await context.close();
});

test('reconnects after a dropped stream and catches up', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  // The first stream drops at once (a proxy cutting the connection); every
  // later one reaches the server, which replays what was missed.
  let drops = 1;
  await page.route('**/events?*', async (route) => {
    if (drops > 0) {
      drops -= 1;
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: 'retry: 400\n\n',
      });
      return;
    }
    await route.continue();
  });
  await page.goto(previewUrl);
  await expect(page.locator('#label')).toHaveText('Reconnecting');
  let revision = commit(sessionId, 0, 'a', 'Missed while down');
  revision = commit(sessionId, revision, 'b', 'Also missed');
  await expect(frame(page).getByText('Also missed')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
  await expect(page.locator('#label')).toHaveText('Live');
});

test('a disabled session ends the preview with an explanation', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  commit(sessionId, 0, 'a', 'Visible');
  await expect(frame(page).getByText('Visible')).toBeVisible();
  server.registry.disable('local', sessionId);
  await expect(page.getByRole('heading', { name: 'Live preview ended' })).toBeVisible();
  await expect(page.locator('#stage iframe')).toHaveCount(0);
});

test('an incomplete link explains itself', async ({ page }) => {
  const { previewUrl } = await start();
  await page.goto(previewUrl.split('#')[0] ?? '');
  await expect(
    page.getByRole('heading', { name: 'This preview link is incomplete' }),
  ).toBeVisible();
});
