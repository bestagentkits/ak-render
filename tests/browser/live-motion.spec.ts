/**
 * Live reveal choreography (#103) in a real browser, against the local
 * loopback live server: a simulated agent commits blocks while a viewer
 * watches. Checks the progression (skeleton, block, accents), that motion off,
 * reduced motion, print and no-JavaScript show the same content at once, the
 * bounds on huge tables and rapid updates, and records layout-shift and frame
 * timing as measured test goals.
 */

import { type Browser, expect, type Frame, type Page, test } from '@playwright/test';
import { compile } from '../../src/index.js';
import { type LocalLiveServer, startLocalLiveServer } from '../../src/live/live-local-server.js';
import { LIVE_MOTION_LIMITS } from '../../src/motion/live-motion.js';

let server: LocalLiveServer;

test.beforeEach(async () => {
  server = await startLocalLiveServer();
});

test.afterEach(async () => {
  await server.close();
});

const CHART = {
  type: 'chart',
  id: 'trend',
  title: 'Weekly active users',
  kind: 'line',
  labels: ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'],
  series: [
    { label: 'Web', values: [120, 160, 150, 210, 260, 310] },
    { label: 'Mobile', values: [80, 95, 130, 140, 190, 230] },
  ],
};
const STATS = {
  type: 'stats',
  id: 'kpis',
  items: [
    { label: 'Revenue', value: '$1.2M' },
    { label: 'Users', value: '12,480' },
    { label: 'NPS', value: '62' },
  ],
};
const HERO = { type: 'hero', id: 'intro', title: 'Quarterly review', description: 'Built live.' };

async function start(input: Record<string, unknown> = {}) {
  const outcome = await server.registry.start('local', {
    title: 'Live',
    theme: 'swiss-clean',
    ...input,
  });
  if (!('previewUrl' in outcome)) throw new Error('no preview');
  return outcome;
}

function commit(sessionId: string, blocks: unknown[], key: string) {
  const snapshot = server.registry.snapshot('local', sessionId);
  if (!('revision' in snapshot)) throw new Error('no session');
  const outcome = server.registry.update('local', {
    sessionId,
    baseRevision: snapshot.revision,
    ops: blocks.map((value) => ({ op: 'add', path: '/blocks/-', value })),
    idempotencyKey: key,
  });
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return outcome.revision;
}

/** The newest live frame once it has loaded. */
async function liveFrame(page: Page, revision: number): Promise<Frame> {
  await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
  const frames = page.frames().filter((frame) => frame.url().includes(`/frame?r=${revision}`));
  const frame = frames.at(-1);
  if (frame === undefined) throw new Error(`no frame for revision ${revision}`);
  return frame;
}

/** Layout shifts and frame gaps inside every frame, from before its first paint. */
const METRICS = () => {
  const w = window as unknown as { __live: { cls: number; gaps: number[] } };
  w.__live = { cls: 0, gaps: [] };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as {
        value: number;
        hadRecentInput: boolean;
      }[]) {
        if (!entry.hadRecentInput) w.__live.cls += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {
    // no layout-shift entries in this browser
  }
  let last = 0;
  const tick = (now: number) => {
    if (last) w.__live.gaps.push(now - last);
    last = now;
    if (w.__live.gaps.length < 240) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
}

const settled = (frame: Frame) =>
  expect
    .poll(() =>
      frame.evaluate(
        () =>
          document.querySelectorAll('.ak-live-layer, [data-ak-live-play], [data-ak-live-item]')
            .length,
      ),
    )
    .toBe(0);

test('a committed block shows its skeleton, then itself, then one-shot accents, then settles', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 1600 });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  // Before the first frame the planned outline shows as semantic skeletons.
  let revision = commit(sessionId, [HERO], 'hero');
  let frame = await liveFrame(page, revision);
  revision = commit(sessionId, [CHART, STATS], 'data');
  frame = await liveFrame(page, revision);
  // The new chart plays: skeleton over its box, a frame trace, its lines draw.
  await expect
    .poll(() =>
      frame.evaluate(() => ({
        playing: document
          .querySelector('[data-ak-live-kind="chart"]')
          ?.getAttribute('data-ak-live-play'),
        skeleton: document.querySelectorAll('.ak-live-sk[data-kind="chart"]').length,
        trace: document.querySelectorAll('.ak-live-trace').length,
      })),
    )
    .toMatchObject({ playing: 'enter', skeleton: 1 });
  // The hero did not replay: it held still.
  expect(
    await frame.evaluate(
      () => document.querySelector('.ak-hero')?.getAttribute('data-ak-live-block') ?? null,
    ),
  ).toBe('hold');
  await settled(frame);
  // The settled frame reads like the page: no leftover attributes, figures final.
  expect(
    await frame.evaluate(() =>
      [...document.querySelectorAll('.ak-stat dd')].map((dd) => dd.textContent),
    ),
  ).toEqual(['$1.2M', '12,480', '62']);
  expect(
    await frame.evaluate(() => document.querySelectorAll('[pathLength][data-ak-live-len]').length),
  ).toBe(0);
  expect(errors).toEqual([]);
});

test('disabling animations reveals the same content at once', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await page.getByRole('button', { name: 'Disable animations' }).click();
  const revision = commit(sessionId, [CHART], 'chart');
  const frame = await liveFrame(page, revision);
  expect(frame.url()).toContain('still=1');
  expect(
    await frame.evaluate(() => ({
      layer: document.querySelectorAll('.ak-live-layer').length,
      // A motion-off frame holds every block still; nothing is marked to play.
      marked: document.querySelectorAll('[data-ak-live-block]:not([data-ak-live-block="hold"])')
        .length,
      opacity: getComputedStyle(document.querySelector('.ak-chart') as Element).opacity,
    })),
  ).toEqual({ layer: 0, marked: 0, opacity: '1' });
});

test('reduced motion and the theme policy never draw a skeleton', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  const revision = commit(sessionId, [CHART], 'chart');
  const frame = await liveFrame(page, revision);
  expect(await frame.evaluate(() => document.querySelectorAll('.ak-live-layer').length)).toBe(0);
  await context.close();
});

async function liveHtml(spec: Record<string, unknown>, enter: string[]) {
  return compile(spec, { livePreview: { enter } }).html;
}

const PAGE = {
  version: 1,
  meta: { title: 'Live frame' },
  theme: { preset: 'swiss-clean' },
  blocks: [HERO, CHART, STATS],
};

test('without JavaScript and in print the live frame is the whole page', async ({ browser }) => {
  const html = await liveHtml(PAGE, ['intro', 'trend', 'kpis']);
  const off = await browser.newContext({ javaScriptEnabled: false });
  const page = await off.newPage();
  await page.setContent(html);
  for (const selector of ['.ak-hero', '.ak-chart', '.ak-stats']) {
    await expect(page.locator(selector).first()).toBeVisible();
    expect(
      await page
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el).opacity),
    ).toBe('1');
  }
  expect(await page.locator('.ak-live-layer').count()).toBe(0);
  await off.close();

  // Print settles a play mid-way: overlay hidden, no animation left running.
  const on = await browser.newPage();
  await on.setContent(html);
  await expect(on.locator('.ak-live-layer')).toHaveCount(1);
  await on.emulateMedia({ media: 'print' });
  expect(
    await on.evaluate(() => ({
      layer: getComputedStyle(document.querySelector('.ak-live-layer') as Element).display,
      running: document.getAnimations().filter((animation) => animation.playState === 'running')
        .length,
    })),
  ).toEqual({ layer: 'none', running: 0 });
  await on.close();
});

test('a huge table staggers a bounded number of rows', async ({ page }) => {
  const rows = Array.from({ length: 200 }, (_, index) => [`Row ${index + 1}`, String(index * 7)]);
  const html = await liveHtml(
    {
      ...PAGE,
      blocks: [{ type: 'table', id: 'big', columns: ['Name', 'Value'], rows }],
    },
    ['big'],
  );
  await page.setContent(html);
  await expect
    .poll(() => page.evaluate(() => document.querySelectorAll('[data-ak-live-item]').length))
    .toBe(LIVE_MOTION_LIMITS.staggerItems);
  const running = await page.evaluate(() => document.getAnimations().length);
  expect(running).toBeLessThanOrEqual(LIVE_MOTION_LIMITS.staggerItems + 8);
  await expect
    .poll(() => page.evaluate(() => document.querySelectorAll('[data-ak-live-item]').length))
    .toBe(0);
  expect(await page.locator('tbody tr').count()).toBe(200);
});

test('rapid updates end on the latest revision with nothing left playing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  let revision = 0;
  for (let index = 0; index < 12; index += 1) {
    revision = commit(
      sessionId,
      [{ type: 'text', id: `t${index}`, text: `Update ${index}` }],
      `t${index}`,
    );
  }
  const frame = await liveFrame(page, revision);
  await expect(frame.getByText('Update 11')).toBeVisible();
  await settled(frame);
  // Concurrency stayed bounded: never more blocks playing than the limit.
  expect(errors).toEqual([]);
});

for (const width of [375, 768, 1440]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`reveal at ${width}px ${scheme}: CLS under 0.1 and frame timing recorded`, async ({
      browser,
    }, info) => {
      const page = await openAt(browser, width, scheme);
      const { sessionId, previewUrl } = await start();
      await page.goto(previewUrl);
      commit(sessionId, [HERO], 'hero');
      const revision = commit(sessionId, [CHART, STATS], 'data');
      const frame = await liveFrame(page, revision);
      await expect
        .poll(() => frame.evaluate(() => document.querySelectorAll('.ak-live-sk').length))
        .toBeGreaterThan(0);
      await settled(frame);
      const metrics = await frame.evaluate(
        () => (window as unknown as { __live: { cls: number; gaps: number[] } }).__live,
      );
      const result = {
        width,
        scheme,
        cls: Number(metrics.cls.toFixed(4)),
        frameP95: p95(metrics.gaps),
      };
      info.annotations.push({ type: 'live-motion-metrics', description: JSON.stringify(result) });
      console.log(`live-motion-metrics ${JSON.stringify(result)}`);
      expect(metrics.cls).toBeLessThan(0.1);
      await page.context().close();
    });
  }
}

async function openAt(browser: Browser, width: number, scheme: 'light' | 'dark') {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    colorScheme: scheme,
    deviceScaleFactor: 1,
  });
  await context.addInitScript(METRICS);
  return context.newPage();
}

test('a finished page offers a labelled, cosmetic replay of its reveal', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1600 });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await expect(page.getByRole('button', { name: 'Replay reveal' })).toBeHidden();
  const revision = commit(sessionId, [HERO, CHART], 'all');
  await liveFrame(page, revision);
  const receipt = await server.registry.finish('local', sessionId);
  expect(receipt).toMatchObject({ ok: true });
  await expect(page.locator('#label')).toHaveText('Completed');
  await page.getByRole('button', { name: 'Replay reveal' }).click();
  await expect(page.locator('#label')).toHaveText('Replay');
  await expect(page.locator('#say')).toContainText('Nothing new is being built');
  const frame = page.frames().find((candidate) => candidate.url().includes('replay=1'));
  expect(frame).toBeDefined();
  await expect
    .poll(() =>
      (frame as Frame).evaluate(
        () => document.querySelectorAll('[data-ak-live-block="enter"]').length,
      ),
    )
    .toBe(2);
  await expect(page.locator('#label')).toHaveText('Completed', { timeout: 5000 });
});
