// Reproduce the same directed grid and inspect real pointer events on file://.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { editor } from './build.mjs';
import { graphOf, parse } from './graph.mjs';

function grid() {
  const doc = {
    version: 1,
    title: 'Monitoring grid',
    type: 'general',
    dag: true,
    groups: [],
    nodes: [],
    edges: [],
  };
  for (let i = 0; i < 400; i++) {
    const x = i % 20,
      y = Math.floor(i / 20);
    const id = `n${i}`;
    doc.nodes.push({
      id,
      x: 32 + x * 312,
      y: 32 + y * 184,
      label: `Station ${i + 1}`,
      shape: 'service',
      color: 'mint',
    });
    if (x > 0)
      doc.edges.push({ id: `e${doc.edges.length}`, from: `n${i - 1}`, to: id, label: 'Read' });
    if (y > 0)
      doc.edges.push({ id: `e${doc.edges.length}`, from: `n${i - 20}`, to: id, label: 'Relay' });
  }
  return doc;
}

function cgroup(file) {
  try {
    return readFileSync(`/sys/fs/cgroup/${file}`, 'utf8').trim();
  } catch {
    return null;
  }
}
const doc = grid();
const dir = mkdtempSync(join(tmpdir(), 'ak-graph-bench-'));
const file = join(dir, 'grid.html');
const browser = await chromium.launch();
try {
  assert.match(browser.version(), /^153\./);
  writeFileSync(file, editor(doc));
  const width = 1440,
    height = 960;
  const page = await browser.newPage({
    offline: true,
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push(new URL(r.url()).origin);
  });
  await page.goto(pathToFileURL(file).href);
  await page.locator('#surface svg').waitFor();
  const info = await page.evaluate(() => {
    const surface = document.getElementById('surface');
    const svg = surface.querySelector('svg');
    for (let i = 0; i < 20 && svg.getScreenCTM().a < 0.95; i++)
      document.getElementById('in').click();
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const events = { pointerdown: [], pointermove: [], pointerup: [] };
    window.samples = events;
    for (const type of Object.keys(events)) {
      let start;
      surface.addEventListener(
        type,
        (e) => {
          start = type === 'pointermove' && !(e.buttons & 1) ? undefined : performance.now();
        },
        true,
      );
      surface.addEventListener(type, () => {
        if (start === undefined) return;
        const t = start;
        const event = { handler: performance.now() - t };
        events[type].push(event);
        requestAnimationFrame(() => {
          event.frame = performance.now() - t;
        });
      });
    }
    return {
      scale: svg.getScreenCTM().a,
      dpr: devicePixelRatio,
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unavailable',
    };
  });
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  await settle();
  const card = page.locator('[data-node-id=n0]');
  const load = await page.evaluate(
    () => performance.getEntriesByType('navigation')[0].loadEventEnd,
  );
  for (let pass = 0; pass < 8; pass++) {
    const box = await card.boundingBox();
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    const before = await card.getAttribute('transform');
    const sign = pass % 2 === 0 ? 1 : -1;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + sign * 64, y + sign * 32, { steps: 16 });
    await page.mouse.up();
    await settle();
    assert.notEqual(await card.getAttribute('transform'), before);
  }
  const samples = await page.evaluate(() => window.samples);
  assert.equal(samples.pointermove.length, 128);
  const summary = {};
  for (const [kind, events] of Object.entries(samples)) {
    const stats = (key) => {
      const times = events.map((s) => s[key]).sort((a, b) => a - b);
      assert.ok(times.every(Number.isFinite));
      const percentile = (p) => Number(times[Math.ceil(times.length * p) - 1].toFixed(2));
      return { median: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
    };
    summary[kind] = {
      events: events.length,
      handlerMs: stats('handler'),
      nextFrameMs: stats('frame'),
    };
  }
  const layoutStart = await page.evaluate(() => {
    const t = performance.now();
    document.getElementById('arrange').click();
    return t;
  });
  await page.waitForFunction(() => !document.querySelector('main').inert, null, { timeout: 15000 });
  await settle();
  assert.match(await page.textContent('#status'), /Updated/);
  const layoutMs = await page.evaluate((start) => performance.now() - start, layoutStart);
  const download = page.waitForEvent('download');
  await page.click('#json');
  const reopened = parse(readFileSync(await (await download).path(), 'utf8'));
  assert.deepEqual(graphOf(reopened), graphOf(doc));
  assert.deepEqual(reopened.edges, doc.edges);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        fixture: {
          nodes: doc.nodes.length,
          edges: doc.edges.length,
          sha256: createHash('sha256').update(JSON.stringify(doc)).digest('hex'),
        },
        environment: {
          platform: platform(),
          arch: arch(),
          kernel: release(),
          cpu: cpus()[0].model,
          cpuMax: cgroup('cpu.max'),
          memoryMax: cgroup('memory.max'),
          node: process.version,
          chromium: browser.version(),
          width,
          height,
          ...info,
        },
        loadMs: Number(load.toFixed(2)),
        summary,
        layoutMs: Number(layoutMs.toFixed(2)),
        edgesAfterRoundTrip: reopened.edges.length,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
