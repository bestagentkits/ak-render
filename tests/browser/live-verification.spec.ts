/**
 * Cross-cutting verification of the live preview in a real browser (#106,
 * epic #101), against the local loopback server with a temporary asset
 * directory: the whole agent journey from start to a verified offline file,
 * recovery after the replay buffer no longer holds a viewer's gap, two viewers
 * with independent controls, hostile content, frame isolation, revocation,
 * keyboard use and bounded announcements. The per-feature specs
 * (`live-preview`, `live-motion`, `live-reconcile`, `live-media`) own the
 * detailed behaviour; timing budgets live in `live-perf.spec.ts` (`@perf`).
 */

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type Frame, type Page, test } from '@playwright/test';
import { compile } from '../../src/index.js';
import { LIVE_LIMITS, type LiveMediaReport } from '../../src/live/live-contract.js';
import { createLiveAssetReader } from '../../src/live/live-local-assets.js';
import { type LocalLiveServer, startLocalLiveServer } from '../../src/live/live-local-server.js';
import { startNetworkAudit } from './network-audit.js';

const FIXTURES = resolve('fixtures/pages/assets');

let server: LocalLiveServer;
let dir: string;

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ak-live-verify-'));
  mkdirSync(join(dir, 'assets'));
  copyFileSync(join(FIXTURES, 'demo-poster.svg'), join(dir, 'assets/poster.svg'));
  copyFileSync(join(FIXTURES, 'walkthrough.webm'), join(dir, 'assets/demo.webm'));
  server = await startLocalLiveServer({ assets: createLiveAssetReader(dir) });
});

test.afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

async function start(input: Record<string, unknown> = {}) {
  const outcome = await server.registry.start('local', {
    title: 'Verification',
    theme: 'swiss-clean',
    ...input,
  });
  if (!('previewUrl' in outcome)) throw new Error('no preview');
  return outcome;
}

let keys = 0;
function update(sessionId: string, ops: unknown[], media?: LiveMediaReport[]): number {
  const snapshot = server.registry.snapshot('local', sessionId);
  if (!('revision' in snapshot)) throw new Error('no session');
  keys += 1;
  const outcome = server.registry.update('local', {
    sessionId,
    baseRevision: snapshot.revision,
    ops,
    idempotencyKey: `v${keys}`,
    ...(media === undefined ? {} : { media }),
  });
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return outcome.revision;
}
const add = (...blocks: unknown[]) =>
  blocks.map((value) => ({ op: 'add', path: '/blocks/-', value }));
const text = (id: string, words: string) => ({ type: 'text', id, text: words });

const frame = (page: Page) => page.frameLocator('#stage iframe:not(.incoming)').last();

async function frameOf(page: Page): Promise<Frame> {
  const handle = await page.locator('#stage iframe:not(.incoming)').last().elementHandle();
  const inner = await handle?.contentFrame();
  if (!inner) throw new Error('no frame');
  return inner;
}

async function shown(page: Page, revision: number): Promise<void> {
  await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
}

test('the agent journey: a usable URL first, blocks and media as they land, then a verified offline file', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const t0 = Date.now();
  const { sessionId, previewUrl } = await start();
  const urlMs = Date.now() - t0;
  // The URL works before the agent has written anything.
  await page.goto(previewUrl);
  await expect(page.locator('.empty')).toBeVisible();
  await expect(page.locator('#label')).toHaveText('Live');

  const committed = Date.now();
  update(sessionId, add({ type: 'hero', id: 'hero', title: 'Quarterly review' }));
  await expect(frame(page).getByRole('heading', { name: 'Quarterly review' })).toBeVisible();
  const firstBlockMs = Date.now() - committed;
  update(
    sessionId,
    add({
      type: 'chart',
      id: 'trend',
      title: 'Weekly revenue',
      kind: 'line',
      labels: ['W1', 'W2', 'W3', 'W4'],
      series: [{ label: 'Revenue', values: [3.1, 3.4, 3.9, 4.2] }],
    }),
  );
  update(
    sessionId,
    add({ type: 'table', id: 'rows', columns: ['Region', 'Margin'], rows: [['North', '3.1%']] }),
  );
  const revision = update(
    sessionId,
    add({
      type: 'image',
      id: 'shot',
      src: 'assets/chart.webp',
      alt: 'Revenue dashboard screenshot',
    }),
    [{ key: 'shot', state: 'pending', width: 1000, height: 533 }],
  );
  await shown(page, revision);
  const inner = await frameOf(page);
  await expect(inner.locator('[data-ak-id="shot"] .ak-live-media')).toContainText(
    'Revenue dashboard screenshot',
  );
  // A later progress report is announced by the image's alt text.
  update(sessionId, [], [{ key: 'shot', state: 'processing', stage: 'generating' }]);
  await expect(page.locator('#say')).toContainText(
    'Revenue dashboard screenshot is processing (generating)',
  );

  // The media job finishes later; the file appears in the same box.
  copyFileSync(join(FIXTURES, 'crop-chart.webp'), join(dir, 'assets/chart.webp'));
  // The image is lazy and below the fold: the reader scrolls to it first.
  await inner.locator('[data-ak-id="shot"]').scrollIntoViewIfNeeded();
  const mediaReady = Date.now();
  update(sessionId, [], [{ key: 'shot', state: 'ready', width: 1000, height: 533 }]);
  await expect
    .poll(() => inner.locator('[data-ak-id="shot"] img').getAttribute('data-ak-live-media'))
    .toBe('loaded');
  const mediaMs = Date.now() - mediaReady;

  // finish: the stored file is exactly compile(spec) and works offline.
  const snapshot = server.registry.snapshot('local', sessionId);
  if (!('spec' in snapshot)) throw new Error('no spec');
  const out = join(dir, 'page.html');
  const finishing = Date.now();
  const receipt = await server.registry.finish('local', sessionId, {
    put: async (_id, html) => {
      writeFileSync(out, html);
      return { location: out };
    },
    read: async () => readFileSync(out, 'utf8'),
  });
  const finishMs = Date.now() - finishing;
  const plain = compile(snapshot.spec);
  expect(receipt).toMatchObject({ ok: true, hash: plain.hash, stored: { verified: true } });
  expect(readFileSync(out, 'utf8')).toBe(plain.html);
  await expect(page.locator('#label')).toHaveText('Completed');

  const offline = await page.context().newPage();
  const audit = startNetworkAudit(offline);
  await offline.goto(pathToFileURL(out).href);
  await expect(offline.getByRole('heading', { name: 'Quarterly review' })).toBeVisible();
  await offline.waitForLoadState('networkidle');
  expect(audit().external).toEqual([]);
  expect(errors).toEqual([]);
  test.info().annotations.push({
    type: 'measure',
    description: JSON.stringify({ urlMs, firstBlockMs, mediaMs, finishMs }),
  });
});

test('a viewer whose gap fell out of the replay buffer recovers from one snapshot frame', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { sessionId, previewUrl } = await start();
  update(sessionId, add(...['a', 'b', 'c', 'd'].map((id) => text(id, `Block ${id}`))));
  // The first stream drops at once and its reconnect is held until the session
  // has moved far past what the buffer keeps; it then resumes as a viewer that
  // saw only the start event (Last-Event-ID 1), so the server must answer with
  // one snapshot frame instead of the missing events.
  let release: () => void = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  let streams = 0;
  await page.route('**/events', async (route) => {
    streams += 1;
    if (streams === 1) {
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: 'retry: 200\n\n',
      });
      return;
    }
    if (streams === 2) await held;
    // A viewer that saw only the start event resumes from seq 1.
    await route.continue(
      streams === 2
        ? { headers: { ...(await route.request().allHeaders()), 'last-event-id': '1' } }
        : {},
    );
  });
  await page.goto(previewUrl);
  await expect.poll(() => streams).toBe(2);
  // Four replacements per update: well over LIVE_LIMITS.eventBuffer events.
  const updates = Math.ceil(LIVE_LIMITS.eventBuffer / 4) + 8;
  let revision = 0;
  for (let index = 0; index < updates; index += 1) {
    revision = update(
      sessionId,
      ['a', 'b', 'c', 'd'].map((id) => ({
        op: 'replace',
        path: `/blocks/@${id}/text`,
        value: `Block ${id} edit ${index}`,
      })),
    );
  }
  const log = server.registry.viewerSession(sessionId)?.session.events.since(1);
  expect(log?.kind).toBe('reset');
  release();
  await shown(page, revision);
  await expect(frame(page).getByText(`Block d edit ${updates - 1}`)).toBeVisible();
  await expect(page.locator('#label')).toHaveText('Live');
});

test('two viewers: one pauses, the other and the agent carry on; resume catches up', async ({
  browser,
}) => {
  const { sessionId, previewUrl } = await start();
  const first = await (await browser.newContext()).newPage();
  const second = await (await browser.newContext()).newPage();
  await first.goto(previewUrl);
  await second.goto(previewUrl);
  await shown(first, update(sessionId, add(text('a', 'Both see this'))));
  await shown(second, 1);
  await first.getByRole('button', { name: 'Pause updates' }).click();
  const revision = update(sessionId, add(text('b', 'Only the live viewer sees this')));
  await expect(frame(second).getByText('Only the live viewer sees this')).toBeVisible();
  await shown(second, revision);
  await expect(first.locator('#rev')).toHaveText('Revision 1');
  await expect(first.locator('#label')).toHaveText('Paused');
  await first.getByRole('button', { name: 'Resume updates' }).click();
  await expect(frame(first).getByText('Only the live viewer sees this')).toBeVisible();
  await first.context().close();
  await second.context().close();
});

test('hostile text, titles and alt text stay inert in the frame and in the shell', async ({
  page,
}) => {
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  const payload = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
  const { sessionId, previewUrl } = await start({ title: `</title><script>alert(3)</script>` });
  await page.goto(previewUrl);
  const revision = update(
    sessionId,
    [
      { op: 'replace', path: '/meta/title', value: `</title><svg onload=alert(4)>` },
      ...add(
        { type: 'hero', id: 'hero', title: payload },
        text('body', `javascript:alert(5) ${payload}`),
        { type: 'image', id: 'shot', src: 'assets/missing.webp', alt: `<svg onload=alert(6)>` },
      ),
    ],
    [{ key: 'shot', state: 'pending' }],
  );
  await shown(page, revision);
  update(sessionId, [], [{ key: 'shot', state: 'failed', reason: 'timeout' }]);
  const inner = await frameOf(page);
  // The payload is text: visible as written, never markup.
  await expect(inner.getByText('javascript:alert(5)', { exact: false })).toBeVisible();
  await expect(inner.locator('[data-ak-id="body"] img, [data-ak-id="body"] script')).toHaveCount(0);
  // The shell names the media by its alt text, as text.
  await expect(page.locator('#say')).toContainText('<svg onload=alert(6)>');
  expect(await page.locator('#say svg').count()).toBe(0);
  await page.waitForTimeout(300);
  expect(dialogs).toEqual([]);
});

test('the page runs in an opaque origin and can reach neither the shell nor the session', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, update(sessionId, add(text('a', 'Isolated page'))));
  const inner = await frameOf(page);
  const seen = await inner.evaluate(async () => {
    let parentDocument = 'readable';
    try {
      void window.parent.document.title;
    } catch {
      parentDocument = 'blocked';
    }
    let snapshot = 'fetched';
    try {
      const base = new URL('.', location.href).pathname.replace(/\/m\/[^/]+\/$/u, '/');
      await fetch(`${base}snapshot`, { credentials: 'include' });
    } catch {
      snapshot = 'blocked';
    }
    return { origin: window.origin, parentDocument, snapshot };
  });
  expect(seen).toEqual({ origin: 'null', parentDocument: 'blocked', snapshot: 'blocked' });
});

test('cancel ends the preview everywhere: the shell, a reload, the frame and its files', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    update(
      sessionId,
      add({
        type: 'video',
        id: 'demo',
        title: 'Walkthrough',
        src: 'assets/demo.webm',
        poster: 'assets/poster.svg',
        fallback: { description: 'A short walkthrough.' },
      }),
    ),
  );
  const inner = await frameOf(page);
  const frameUrl = inner.url();
  const assetUrl = new URL('assets/poster.svg', frameUrl).href;
  expect((await page.request.get(assetUrl)).status()).toBe(200);
  expect(server.registry.cancel('local', sessionId)).toMatchObject({ ok: true });
  await expect(page.getByRole('heading', { name: 'Live preview ended' })).toBeVisible();
  expect((await page.request.get(frameUrl)).status()).toBe(404);
  expect((await page.request.get(assetUrl)).status()).toBe(404);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Preview unavailable' })).toBeVisible();
});

test('an SVG opened from the asset route runs no script', async ({ page }) => {
  writeFileSync(
    join(dir, 'assets/hostile.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10"/></svg>',
  );
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    update(
      sessionId,
      add({
        type: 'video',
        id: 'demo',
        title: 'Walkthrough',
        src: 'assets/demo.webm',
        poster: 'assets/hostile.svg',
        fallback: { description: 'A short walkthrough.' },
      }),
    ),
  );
  const inner = await frameOf(page);
  const assetUrl = new URL('assets/hostile.svg', inner.url()).href;
  const response = await page.request.get(assetUrl);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-security-policy']).toContain('sandbox');
  const direct = await page.context().newPage();
  direct.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await direct.goto(assetUrl);
  await direct.waitForTimeout(300);
  expect(dialogs).toEqual([]);
});

test('the controls work from the keyboard, and rapid commits do not flood announcements', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, update(sessionId, add(text('first', 'First'))));
  // Count every announcement the live region makes from here on.
  await page.evaluate(() => {
    const region = document.getElementById('say');
    const w = window as unknown as { __said: string[] };
    w.__said = [];
    if (region) {
      // One entry per mutation record, so announcements batched into one
      // observer callback are still counted one by one.
      new MutationObserver((records) => {
        for (const _record of records) w.__said.push(region.textContent ?? '');
      }).observe(region, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
  });
  let revision = 1;
  for (let index = 0; index < 12; index += 1) {
    revision = update(sessionId, add(text(`r${index}`, `Rapid ${index}`)));
  }
  await shown(page, revision);
  const said = await page.evaluate(() => (window as unknown as { __said: string[] }).__said);
  // Twelve commits collapse into one or two announcements (one per applied
  // frame), never one per committed block.
  expect(said.length).toBeGreaterThan(0);
  expect(said.length).toBeLessThanOrEqual(2);
  expect(said.at(-1)).toContain(`revision ${revision}`);

  // Keyboard: Tab reaches each control in order, Space and Enter press them.
  await page.locator('body').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#pause')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.locator('#pause')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#label')).toHaveText('Paused');
  await page.keyboard.press('Tab');
  await expect(page.locator('#motion')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#motion')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator('#label')).toHaveText('Live');
  // The status pill is a polite live region; a status change is never only a colour.
  await expect(page.locator('#status')).toHaveAttribute('aria-live', 'polite');
});
