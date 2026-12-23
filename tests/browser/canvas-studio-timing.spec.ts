/**
 * Pan and drag timings on large designs. Run with `CANVAS_TIMINGS=1`; the
 * figures are printed, and only gross stalls fail the run.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { layer, row, test } from './canvas-studio-support.js';

test.skip(!process.env.CANVAS_TIMINGS, 'set CANVAS_TIMINGS=1 to measure');
test.setTimeout(240_000);

/** `count` rectangles on screens of a hundred each. */
function design(count: number) {
  const base = JSON.parse(
    readFileSync(new URL('../../fixtures/canvas/studio/demo.akdesign', import.meta.url), 'utf8'),
  );
  base.nodes = {};
  base.children = [];
  for (let screen = 0; screen * 100 < count; screen += 1) {
    const id = `s${screen}`;
    const children: string[] = [];
    base.children.push(id);
    base.nodes[id] = {
      id,
      type: 'artboard',
      x: (screen % 10) * 440,
      y: Math.floor(screen / 10) * 440,
      width: 420,
      height: 420,
      fills: [{ kind: 'solid', color: '#ffffff' }],
      children,
    };
    for (let i = 0; i < 100 && screen * 100 + i < count; i += 1) {
      const key = `${id}r${i}`;
      children.push(key);
      base.nodes[key] = {
        id: key,
        type: 'shape',
        shape: 'rectangle',
        x: 10 + (i % 10) * 40,
        y: 10 + Math.floor(i / 10) * 40,
        width: 32,
        height: 32,
        fills: [{ kind: 'solid', color: '#4a45d6' }],
      };
    }
  }
  return base;
}

/** Time from each pointer move to the frame after it, over one drag. */
async function drag(page: Page, from: { x: number; y: number }) {
  await page.evaluate(() => {
    const times: number[] = [];
    (window as unknown as { times: number[] }).times = times;
    window.addEventListener(
      'pointermove',
      () => {
        const start = performance.now();
        requestAnimationFrame(() => setTimeout(() => times.push(performance.now() - start)));
      },
      { capture: true },
    );
  });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 30; i += 1) {
    await page.mouse.move(from.x + i * 3, from.y + i * 2);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  await page.mouse.up();
  const times = await page.evaluate(() => (window as unknown as { times: number[] }).times);
  const sorted = times.slice(2).sort((a, b) => a - b);
  const at = (q: number) =>
    Math.round((sorted[Math.floor(q * (sorted.length - 1))] ?? 0) * 10) / 10;
  return { median: at(0.5), p95: at(0.95) };
}

for (const count of [100, 1000, 5000]) {
  test(`pan and drag with ${count} layers`, async ({ page, studio }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    writeFileSync(join(studio.folder, 'demo.akdesign'), JSON.stringify(design(count)));
    const started = Date.now();
    await studio.open(page);
    await expect(layer(page, 's0r0')).toHaveCount(1);
    const open = Date.now() - started;

    await page.locator('[data-action=hand]').click();
    const stage = await page.locator('.stage').boundingBox();
    if (!stage) throw new Error('no stage');
    const pan = await drag(page, { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 });

    await page.locator('[data-action=select]').click();
    await row(page, 's0').press('ArrowRight');
    await row(page, 's0r0').click();
    await page.locator('[data-action=zoomSelection]').click();
    const box = await layer(page, 's0r0').boundingBox();
    if (!box) throw new Error('not drawn');
    const move = await drag(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 });

    const result = { layers: count, openMs: open, panFrameMs: pan, dragFrameMs: move };
    process.stdout.write(`TIMING ${JSON.stringify(result)}\n`);
    expect(pan.median).toBeLessThan(2000);
    expect(move.median).toBeLessThan(2000);
  });
}
