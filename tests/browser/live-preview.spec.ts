/**
 * The live preview shell in a real browser, against the local loopback
 * server: a simulated long-running agent commits blocks while a viewer
 * watches, pauses, disables animations and reconnects.
 */

import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/index.js';
import { LIVE_LIMITS } from '../../src/live/live-contract.js';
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
  await page.route('**/events', async (route) => {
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

test('a link without its token explains itself', async ({ page }) => {
  const { previewUrl } = await start();
  await page.goto(previewUrl.split('#')[0] ?? '');
  await expect(page.getByRole('heading', { name: 'Preview unavailable' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pause updates' })).toBeDisabled();
});

test('pausing then completion resets and disables the pause control', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  commit(sessionId, 0, 'a', 'Done soon');
  await expect(frame(page).getByText('Done soon')).toBeVisible();
  await page.getByRole('button', { name: 'Pause updates' }).click();
  await expect(page.locator('#label')).toHaveText('Paused');
  expect(await server.registry.finish('local', sessionId)).toMatchObject({ ok: true });
  await expect(page.locator('#label')).toHaveText('Completed');
  const pause = page.locator('#pause');
  await expect(pause).toHaveText('Pause updates');
  await expect(pause).toHaveAttribute('aria-pressed', 'false');
  await expect(pause).toBeDisabled();
  await pause.click({ force: true });
  await expect(page.locator('#label')).toHaveText('Completed');
});

test('a paused viewer stays Paused while the session finalizes', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  commit(sessionId, 0, 'a', 'Finalizing soon');
  await expect(frame(page).getByText('Finalizing soon')).toBeVisible();
  await page.getByRole('button', { name: 'Pause updates' }).click();
  // A store that holds finish in `finalizing` until released.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let html = '';
  const finishing = server.registry.finish('local', sessionId, {
    put: async (_id, page) => {
      html = page;
      await held;
      return { location: 'memory' };
    },
    read: async () => html,
  });
  await page.waitForTimeout(400);
  await expect(page.locator('#label')).toHaveText('Paused');
  // Resuming while finalizing says so, not Live.
  await page.getByRole('button', { name: 'Resume updates' }).click();
  await expect(page.locator('#label')).toHaveText('Finalizing');
  release();
  expect(await finishing).toMatchObject({ ok: true });
  await expect(page.locator('#label')).toHaveText('Completed');
});

test('the viewer token never appears in a request URL, and the page cannot read it', async ({
  page,
}) => {
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  const { sessionId, previewUrl } = await start();
  const token = decodeURIComponent(previewUrl.split('#t=')[1] ?? '');
  await page.goto(previewUrl);
  commit(sessionId, 0, 'a', 'Private token');
  await expect(frame(page).getByText('Private token')).toBeVisible();
  expect(urls.length).toBeGreaterThan(3);
  for (const url of urls) {
    expect(url).not.toContain('t=');
    expect(url).not.toContain(token);
  }
  // HttpOnly: the shell's own script cannot read the cookie.
  expect(await page.evaluate(() => document.cookie)).toBe('');
  const cookies = await page.context().cookies();
  expect(cookies).toEqual([
    expect.objectContaining({
      name: 'ak_live_viewer',
      path: `/v1/live/${sessionId}`,
      httpOnly: true,
      sameSite: 'Strict',
    }),
  ]);
  // The sandboxed page sees neither the token nor the cookie.
  const inner = page.frames().find((candidate) => candidate.url().includes('/frame'));
  if (inner === undefined) throw new Error('no frame');
  const seen = await inner.evaluate(() => {
    let cookie = '';
    try {
      cookie = document.cookie;
    } catch {
      cookie = 'blocked';
    }
    return { href: location.href, cookie };
  });
  expect(seen.href).not.toContain(token);
  expect(seen.cookie === '' || seen.cookie === 'blocked').toBe(true);
  // A reload keeps working on the cookie alone.
  await page.reload();
  await expect(frame(page).getByText('Private token')).toBeVisible();
});

test('a refused stream is retried, not reported as revoked access', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  // A proxy or a restarting server refuses the first stream outright, which
  // closes an EventSource for good; the shell asks why and tries again.
  let refusals = 1;
  await page.route('**/events', async (route) => {
    if (refusals > 0) {
      refusals -= 1;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.continue();
  });
  await page.goto(previewUrl);
  const revision = commit(sessionId, 0, 'a', 'Arrives after the refusal');
  await expect(frame(page).getByText('Arrives after the refusal')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
  await expect(page.locator('#label')).toHaveText('Live');
  await expect(page.getByRole('heading', { name: 'Preview unavailable' })).toHaveCount(0);
});

test('a rate-limited token exchange is retried with the same token', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  let limited = 1;
  await page.route('**/access', async (route) => {
    if (limited > 0) {
      limited -= 1;
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        headers: { 'retry-after': '1' },
        body: JSON.stringify({ ok: false, code: 'LIVE_RATE_LIMITED', message: 'wait' }),
      });
      return;
    }
    await route.continue();
  });
  await page.goto(previewUrl);
  commit(sessionId, 0, 'a', 'After the rate limit');
  await expect(frame(page).getByText('After the rate limit')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#label')).toHaveText('Live');
});

test('a viewer over the per-session cap is told so and joins once a seat frees', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const { sessionId, previewUrl } = await start();
  commit(sessionId, 0, 'a', 'Crowded page');
  // One context per viewer: a browser keeps at most six HTTP/1.1 connections
  // per host, so open streams in one context would starve each other first.
  const contexts = [];
  for (let index = 0; index < LIVE_LIMITS.streamsPerSession; index += 1) {
    const context = await browser.newContext();
    contexts.push(context);
    const viewer = await context.newPage();
    await viewer.goto(previewUrl);
    await expect(viewer.locator('#label')).toHaveText('Live');
  }
  const lateContext = await browser.newContext();
  const late = await lateContext.newPage();
  await late.goto(previewUrl);
  await expect(late.locator('#label')).toHaveText('Too many viewers');
  await expect(late.locator('#say')).toContainText('as many viewers as it allows');
  await expect(late.getByRole('heading', { name: 'Preview unavailable' })).toHaveCount(0);
  await contexts[0]?.close();
  // The cap answers retry-after: 10, so the late viewer joins on its next try.
  await expect(late.locator('#label')).toHaveText('Live', { timeout: 30_000 });
  await expect(frame(late).getByText('Crowded page')).toBeVisible();
  for (const context of [...contexts.slice(1), lateContext]) await context.close();
});
