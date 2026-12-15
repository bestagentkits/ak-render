/**
 * Live preview performance budgets (#106), measured in a real browser against
 * the local loopback server. Tagged `@perf`: the default browser projects skip
 * it, because timings on shared CI runners are noise that would either flake
 * or force budgets too loose to mean anything. Run it on a quiet machine:
 *
 *   pnpm bench:live
 *
 * which writes `docs/artifacts/live-preview-perf.{json,md}`, only after a full
 * run where every measurement below was taken and every test passed (a
 * `--grep` subset or a failure leaves the committed artifact alone). Measured, per
 * network condition:
 * - cold: commit to first visible block (the first whole frame);
 * - warm: commit to visible for in-place updates (p50, p95, max), whole
 *   frames loaded and requests per revision, missing revisions;
 * - layout shift, long tasks and the frame-gap p95 in the open preview;
 * - browser JS heap, DOM nodes and listeners before and after the warm run;
 * - media: a `ready` report to a decoded, visible image;
 * - server: heap per open session and streams per viewer.
 * Budgets asserted (stated test goals, local Chromium): warm p95 < 400 ms
 * unthrottled, CLS < 0.1, no missing revision, no whole frame for a plain
 * text update. Throttled numbers are recorded, not gated.
 */

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { type CDPSession, expect, type Frame, type Page, test } from '@playwright/test';
import type { LiveMediaReport } from '../../src/live/live-contract.js';
import { createLiveAssetReader } from '../../src/live/live-local-assets.js';
import { type LocalLiveServer, startLocalLiveServer } from '../../src/live/live-local-server.js';

const FIXTURES = resolve('fixtures/pages/assets');
const WARM_COMMITS = Number(process.env.AK_LIVE_PERF_COMMITS ?? 30);
const MEDIA_RUNS = 5;
const WRITE = process.env.npm_lifecycle_event?.startsWith('bench:live') === true;

/** Network conditions, as Chrome DevTools presets describe them. */
const CONDITIONS = {
  unthrottled: undefined,
  'fast-4g': {
    latency: 60,
    downloadThroughput: (9 * 1024 * 1024) / 8,
    uploadThroughput: (1.5 * 1024 * 1024) / 8,
  },
  'slow-4g': {
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  },
} as const;
type Condition = keyof typeof CONDITIONS;

const results: Record<string, unknown> = {};
/** Every result the artifact needs; a partial run never overwrites it. */
const REQUIRED_RESULTS = [...(Object.keys(CONDITIONS) as Condition[]), 'media', 'server'];
let failed = false;

let server: LocalLiveServer;
let dir: string;

test.describe.configure({ mode: 'serial' });

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ak-live-perf-'));
  mkdirSync(join(dir, 'assets'));
  server = await startLocalLiveServer({ assets: createLiveAssetReader(dir) });
});

test.afterEach(async () => {
  const info = test.info();
  if (info.status !== info.expectedStatus) failed = true;
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

test.afterAll(() => {
  if (!WRITE) return;
  const missing = REQUIRED_RESULTS.filter((name) => results[name] === undefined);
  if (failed || missing.length > 0) {
    console.warn(
      `live perf: artifact not written (${failed ? 'a test failed' : `missing ${missing.join(', ')}`})`,
    );
    return;
  }
  const report = {
    schema: 'ak-render.live-perf/v1',
    date: new Date().toISOString().slice(0, 10),
    environment: {
      browser: 'Chromium (Playwright, headless)',
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      cpus: `${cpus().length} × ${cpus()[0]?.model ?? 'unknown'}`,
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      viewport: '1280x720, deviceScaleFactor 1',
      server: 'local loopback live server (ak-render mcp --live), same process as the test',
    },
    budgets: {
      warmP95Ms: 400,
      cls: 0.1,
      missingRevisions: 0,
      wholeFramesForTextUpdates: 0,
    },
    results,
  };
  const out = resolve('docs/artifacts');
  writeFileSync(join(out, 'live-preview-perf.json'), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(out, 'live-preview-perf.md'), markdown(report));
});

async function start() {
  const outcome = await server.registry.start('perf', { title: 'Perf', theme: 'swiss-clean' });
  if (!('previewUrl' in outcome)) throw new Error('no preview');
  return outcome;
}

let keys = 0;
function update(sessionId: string, ops: unknown[], media?: LiveMediaReport[]): number {
  const snapshot = server.registry.snapshot('perf', sessionId);
  if (!('revision' in snapshot)) throw new Error('no session');
  keys += 1;
  const outcome = server.registry.update('perf', {
    sessionId,
    baseRevision: snapshot.revision,
    ops,
    idempotencyKey: `p${keys}`,
    ...(media === undefined ? {} : { media }),
  });
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return outcome.revision;
}
const add = (...blocks: unknown[]) =>
  blocks.map((value) => ({ op: 'add', path: '/blocks/-', value }));

/** A realistic report page: header, figures, a chart, a table and prose. */
function basePage(): unknown[] {
  const rows = Array.from({ length: 40 }, (_, index) => [
    `Region ${index + 1}`,
    `${(index * 1.7) % 9}%`,
  ]);
  return [
    { type: 'hero', id: 'hero', title: 'Quarterly operations review' },
    {
      type: 'stats',
      id: 'kpis',
      items: [
        { label: 'Revenue', value: '$4.2M' },
        { label: 'Margin', value: '3.1%' },
        { label: 'Customers', value: '1,284' },
      ],
    },
    {
      type: 'chart',
      id: 'trend',
      title: 'Weekly revenue',
      kind: 'line',
      labels: ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'],
      series: [{ label: 'Revenue', values: [3.1, 3.4, 3.9, 4.2, 4.0, 4.4] }],
    },
    { type: 'table', id: 'regions', columns: ['Region', 'Margin'], rows },
    ...Array.from({ length: 6 }, (_, index) => ({
      type: 'text',
      id: `p${index}`,
      text: `Paragraph ${index}: the operations team closed the quarter with steady demand and lower churn.`,
    })),
  ];
}

/** Observers inside every frame, installed before any script of the page. */
const OBSERVE = () => {
  const w = window as unknown as {
    __perf: { cls: number; longTasks: number; longTaskMs: number; gaps: number[] };
  };
  w.__perf = { cls: 0, longTasks: 0, longTaskMs: 0, gaps: [] };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as {
        value: number;
        hadRecentInput: boolean;
      }[]) {
        if (!entry.hadRecentInput) w.__perf.cls += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        w.__perf.longTasks += 1;
        w.__perf.longTaskMs += entry.duration;
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    // an observer this browser lacks
  }
  let last = 0;
  const tick = (now: number) => {
    if (last !== 0 && w.__perf.gaps.length < 20000) w.__perf.gaps.push(now - last);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

type PerfState = { cls: number; longTasks: number; longTaskMs: number; gaps: number[] };

/** The shown frame; during a swap the old one may already be gone, so ask again. */
async function frameOf(page: Page): Promise<Frame> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const handle = await page.locator('#stage iframe:not(.incoming)').last().elementHandle();
    const inner = await handle?.contentFrame().catch(() => null);
    if (inner) return inner;
    await page.waitForTimeout(50);
  }
  throw new Error('no frame');
}

/** When the block with this id is in the frame's DOM, by the browser's clock. */
async function visibleAt(page: Page, id: string): Promise<number> {
  const inner = await frameOf(page);
  const handle = await inner.waitForFunction(
    (key) => (document.querySelector(`[data-ak-id="${key}"]`) === null ? false : Date.now()),
    id,
    { polling: 'raf', timeout: 15_000 },
  );
  return (await handle.jsonValue()) as number;
}

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, index)] ?? 0);
}

async function metrics(cdp: CDPSession): Promise<Record<string, number>> {
  // Detached nodes and dead listeners count until a collection, so collect first.
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics: list } = (await cdp.send('Performance.getMetrics')) as {
    metrics: { name: string; value: number }[];
  };
  const pick = (name: string) => list.find((entry) => entry.name === name)?.value ?? 0;
  return {
    jsHeapMb: Math.round((pick('JSHeapUsedSize') / 1024 / 1024) * 10) / 10,
    nodes: pick('Nodes'),
    listeners: pick('JSEventListeners'),
    frames: pick('Frames'),
  };
}

for (const condition of Object.keys(CONDITIONS) as Condition[]) {
  test(`commit to visible, ${condition} @perf`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(OBSERVE);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const network = CONDITIONS[condition];
    if (network !== undefined) {
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, ...network });
    }
    const requests = { patch: 0, frame: 0, other: 0 };
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/patch')) requests.patch += 1;
      else if (path.endsWith('/frame')) requests.frame += 1;
      else requests.other += 1;
    });

    const { sessionId, previewUrl } = await start();
    const opened = Date.now();
    await page.goto(previewUrl);
    await expect(page.locator('#label')).toHaveText('Live');
    const shellReadyMs = Date.now() - opened;

    // Cold: the first commit loads the first whole frame.
    const coldStart = Date.now();
    update(sessionId, add(...basePage()));
    const coldMs = (await visibleAt(page, 'p5')) - coldStart;
    await expect(page.locator('#rev')).toHaveText('Revision 1');
    await page.waitForTimeout(1200);
    const before = await metrics(cdp);
    const framesBefore = requests.frame;
    const patchesBefore = requests.patch;
    const inner = await frameOf(page);
    await inner.evaluate(() => {
      const w = window as unknown as { __perf: PerfState };
      w.__perf.cls = 0;
      w.__perf.longTasks = 0;
      w.__perf.longTaskMs = 0;
      w.__perf.gaps = [];
    });

    // Warm: one new block per commit, at the agent's pace (one every 150 ms).
    const latencies: number[] = [];
    let middle: Record<string, number> = {};
    let revision = 1;
    for (let index = 0; index < WARM_COMMITS; index += 1) {
      const id = `w${index}`;
      const t0 = Date.now();
      revision = update(
        sessionId,
        index % 3 === 2
          ? [
              {
                op: 'replace',
                path: '/blocks/@kpis/items/0/value',
                value: `$${(4.2 + index / 10).toFixed(1)}M`,
              },
              ...add({ type: 'text', id, text: `Update ${index}` }),
            ]
          : add({ type: 'text', id, text: `Update ${index}: a finding the agent just validated.` }),
      );
      latencies.push((await visibleAt(page, id)) - t0);
      await page.waitForTimeout(150);
      if (index === Math.floor(WARM_COMMITS / 2) - 1) middle = await metrics(cdp);
    }
    await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
    const final = await frameOf(page);
    const missing = [];
    for (let index = 0; index < WARM_COMMITS; index += 1) {
      if ((await final.locator(`[data-ak-id="w${index}"]`).count()) !== 1) missing.push(index);
    }
    const perf = (await final.evaluate(
      () => (window as unknown as { __perf: PerfState }).__perf,
    )) as PerfState;
    const warmFrames = requests.frame - framesBefore;
    const after = await metrics(cdp);
    // The same revision loaded fresh as a whole frame (the motion-off variant):
    // what an in-place session should hold, so growth beyond it would be a leak.
    await page.getByRole('button', { name: 'Disable animations' }).click();
    await expect(page.locator('#stage iframe')).toHaveCount(1);
    await (await frameOf(page)).locator(`[data-ak-id="w${WARM_COMMITS - 1}"]`).waitFor();
    await page.waitForTimeout(600);
    const fresh = await metrics(cdp);
    const shellLong = (await page.evaluate(
      () => (window as unknown as { __perf: PerfState }).__perf,
    )) as PerfState;

    const result = {
      shellReadyMs,
      coldFirstFrameMs: coldMs,
      warm: {
        commits: WARM_COMMITS,
        p50Ms: quantile(latencies, 0.5),
        p95Ms: quantile(latencies, 0.95),
        maxMs: Math.max(...latencies),
        wholeFrames: warmFrames,
        patchRequests: requests.patch - patchesBefore,
        missingRevisions: missing.length,
      },
      frame: {
        cls: Math.round(perf.cls * 10000) / 10000,
        longTasks: perf.longTasks + shellLong.longTasks,
        longTaskMs: Math.round(perf.longTaskMs + shellLong.longTaskMs),
        frameGapP95Ms: Math.round(quantile(perf.gaps, 0.95) * 10) / 10,
      },
      browser: { before, middle, after, fresh },
    };
    results[condition] = result;
    console.log('live-perf', condition, JSON.stringify(result));
    test.info().annotations.push({ type: 'measure', description: JSON.stringify(result) });

    expect(missing).toEqual([]);
    expect(result.frame.cls).toBeLessThan(0.1);
    // A plain text update is always reconciled in place.
    expect(result.warm.wholeFrames).toBe(0);
    if (condition === 'unthrottled') expect(result.warm.p95Ms).toBeLessThan(400);
    // Listeners do not accumulate per update. The reconcile and choreography
    // runtimes add a fixed set once in-place updates start: measured at 10, 30
    // and 90 commits the growth stayed at 13 to 15, so a bound independent of
    // the run length catches a per-update leak.
    expect((after.listeners ?? 0) - (before.listeners ?? 0)).toBeLessThanOrEqual(25);
  });
}

test('media: a ready report to a decoded, visible image @perf', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const timings: number[] = [];
  for (let run = 0; run < MEDIA_RUNS; run += 1) {
    const { sessionId, previewUrl } = await start();
    await page.goto(previewUrl);
    const name = `assets/shot-${run}.webp`;
    const revision = update(
      sessionId,
      add({ type: 'image', id: 'shot', src: name, alt: 'Revenue chart' }),
      [{ key: 'shot', state: 'pending', width: 1000, height: 533 }],
    );
    await expect(page.locator('#rev')).toHaveText(`Revision ${revision}`);
    const inner = await frameOf(page);
    copyFileSync(join(FIXTURES, 'crop-chart.webp'), join(dir, name));
    const t0 = await inner.evaluate(() => {
      const w = window as unknown as { __visible?: number };
      const img = document.querySelector('[data-ak-id="shot"] img') as HTMLImageElement;
      new MutationObserver(() => {
        if (img.getAttribute('data-ak-live-media') === 'loaded' && w.__visible === undefined)
          w.__visible = performance.now();
      }).observe(img, { attributes: true });
      return performance.now();
    });
    update(sessionId, [], [{ key: 'shot', state: 'ready', width: 1000, height: 533 }]);
    await expect
      .poll(() => inner.locator('[data-ak-id="shot"] img').getAttribute('data-ak-live-media'))
      .toBe('loaded');
    const visible = await inner.evaluate(
      () => (window as unknown as { __visible?: number }).__visible ?? 0,
    );
    timings.push(Math.round(visible - t0));
    server.registry.cancel('perf', sessionId);
  }
  results.media = {
    runs: MEDIA_RUNS,
    readyToVisibleP50Ms: quantile(timings, 0.5),
    readyToVisibleMaxMs: Math.max(...timings),
  };
  test.info().annotations.push({ type: 'measure', description: JSON.stringify(results.media) });
});

test('server: heap per open session, streams per viewer @perf', async ({ browser }) => {
  test.setTimeout(120_000);
  // A collection on demand, so heap growth is what the sessions hold.
  setFlagsFromString('--expose_gc');
  const gc = runInNewContext('gc') as (() => void) | undefined;
  gc?.();
  const heapBefore = process.memoryUsage().heapUsed;
  const sessions = [];
  // The local cap: LIVE_LIMITS.sessionsPerOwner open sessions per owner.
  for (let index = 0; index < 8; index += 1) {
    const outcome = await server.registry.start('perf', { title: `S${index}` });
    if (!('sessionId' in outcome)) throw new Error('no session');
    update(outcome.sessionId, add(...basePage()));
    for (let step = 0; step < 20; step += 1) {
      update(outcome.sessionId, add({ type: 'text', id: `t${step}`, text: `Step ${step}` }));
    }
    sessions.push(outcome);
  }
  gc?.();
  const heapPerSessionMb =
    Math.round(((process.memoryUsage().heapUsed - heapBefore) / 8 / 1024 / 1024) * 10) / 10;
  const first = sessions[0];
  if (first === undefined) throw new Error('no session');
  const viewers = [];
  for (let index = 0; index < 3; index += 1) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(first.previewUrl);
    await expect(page.locator('#rev')).toHaveText('Revision 21');
    viewers.push(context);
  }
  const streams = server.registry.viewerSession(first.sessionId)?.streams.open ?? -1;
  for (const context of viewers) await context.close();
  results.server = {
    sessions: 8,
    revisionsPerSession: 21,
    heapPerSessionMb,
    gcExposed: gc !== undefined,
    viewers: 3,
    openStreams: streams,
  };
  test.info().annotations.push({ type: 'measure', description: JSON.stringify(results.server) });
  expect(streams).toBe(3);
});

function markdown(report: {
  date: string;
  environment: Record<string, string | number>;
  budgets: Record<string, number>;
  results: Record<string, unknown>;
}): string {
  const lines = [
    '# Live preview performance',
    '',
    `Measured ${report.date} with \`pnpm bench:live\` (\`tests/browser/live-perf.spec.ts\`).`,
    'These are measurements on the machine below, not claims about other environments.',
    'Budgets are stated test goals; only the unthrottled warm p95, CLS, missing revisions',
    'and whole frames for text updates are asserted.',
    '',
    '## Environment',
    '',
    ...Object.entries(report.environment).map(([key, value]) => `- ${key}: ${value}`),
    '',
    '## Commit to visible',
    '',
    '| Network | Shell ready | Cold first frame | Warm p50 | Warm p95 | Warm max | Whole frames | Patch requests | Missing | CLS | Long tasks (ms) | Frame gap p95 | JS heap before → after (fresh) | DOM nodes before → after (fresh) | Listeners before → after (fresh) |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const condition of Object.keys(CONDITIONS)) {
    const r = report.results[condition] as
      | {
          shellReadyMs: number;
          coldFirstFrameMs: number;
          warm: {
            p50Ms: number;
            p95Ms: number;
            maxMs: number;
            wholeFrames: number;
            patchRequests: number;
            missingRevisions: number;
            commits: number;
          };
          frame: { cls: number; longTasks: number; longTaskMs: number; frameGapP95Ms: number };
          browser: {
            before: Record<string, number>;
            after: Record<string, number>;
            fresh: Record<string, number>;
          };
        }
      | undefined;
    if (r === undefined) continue;
    lines.push(
      `| ${condition} | ${r.shellReadyMs} ms | ${r.coldFirstFrameMs} ms | ${r.warm.p50Ms} ms | ${r.warm.p95Ms} ms | ${r.warm.maxMs} ms | ${r.warm.wholeFrames} | ${r.warm.patchRequests} / ${r.warm.commits} | ${r.warm.missingRevisions} | ${r.frame.cls} | ${r.frame.longTasks} (${r.frame.longTaskMs}) | ${r.frame.frameGapP95Ms} ms | ${r.browser.before.jsHeapMb} → ${r.browser.after.jsHeapMb} (${r.browser.fresh.jsHeapMb}) MB | ${r.browser.before.nodes} → ${r.browser.after.nodes} (${r.browser.fresh.nodes}) | ${r.browser.before.listeners} → ${r.browser.after.listeners} (${r.browser.fresh.listeners}) |`,
    );
  }
  const media = report.results.media as Record<string, number> | undefined;
  const serverResult = report.results.server as Record<string, number | boolean> | undefined;
  lines.push(
    '',
    'Cold is the first commit into an empty preview (a whole frame: compile, load, choreography).',
    `Warm is ${WARM_COMMITS} commits, one every 150 ms, each adding a text block (every third also`,
    "changes a figure), timed from the writer's commit to the block being in the frame's DOM.",
    "Network conditions are Chrome DevTools emulation of the viewer's connection.",
    'Browser counts are taken after a forced collection. "Fresh" is the same final revision',
    'loaded again as a whole (motion-off) frame, for scale; it is one reading during a frame',
    'swap and varies between runs. The asserted leak check is growth from "before": it stayed',
    'at 13 to 15 listeners at 10, 30 and 90 commits, so in-place updates do not accumulate them.',
    '',
    '## Media',
    '',
    media === undefined
      ? '- not measured'
      : `- \`ready\` report to a decoded, visible 1000×533 local image: p50 ${media.readyToVisibleP50Ms} ms, max ${media.readyToVisibleMaxMs} ms over ${media.runs} runs.`,
    '',
    '## Server',
    '',
    serverResult === undefined
      ? '- not measured'
      : `- ${serverResult.sessions} open sessions with ${serverResult.revisionsPerSession} revisions each: about ${serverResult.heapPerSessionMb} MB of heap per session (${serverResult.gcExposed ? 'after a forced GC' : 'without a forced GC, so an upper bound'}).\n- ${serverResult.viewers} viewers of one session hold ${serverResult.openStreams} open event streams: one each.`,
    '',
  );
  return `${lines.join('\n')}\n`;
}
