/**
 * The live media lifecycle (#105) in a real browser, against the local
 * loopback live server with a temporary asset directory: a simulated agent
 * declares images and videos, reports their progress, writes their files and
 * marks them ready while a viewer watches. Covers local files, an allowlisted
 * remote host (served by route interception, so the test stays offline), a
 * policy-blocked reference, a huge video, an intermittent network, revoked
 * access, reconnecting, rapid source replacement, a broken poster, reduced
 * motion and print. Records media time-to-visible and layout shift.
 */

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, type Frame, type Locator, type Page, test } from '@playwright/test';
import type { LiveMediaReport } from '../../src/live/live-contract.js';
import { createLiveAssetReader } from '../../src/live/live-local-assets.js';
import { type LocalLiveServer, startLocalLiveServer } from '../../src/live/live-local-server.js';
import type { LiveAssetReader } from '../../src/live/live-media.js';

const FIXTURES = resolve('fixtures/pages/assets');
const REMOTE = 'https://media.example.test';

let server: LocalLiveServer;
let dir: string;
/** Bytes the asset route streamed, per path. */
let served: Map<string, number>;

function counting(reader: LiveAssetReader): LiveAssetReader {
  return async (path) => {
    const file = await reader(path);
    if (file === undefined) return undefined;
    return {
      ...file,
      stream: (start, end) =>
        file.stream(start, end).pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              served.set(path, (served.get(path) ?? 0) + chunk.byteLength);
              controller.enqueue(chunk);
            },
          }),
        ),
    };
  };
}

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ak-live-media-'));
  mkdirSync(join(dir, 'assets'));
  copyFileSync(join(FIXTURES, 'crop-chart.webp'), join(dir, 'assets/chart.webp'));
  copyFileSync(join(FIXTURES, 'crop-kpi.webp'), join(dir, 'assets/kpi.webp'));
  copyFileSync(join(FIXTURES, 'demo-poster.svg'), join(dir, 'assets/poster.svg'));
  copyFileSync(join(FIXTURES, 'walkthrough.webm'), join(dir, 'assets/demo.webm'));
  served = new Map();
  server = await startLocalLiveServer({ assets: counting(createLiveAssetReader(dir)) });
});

test.afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const IMAGE = (src = 'assets/chart.webp', id = 'shot') => ({
  type: 'image',
  id,
  src,
  alt: 'Weekly revenue chart',
  caption: 'Revenue by week',
});
const VIDEO = (extra: Record<string, unknown> = {}) => ({
  type: 'video',
  id: 'demo',
  title: 'Product walkthrough',
  src: 'assets/demo.webm',
  poster: 'assets/poster.svg',
  fallback: { description: 'A 20 second walkthrough of the dashboard.' },
  ...extra,
});
/** A video without a poster. */
const BARE_VIDEO = (id: string) => {
  const { poster: _poster, ...rest } = VIDEO({ id });
  return rest;
};
const TEXT = (words: string) => ({ type: 'text', id: 'body', text: words });

async function start(input: Record<string, unknown> = {}) {
  const outcome = await server.registry.start('local', {
    title: 'Media',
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
    idempotencyKey: `m${keys}`,
    ...(media === undefined ? {} : { media }),
  });
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return outcome.revision;
}
const add = (...blocks: unknown[]) =>
  blocks.map((value) => ({ op: 'add', path: '/blocks/-', value }));

async function shown(page: Page, revision: number): Promise<void> {
  await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
}

async function frameOf(page: Page): Promise<Frame> {
  const handle = await page.locator('#stage iframe').last().elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error('no frame');
  return frame;
}

/** The reader presses the native play button (bottom left of Chromium's controls). */
async function playByHand(video: Locator): Promise<void> {
  await video.focus();
  await video.press('Space');
}

const stateOf = (frame: Frame, selector: string) =>
  frame.locator(selector).first().getAttribute('data-ak-live-media');

/** Layout shifts inside every frame, recorded from before the page's script. */
const TRACK_SHIFTS = () => {
  const w = window as unknown as { __cls: number };
  w.__cls = 0;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as {
        value: number;
        hadRecentInput: boolean;
      }[]) {
        if (!entry.hadRecentInput) w.__cls += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {
    // no layout-shift support
  }
};

test('an image goes from declared to a reserved panel to the real file, in place and without a shift', async ({
  page,
}) => {
  await page.addInitScript(TRACK_SHIFTS);
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  // Declared before its file exists, with the size the pipeline knows.
  const revision = update(sessionId, add(TEXT('Intro.'), IMAGE('assets/late.webp')), [
    { key: 'shot', state: 'pending', width: 1000, height: 533 },
  ]);
  await shown(page, revision);
  const frame = await frameOf(page);
  await frame.evaluate(() => {
    (window as unknown as { __marker: number }).__marker = 1;
  });
  const panel = frame.locator('[data-ak-id="shot"] .ak-live-media');
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('data-state', 'pending');
  await expect(panel).toContainText('Weekly revenue chart');
  await expect(panel).toContainText('Waiting for this image');
  expect(await stateOf(frame, '[data-ak-id="shot"] img')).toBe('pending');
  const box = await panel.boundingBox();
  expect(box?.height).toBeGreaterThan(100);
  // Processing with a real stage, then the file lands and the writer says ready.
  update(
    sessionId,
    [],
    [{ key: 'shot', state: 'processing', stage: 'generating', width: 1000, height: 533 }],
  );
  await expect(panel).toContainText('Generating');
  // Announced by its alt text, never by the block's internal key.
  await expect(page.locator('#say')).toContainText('Weekly revenue chart is processing');
  await expect(page.locator('#say')).not.toContainText('shot');
  copyFileSync(join(FIXTURES, 'crop-chart.webp'), join(dir, 'assets/late.webp'));
  const before = await frame.evaluate(() => (window as unknown as { __cls: number }).__cls);
  // Timed inside the frame: from just before the report to the decoded image.
  const t0 = await frame.evaluate(() => {
    const w = window as unknown as { __visible?: number };
    const img = document.querySelector('[data-ak-id="shot"] img') as HTMLImageElement;
    new MutationObserver(() => {
      if (img.getAttribute('data-ak-live-media') === 'loaded' && w.__visible === undefined)
        w.__visible = performance.now();
    }).observe(img, { attributes: true });
    return performance.now();
  });
  update(sessionId, [], [{ key: 'shot', state: 'ready', width: 1000, height: 533 }]);
  await expect.poll(() => stateOf(frame, '[data-ak-id="shot"] img')).toBe('loaded');
  const timeToVisible = Math.round(
    ((await frame.evaluate(() => (window as unknown as { __visible?: number }).__visible)) ?? 0) -
      t0,
  );
  await expect(panel).toHaveCount(0);
  const image = frame.locator('[data-ak-id="shot"] img');
  expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1000);
  const after = await image.boundingBox();
  expect(after && box && Math.abs(after.height - box.height)).toBeLessThan(2);
  const cls = (await frame.evaluate(() => (window as unknown as { __cls: number }).__cls)) - before;
  expect(cls).toBeLessThan(0.01);
  // The same document: no reload, one frame.
  expect(await frame.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBe(1);
  await expect(page.locator('#stage iframe')).toHaveCount(1);
  test.info().annotations.push({
    type: 'measure',
    description: `media time-to-visible ${timeToVisible} ms, layout shift ${cls.toFixed(4)}`,
  });
});

test('a declared width and height shape the waiting and loading box, not the placeholder ratio', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  // No size in the report: the box must come from the spec's own 1600×900.
  // The video above keeps the lazy image off screen, so it waits in `loading`.
  const sized = { ...IMAGE('assets/late.webp'), width: 1600, height: 900 };
  await shown(
    page,
    update(sessionId, add(VIDEO(), TEXT('Before.'), sized), [{ key: 'shot', state: 'pending' }]),
  );
  const frame = await frameOf(page);
  const image = frame.locator('[data-ak-id="shot"] img');
  const ratio = async () => {
    const box = await image.boundingBox();
    return box ? box.width / box.height : 0;
  };
  expect(await stateOf(frame, '[data-ak-id="shot"] img')).toBe('pending');
  expect(await ratio()).toBeCloseTo(16 / 9, 1);
  copyFileSync(join(FIXTURES, 'crop-chart.webp'), join(dir, 'assets/late.webp'));
  update(sessionId, [], [{ key: 'shot', state: 'ready' }]);
  await expect.poll(() => stateOf(frame, '[data-ak-id="shot"] img')).toBe('loading');
  expect(await ratio()).toBeCloseTo(16 / 9, 1);
  // An undeclared image keeps the 3:2 placeholder it always had.
  await shown(
    page,
    update(sessionId, add(IMAGE('assets/later.webp', 'plain')), [
      { key: 'plain', state: 'pending' },
    ]),
  );
  const plain = await frame.locator('[data-ak-id="plain"] img').boundingBox();
  expect(plain && plain.width / plain.height).toBeCloseTo(3 / 2, 1);
});

test('a video shows its poster while processing, then the native player, never playing by itself', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    update(sessionId, add(VIDEO()), [{ key: 'demo', state: 'processing', stage: 'transcoding' }]),
  );
  const frame = await frameOf(page);
  const panel = frame.locator('[data-ak-id="demo"] .ak-live-media');
  await expect(panel).toHaveAttribute('data-kind', 'video');
  await expect(panel).toContainText('Transcoding');
  await expect(panel.locator('img.ak-live-media-poster')).toHaveAttribute(
    'src',
    'assets/poster.svg',
  );
  const video = frame.locator('[data-ak-id="demo"] video');
  await expect(video).toBeHidden();
  // While processing, the video's file is not fetched.
  expect(served.get('assets/demo.webm') ?? 0).toBe(0);
  update(sessionId, [], [{ key: 'demo', state: 'ready' }]);
  await expect(video).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
  const facts = await video.evaluate((v: HTMLVideoElement) => ({
    paused: v.paused,
    autoplay: v.autoplay,
    controls: v.controls,
    preload: v.preload,
    muted: v.muted,
  }));
  expect(facts).toEqual({
    paused: true,
    autoplay: false,
    controls: true,
    preload: 'metadata',
    muted: false,
  });
  await page.waitForTimeout(600);
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused && v.currentTime === 0)).toBe(true);
  // Click to play: the reader's own gesture on the native play control.
  await playByHand(video);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true);
});

test('media completed later updates in place without restarting an unrelated player', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    update(sessionId, add(VIDEO(), TEXT('Before.'), IMAGE('assets/late.webp')), [
      { key: 'shot', state: 'pending', width: 1000, height: 533 },
    ]),
  );
  const frame = await frameOf(page);
  const video = frame.locator('[data-ak-id="demo"] video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
  await playByHand(video);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0.3);
  await video.evaluate((v) => {
    (v as unknown as { __same: boolean }).__same = true;
  });
  copyFileSync(join(FIXTURES, 'crop-chart.webp'), join(dir, 'assets/late.webp'));
  update(sessionId, [], [{ key: 'shot', state: 'ready' }]);
  // The image is lazy: it loads once the reader scrolls to it.
  await expect.poll(() => stateOf(frame, '[data-ak-id="shot"] img')).toBe('loading');
  await frame.locator('[data-ak-id="shot"]').scrollIntoViewIfNeeded();
  await expect.poll(() => stateOf(frame, '[data-ak-id="shot"] img')).toBe('loaded');
  await shown(
    page,
    update(sessionId, [{ op: 'replace', path: '/blocks/@body/text', value: 'After.' }]),
  );
  await expect(frame.locator('[data-ak-id="body"]')).toContainText('After.');
  const playing = await video.evaluate((v: HTMLVideoElement) => ({
    same: (v as unknown as { __same?: boolean }).__same === true,
    paused: v.paused,
    time: v.currentTime,
  }));
  expect(playing.same).toBe(true);
  expect(playing.paused).toBe(false);
  expect(playing.time).toBeGreaterThan(0.3);
});

test('a missing file shows its alt text in the same box and loads on Try again', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, update(sessionId, add(IMAGE('assets/missing.webp'))));
  const frame = await frameOf(page);
  const panel = frame.locator('[data-ak-id="shot"] .ak-live-media');
  await expect(panel).toHaveAttribute('data-state', 'error');
  await expect(panel).toContainText('Weekly revenue chart');
  await expect(panel).toContainText('This image could not be loaded');
  const box = await panel.boundingBox();
  expect(box?.height).toBeGreaterThan(100);
  // The button is named with the media it retries and described by the failure.
  const retry = panel.getByRole('button', { name: 'Try again Weekly revenue chart' });
  await expect(retry).toHaveAccessibleDescription('This image could not be loaded');
  // Still missing: the panel comes back and keeps the reader's focus.
  await retry.click();
  await expect(panel).toHaveAttribute('data-state', 'error');
  await expect
    .poll(() =>
      frame.evaluate(() => {
        const active = document.activeElement;
        return active === document.body ? 'body' : (active?.className ?? '');
      }),
    )
    .toBe('ak-live-media');
  copyFileSync(join(FIXTURES, 'crop-chart.webp'), join(dir, 'assets/missing.webp'));
  await panel.getByRole('button', { name: /Try again/u }).click();
  await expect.poll(() => stateOf(frame, '[data-ak-id="shot"] img')).toBe('loaded');
  // Focus stays on the media it retried, never falls back to the body.
  expect(
    await frame.evaluate(() => {
      const active = document.activeElement;
      return active !== document.body && active?.matches('[data-ak-id="shot"] img') === true;
    }),
  ).toBe(true);
});

test('an allowlisted remote image survives an intermittent network; a blocked one never loads', async ({
  page,
}) => {
  let calls = 0;
  const bytes = await import('node:fs').then((fs) =>
    fs.readFileSync(join(FIXTURES, 'crop-kpi.webp')),
  );
  await page.route(`${REMOTE}/**`, (route) => {
    calls += 1;
    if (calls === 1) return route.abort('connectionreset');
    return route.fulfill({ status: 200, contentType: 'image/webp', body: bytes });
  });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    update(sessionId, [
      { op: 'add', path: '/policy', value: { network: { allow: ['images'] } } },
      ...add(IMAGE(`${REMOTE}/kpi.webp`)),
    ]),
  );
  const frame = await frameOf(page);
  const panel = frame.locator('[data-ak-id="shot"] .ak-live-media');
  await expect(panel).toHaveAttribute('data-state', 'error');
  await panel.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => stateOf(frame, '[data-ak-id="shot"] img')).toBe('loaded');
  expect(calls).toBe(2);
  // Under deny the compiler emits the static fallback: no element, no request.
  const blocked = await start();
  await page.goto(blocked.previewUrl);
  await shown(page, update(blocked.sessionId, add(IMAGE(`${REMOTE}/other.webp`, 'far'))));
  const second = await frameOf(page);
  await expect(second.locator('[data-ak-id="far"] .ak-media-fallback')).toContainText(
    'Weekly revenue chart',
  );
  await expect(second.locator('[data-ak-id="far"] img')).toHaveCount(0);
  expect(calls).toBe(2);
});

test('a huge video is never prebuffered: only metadata until the reader plays it', async ({
  page,
}) => {
  const huge = join(dir, 'assets/huge.webm');
  copyFileSync(join(FIXTURES, 'walkthrough.webm'), huge);
  truncateSync(huge, 1536 * 1024 * 1024);
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, update(sessionId, add(VIDEO({ src: 'assets/huge.webm' }))));
  const frame = await frameOf(page);
  const video = frame.locator('[data-ak-id="demo"] video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  const bytes = served.get('assets/huge.webm') ?? 0;
  // Bytes the server streamed, socket buffers included: a few MB of a 1.5 GB file.
  expect(bytes).toBeLessThan(32 * 1024 * 1024);
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  test
    .info()
    .annotations.push({ type: 'measure', description: `huge video bytes before play: ${bytes}` });
});

test('revoking access closes the asset route; a reconnect restores media states', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    update(sessionId, add(VIDEO()), [{ key: 'demo', state: 'processing', stage: 'transcoding' }]),
  );
  // Reconnect: a reload rides the cookie and takes the state from the snapshot.
  await page.reload();
  await shown(page, 1);
  const frame = await frameOf(page);
  await expect(frame.locator('[data-ak-id="demo"] .ak-live-media')).toContainText('Transcoding');
  const posterUrl = await frame
    .locator('img.ak-live-media-poster')
    .evaluate((img: HTMLImageElement) => img.src);
  expect((await page.request.get(posterUrl)).status()).toBe(200);
  expect(server.registry.disable('local', sessionId)).toMatchObject({ ok: true });
  await expect(page.locator('#label')).toHaveText('Ended');
  expect((await page.request.get(posterUrl)).status()).toBe(404);
});

test('rapid source replacement leaves one element on the last source and no stale panel', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, update(sessionId, add(IMAGE())));
  const frame = await frameOf(page);
  let revision = 1;
  for (let round = 0; round < 6; round += 1) {
    revision = update(sessionId, [
      {
        op: 'replace',
        path: '/blocks/@shot/src',
        value: round % 2 === 0 ? 'assets/kpi.webp' : `assets/missing-${round}.webp`,
      },
    ]);
  }
  revision = update(sessionId, [
    { op: 'replace', path: '/blocks/@shot/src', value: 'assets/kpi.webp' },
  ]);
  await shown(page, revision);
  await expect.poll(() => stateOf(frame, '[data-ak-id="shot"] img')).toBe('loaded');
  await expect(frame.locator('[data-ak-id="shot"] img')).toHaveCount(1);
  await expect(frame.locator('[data-ak-id="shot"] .ak-live-media')).toHaveCount(0);
  expect(await frame.locator('[data-ak-id="shot"] img').getAttribute('src')).toBe(
    'assets/kpi.webp',
  );
});

test('a broken or empty poster never shows as a broken image', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    update(sessionId, add(VIDEO({ poster: 'assets/no-poster.svg' }), BARE_VIDEO('plain')), [
      { key: 'demo', state: 'pending' },
      { key: 'plain', state: 'pending' },
    ]),
  );
  const frame = await frameOf(page);
  const panel = frame.locator('[data-ak-id="demo"] .ak-live-media');
  await expect(panel).toContainText('Waiting for this video');
  await expect(panel.locator('img')).toHaveCount(0);
  await expect(frame.locator('[data-ak-id="plain"] .ak-live-media img')).toHaveCount(0);
  update(sessionId, [], [{ key: 'demo', state: 'failed', reason: 'timeout' }]);
  await expect(panel).toContainText('Not available: the job timed out');
  await expect(panel).toHaveAttribute('data-state', 'failed');
});

test('reduced motion reveals without animation, and print keeps the honest panel', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    update(sessionId, add(IMAGE('assets/late.webp'), VIDEO()), [
      { key: 'demo', state: 'blocked', reason: 'policy' },
    ]),
  );
  const frame = await frameOf(page);
  copyFileSync(join(FIXTURES, 'crop-chart.webp'), join(dir, 'assets/late.webp'));
  await frame.locator('[data-ak-id="shot"] .ak-live-media button').click();
  await expect.poll(() => stateOf(frame, '[data-ak-id="shot"] img')).toBe('loaded');
  expect(
    await frame.locator('[data-ak-id="shot"] img').evaluate((img) => img.getAnimations().length),
  ).toBe(0);
  await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
  const panel = frame.locator('[data-ak-id="demo"] .ak-live-media');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Blocked: the page's network policy does not allow it");
});

test('no element ever plays by itself, with motion on or off', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, update(sessionId, add(VIDEO(), { ...VIDEO(), id: 'again' })));
  await page.locator('#motion').click();
  await page.waitForTimeout(800);
  const frame = await frameOf(page);
  expect(
    await frame.evaluate(() =>
      [...document.querySelectorAll('video, audio')].some(
        (el) => (el as HTMLMediaElement).autoplay || !(el as HTMLMediaElement).paused,
      ),
    ),
  ).toBe(false);
});

/** The page the panel contrast and placement checks run on. */
function statesPage(sessionId: string): void {
  update(
    sessionId,
    add(
      {
        type: 'hero',
        id: 'intro',
        title: 'Launch review',
        description: 'Media arrives as the agent finishes it.',
      },
      IMAGE('assets/late.webp'),
      VIDEO(),
      IMAGE('assets/missing.webp', 'broken'),
      BARE_VIDEO('cut'),
    ),
    [
      { key: 'shot', state: 'pending', width: 1000, height: 533 },
      { key: 'demo', state: 'processing', stage: 'transcoding' },
      { key: 'cut', state: 'failed', reason: 'timeout' },
    ],
  );
}

/**
 * For every panel's words: the worst contrast against what is behind them
 * (computed colours, composited; over a poster the plate is tried over white
 * and over black), and whether the words touch the middle 40% of the poster,
 * or the pictogram when there is no poster.
 */
const PANEL_FACTS = () => {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  const rgba = (css: string): [number, number, number, number] => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top: number[], under: number[]): number[] => {
    const a = top[3] ?? 1;
    return [0, 1, 2].map((i) => (top[i] ?? 0) * a + (under[i] ?? 0) * (1 - a)).concat(1);
  };
  const lum = (c: number[]) => {
    const [r, g, b] = c.slice(0, 3).map((v) => {
      const x = v / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  const hits = (a: DOMRect, b: DOMRect) =>
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  return [...document.querySelectorAll<HTMLElement>('.ak-live-media')].map((panel) => {
    const poster = panel.querySelector('.ak-live-media-frame');
    const contrast = [
      ...panel.querySelectorAll<HTMLElement>(
        '.ak-live-media-label, .ak-live-media-note, .ak-live-media-retry',
      ),
    ].map((el) => {
      // Background layers from the element up, until an opaque one or the poster.
      const layers: number[][] = [];
      let opaque = false;
      for (let node: HTMLElement | null = el; node; node = node.parentElement) {
        const bg = rgba(getComputedStyle(node).backgroundColor);
        if (bg[3] > 0) layers.push(bg);
        if (bg[3] >= 1 || (poster && node.classList.contains('ak-live-media-text'))) {
          opaque = bg[3] >= 1;
          break;
        }
      }
      const bases = opaque
        ? [[0, 0, 0, 1]]
        : [
            [255, 255, 255, 1],
            [0, 0, 0, 1],
          ];
      const fg = rgba(getComputedStyle(el).color);
      return Math.min(
        ...bases.map((base) => {
          const back = layers.reduceRight((under, layer) => over(layer, under), base);
          return ratio(over(fg, back), back);
        }),
      );
    });
    const text = panel.querySelector('.ak-live-media-text')?.getBoundingClientRect();
    let centre: DOMRect | undefined;
    const mark = poster ?? panel.querySelector('.ak-live-media-glyph');
    if (mark) {
      const r = mark.getBoundingClientRect();
      centre = poster
        ? new DOMRect(r.left + r.width * 0.3, r.top + r.height * 0.3, r.width * 0.4, r.height * 0.4)
        : r;
    }
    return {
      block: panel.closest('[data-ak-id]')?.getAttribute('data-ak-id') ?? '',
      poster: poster !== null,
      contrast: Math.min(...contrast),
      covers: text !== undefined && centre !== undefined && hits(text, centre),
    };
  });
};

test('panel words keep 4.5:1 contrast and stay off the poster in both schemes at every width', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start({ motion: false });
  statesPage(sessionId);
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [1440, 768, 375]) {
      await page.setViewportSize({ width, height: 1100 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(previewUrl);
      await shown(page, 1);
      const frame = await frameOf(page);
      // The broken image is lazy: it fails once the reader reaches it.
      await frame.locator('[data-ak-id="cut"]').scrollIntoViewIfNeeded();
      await expect(frame.locator('[data-ak-id="broken"] .ak-live-media')).toHaveAttribute(
        'data-state',
        'error',
      );
      await expect(frame.locator('.ak-live-media-poster')).toHaveCount(1);
      const facts = await frame.evaluate(PANEL_FACTS);
      expect(facts.map((f) => f.block).sort()).toEqual(['broken', 'cut', 'demo', 'shot']);
      for (const fact of facts) {
        const where = `${fact.block} ${width} ${scheme}`;
        expect(fact.contrast, where).toBeGreaterThanOrEqual(4.5);
        expect(fact.covers, where).toBe(false);
      }
      expect(facts.find((f) => f.block === 'demo')?.poster).toBe(true);
    }
  }
});

test('screenshots of the media states', async ({ page }) => {
  const out = process.env.AK_LIVE_MEDIA_SHOTS;
  test.skip(out === undefined, 'set AK_LIVE_MEDIA_SHOTS=<dir> to capture');
  if (out === undefined) return;
  mkdirSync(out, { recursive: true });
  const { sessionId, previewUrl } = await start({ motion: false });
  statesPage(sessionId);
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of [1440, 768, 375]) {
      await page.setViewportSize({ width, height: 1100 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(previewUrl);
      await shown(page, 1);
      const frame = await frameOf(page);
      await expect(frame.locator('[data-ak-id="cut"] .ak-live-media')).toHaveCount(1);
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(out, `media-${width}-${scheme}.png`), fullPage: false });
      await frame.locator('[data-ak-id="demo"]').scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(out, `media-${width}-${scheme}-video.png`),
        fullPage: false,
      });
      await frame.locator('[data-ak-id="cut"]').scrollIntoViewIfNeeded();
      await expect(frame.locator('[data-ak-id="broken"] .ak-live-media')).toHaveAttribute(
        'data-state',
        'error',
      );
      await page.screenshot({ path: join(out, `media-${width}-${scheme}-failed.png`) });
    }
  }
  writeFileSync(join(out, 'done.txt'), 'ok\n');
});
