// Profile the actual Canvas Studio scene, SVG stage and picker in a fresh page per size.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const { values } = parseArgs({ options: { screenshots: { type: 'string' } } });
const viewport = { width: 1280, height: 720 };
const built = await build({
  entryPoints: ['tests/browser/canvas-profile.ts'],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'canvasProfile',
});
const browser = await chromium.launch();
try {
  const version = browser.version();
  assert.match(version, /^153\./, 'Use the CI version of Chromium');
  const session = await browser.newBrowserCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  const results = [];
  for (const layers of [100, 1000, 5000, 20000]) {
    const page = await browser.newPage({
      viewport,
      deviceScaleFactor: 1,
      offline: true,
      serviceWorkers: 'block',
    });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.addScriptTag({ content: built.outputFiles[0].text });
    const result = await page.evaluate((count) => canvasProfile.run(count), layers);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    const png = await page.screenshot(
      values.screenshots ? { path: join(values.screenshots, `${layers}.png`) } : {},
    );
    assert.equal(errors.length, 0, errors.join('\n'));
    assert.ok(usedSize > 0);
    results.push({
      ...result,
      jsHeapBytes: usedSize,
      stagePngSha256: createHash('sha256').update(png).digest('hex'),
    });
    console.error('Measured', layers, 'layers');
    await page.close();
  }
  let cpuMax;
  if (process.platform === 'linux') {
    try {
      cpuMax = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim();
    } catch {
      /* No cgroup v2 quota. */
    }
  }
  console.log(
    JSON.stringify(
      {
        platform: [process.platform, process.arch, release()].join(' '),
        cpu: cpus()[0]?.model,
        cpuMax,
        node: process.version,
        chromium: version,
        glRenderer: gpu.auxAttributes.glRenderer,
        renderer: 'Studio SVG',
        bundleSha256: createHash('sha256').update(built.outputFiles[0].contents).digest('hex'),
        viewport,
        deviceScaleFactor: 1,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
