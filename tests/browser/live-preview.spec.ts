/**
 * The live preview shell in a real browser, against the local loopback
 * server: a simulated long-running agent commits blocks while a viewer
 * watches, pauses, disables animations and reconnects.
 */

import { expect, type Page, type Request, test } from '@playwright/test';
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

/** The event stream route, with or without a resume cursor. */
const eventsUrl = (url: URL) => url.pathname.endsWith('/events');
/** An EventSource request, as opposed to the shell's own probes. */
const isEventSource = (request: Request) =>
  request.method() === 'GET' && (request.headers().accept ?? '').includes('text/event-stream');

/** Every request to the session's routes, in order, with its time. */
function trackEvents(page: Page): { method: string; source: boolean; url: string; at: number }[] {
  const seen: { method: string; source: boolean; url: string; at: number }[] = [];
  page.on('request', (request) => {
    if (!eventsUrl(new URL(request.url()))) return;
    seen.push({
      method: request.method(),
      source: isEventSource(request),
      url: request.url(),
      at: Date.now(),
    });
  });
  return seen;
}

/**
 * Before the shell runs: pin Math.random (the retry jitter) when given, record
 * every setTimeout delay, keep each EventSource, and record every text the
 * announcer region and the status label take.
 */
async function instrument(page: Page, random?: number) {
  await page.addInitScript((value) => {
    const w = window as unknown as Record<string, unknown>;
    if (value !== null) Math.random = () => value;
    const delays: number[] = [];
    w.__delays = delays;
    const timeout = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, ms?: number, ...rest: unknown[]) => {
      delays.push(Number(ms) || 0);
      return timeout(handler, ms, ...rest);
    }) as typeof window.setTimeout;
    const sources: EventSource[] = [];
    w.__sources = sources;
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        sources.push(this);
      }
    };
    const said: string[] = [];
    const labels: string[] = [];
    w.__said = said;
    w.__labels = labels;
    document.addEventListener('DOMContentLoaded', () => {
      const watch = (id: string, into: string[]) => {
        const node = document.getElementById(id);
        if (!node) return;
        new MutationObserver((records) => {
          for (const _record of records) into.push(node.textContent ?? '');
        }).observe(node, { childList: true, characterData: true, subtree: true });
      };
      watch('say', said);
      watch('label', labels);
    });
  }, random ?? null);
}

const recorded = (page: Page, name: '__delays' | '__said' | '__labels') =>
  page.evaluate((key) => [...((window as unknown as Record<string, unknown[]>)[key] ?? [])], name);

/** Close the open stream the way a refused reconnect does: for good, with an error. */
const dropStream = (page: Page) =>
  page.evaluate(() => {
    const sources = (window as unknown as { __sources: EventSource[] }).__sources;
    const source = sources[sources.length - 1];
    source?.close();
    source?.dispatchEvent(new Event('error'));
  });

const gapsOf = (times: number[]) => times.slice(1).map((at, index) => at - (times[index] ?? at));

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
  await page.route(eventsUrl, async (route) => {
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
  test.setTimeout(120_000);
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
  await instrument(late);
  await late.goto(previewUrl);
  await expect(late.locator('#label')).toHaveText('Too many viewers');
  await expect(late.locator('#say')).toContainText('as many viewers as it allows');
  await expect(late.getByRole('heading', { name: 'Preview unavailable' })).toHaveCount(0);
  // Waiting at the cap retries every 10-15 s; the wait is said once, not once per try.
  const tries = trackEvents(late);
  await late.waitForTimeout(31_000);
  expect(tries.filter((entry) => !entry.source).length).toBeGreaterThanOrEqual(2);
  const said = (await recorded(late, '__said')) as string[];
  expect(said.filter((text) => text.includes('as many viewers'))).toHaveLength(1);
  const labels = (await recorded(late, '__labels')) as string[];
  expect(labels.filter((text) => text === 'Too many viewers')).toHaveLength(1);
  await expect(late.locator('#label')).toHaveText('Too many viewers');
  await contexts[0]?.close();
  // The cap answers retry-after: 10, so the late viewer joins on its next try.
  await expect(late.locator('#label')).toHaveText('Live', { timeout: 30_000 });
  await expect(frame(late).getByText('Crowded page')).toBeVisible();
  for (const context of [...contexts.slice(1), lateContext]) await context.close();
});

test('a proxy that answers the stream with a page cannot start a reconnect storm', async ({
  page,
}) => {
  test.setTimeout(30_000);
  const { previewUrl } = await start();
  await instrument(page, 0.5);
  // A captive portal or a proxy that breaks only text/event-stream: the
  // stream gets a 200 page, while the probe gets through.
  await page.route(eventsUrl, async (route) => {
    if (isEventSource(route.request())) {
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Portal</p>' });
      return;
    }
    await route.continue();
  });
  const seen = trackEvents(page);
  await page.goto(previewUrl);
  await page.waitForTimeout(10_000);
  const streams = seen.filter((entry) => entry.source).map((entry) => entry.at);
  const probes = seen.filter((entry) => !entry.source);
  expect(streams.length).toBeGreaterThanOrEqual(3);
  expect(streams.length).toBeLessThanOrEqual(5);
  expect(probes.length).toBeLessThanOrEqual(5);
  const gaps = gapsOf(streams);
  for (const [index, gap] of gaps.entries())
    if (index > 0) expect(gap).toBeGreaterThan(gaps[index - 1] ?? 0);
  await expect(page.locator('#label')).toHaveText('Reconnecting');
  await expect(page.getByRole('heading', { name: 'Preview unavailable' })).toHaveCount(0);
});

test('repeated refusals back off with growing gaps, then the stream recovers', async ({ page }) => {
  test.setTimeout(30_000);
  const { sessionId, previewUrl } = await start();
  await instrument(page, 0);
  let refusals = 4;
  await page.route(eventsUrl, async (route) => {
    if (refusals > 0) {
      refusals -= 1;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.continue();
  });
  const seen = trackEvents(page);
  await page.goto(previewUrl);
  const revision = commit(sessionId, 0, 'a', 'After four refusals');
  await expect(frame(page).getByText('After four refusals')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
  await expect(page.locator('#label')).toHaveText('Live');
  // The stream, three refused probes, the passing probe, then the stream again.
  const times = seen.map((entry) => entry.at);
  expect(seen.map((entry) => (entry.source ? 'stream' : 'probe'))).toEqual([
    'stream',
    'probe',
    'probe',
    'probe',
    'probe',
    'stream',
  ]);
  // Jitter pinned to its low end: 0.5, 1, 2 then 4 s between tries.
  const gaps = gapsOf(times.slice(1));
  for (const [index, expected] of [500, 1000, 2000, 4000].entries()) {
    expect(gaps[index]).toBeGreaterThanOrEqual(expected - 50);
    expect(gaps[index]).toBeLessThan(expected + 1000);
  }
});

test('the retry wait is jittered and never shorter than retry-after', async ({ browser }) => {
  test.setTimeout(30_000);
  const { previewUrl } = await start();
  for (const [random, low, high] of [
    [0, 10_000, 10_000],
    [0.999, 14_900, 15_000],
  ] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await instrument(page, random);
    await page.route(eventsUrl, (route) =>
      route.fulfill({
        status: 429,
        contentType: 'application/json',
        headers: { 'retry-after': '10' },
        body: JSON.stringify({ code: 'LIVE_LIMIT', message: 'at most 16 viewers per session' }),
      }),
    );
    await page.goto(previewUrl);
    await expect(page.locator('#label')).toHaveText('Too many viewers');
    const waits = ((await recorded(page, '__delays')) as number[]).filter((ms) => ms >= 500);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(low);
    expect(waits[0]).toBeLessThanOrEqual(high);
    await context.close();
  }
});

test('a probe answered 404 ends the preview', async ({ page }) => {
  const { previewUrl } = await start();
  await page.route(eventsUrl, async (route) => {
    if (isEventSource(route.request())) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  await page.goto(previewUrl);
  await expect(page.getByRole('heading', { name: 'Preview unavailable' })).toBeVisible();
  await expect(page.locator('#label')).toHaveText('No access');
});

for (const how of ['cancel', 'expiry'] as const) {
  test(`a session that ends by ${how} while the viewer waits gets no further request`, async ({
    page,
  }) => {
    test.setTimeout(30_000);
    let clock = Date.parse('2026-12-15T12:00:00.000Z');
    await server.close();
    server = await startLocalLiveServer({ clock: () => new Date(clock) });
    const { sessionId, previewUrl, expiresAt } = await start();
    await instrument(page, 0);
    let refusing = true;
    await page.route(eventsUrl, async (route) => {
      if (refusing) {
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
        return;
      }
      await route.continue();
    });
    const seen = trackEvents(page);
    await page.goto(previewUrl);
    await expect.poll(() => seen.filter((entry) => !entry.source).length).toBe(2);
    if (how === 'cancel') server.registry.cancel('local', sessionId);
    else clock = Date.parse(expiresAt) + 1000;
    refusing = false;
    await expect(page.getByRole('heading', { name: 'Preview unavailable' })).toBeVisible({
      timeout: 10_000,
    });
    const settled = seen.length;
    const others: string[] = [];
    page.on('request', (request) => others.push(request.url()));
    await page.waitForTimeout(5_000);
    expect(seen.length).toBe(settled);
    expect(others).toEqual([]);
  });
}

test('a stream reopened after a refusal resumes after the last event, without old announcements', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await instrument(page);
  await page.goto(previewUrl);
  const first = server.registry.update('local', {
    sessionId,
    baseRevision: 0,
    ops: [
      {
        op: 'add',
        path: '/blocks/-',
        value: { type: 'image', id: 'shot', src: 'assets/shot.webp', alt: 'Harbour photo' },
      },
    ],
    media: [{ key: 'shot', state: 'pending', width: 1000, height: 533 }],
    idempotencyKey: 'shot',
  });
  if (!first.ok) throw new Error(JSON.stringify(first));
  await expect(page.locator('#rev')).toHaveText(`Revision ${first.revision}`);
  const report = server.registry.update('local', {
    sessionId,
    baseRevision: first.revision,
    ops: [],
    media: [{ key: 'shot', state: 'processing' }],
    idempotencyKey: 'processing',
  });
  if (!report.ok) throw new Error(JSON.stringify(report));
  await expect(page.locator('#say')).toHaveText('Harbour photo is processing');
  await page.evaluate(() => {
    (window as unknown as { __said: string[] }).__said.length = 0;
  });
  // The probe is a HEAD, and it opens no stream while it asks.
  const streams = () => server.registry.viewerSession(sessionId)?.streams.open;
  const probes: { method: string; before: number | undefined; after?: number | undefined }[] = [];
  await page.route(eventsUrl, async (route) => {
    if (isEventSource(route.request())) {
      await route.continue();
      return;
    }
    const probe: { method: string; before: number | undefined; after?: number | undefined } = {
      method: route.request().method(),
      before: streams(),
    };
    const response = await route.fetch();
    probe.after = streams();
    probes.push(probe);
    await route.fulfill({ response });
  });
  await expect.poll(streams).toBe(1);
  await dropStream(page);
  await expect.poll(() => probes.length).toBe(1);
  expect(probes[0]?.method).toBe('HEAD');
  // The dropped stream may finish closing on the server while the probe is in
  // flight, so the count can fall; the probe itself must never raise it.
  expect(probes[0]?.after ?? 0).toBeLessThanOrEqual(probes[0]?.before ?? 0);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __sources: EventSource[] }).__sources.length),
    )
    .toBe(2);
  const urls = await page.evaluate(() =>
    (window as unknown as { __sources: EventSource[] }).__sources.map((source) => source.url),
  );
  expect(urls).toHaveLength(2);
  expect(new URL(urls[0] ?? '').search).toBe('');
  expect(new URL(urls[1] ?? '').searchParams.get('cursor')).toMatch(/^[1-9]\d*$/u);
  await expect(page.locator('#label')).toHaveText('Live');
  const next = commit(sessionId, report.revision, 'after', 'After the reopen');
  await expect(frame(page).getByText('After the reopen')).toBeVisible();
  await expect(page.locator('#rev')).toHaveText(`Revision ${next}`);
  const said = (await recorded(page, '__said')) as string[];
  expect(said.some((text) => text.includes('Harbour photo'))).toBe(false);
});

test('a paused viewer still reads Paused once its stream recovers', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await instrument(page);
  await page.goto(previewUrl);
  commit(sessionId, 0, 'a', 'Before the pause');
  await expect(frame(page).getByText('Before the pause')).toBeVisible();
  await page.getByRole('button', { name: 'Pause updates' }).click();
  await expect(page.locator('#label')).toHaveText('Paused');
  let refusals = 1;
  await page.route(eventsUrl, async (route) => {
    if (refusals > 0 && isEventSource(route.request())) {
      refusals -= 1;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.continue();
  });
  const opened = () =>
    page.evaluate(
      () =>
        (window as unknown as { __sources: EventSource[] }).__sources.filter(
          (source) => source.readyState === EventSource.OPEN,
        ).length,
    );
  await dropStream(page);
  // The reopen is refused once, probed, then opened after the backoff.
  await expect.poll(opened, { timeout: 15_000 }).toBe(1);
  await expect(page.locator('#label')).toHaveText('Paused');
  await expect(page.locator('#pause')).toHaveAttribute('aria-pressed', 'true');
});
