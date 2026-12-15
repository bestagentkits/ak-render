import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { exportPage, settleDiagrams } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { gridDiagramAdapter } from '../unit/support/grid-diagram-adapter.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('diagram-png-export');
const outDir = workspace.write('placeholder', '').replace(/[^\\/]+$/u, '');

function page(motion: string | undefined): string {
  return compile(
    `version: 1
meta: { title: Diagram export }
blocks:
  - type: diagram-panel
    id: arch
    title: Request path
    spec:
      components: [{ id: client, label: Client }, { id: api, label: API }, { id: db, label: Database }]
      connections: [{ from: client, to: api, label: HTTPS }, { from: api, to: db, label: SQL }]
${motion === undefined ? '' : `    motion: ${motion}\n`}`,
    { diagramAdapter: gridDiagramAdapter() },
  ).html;
}

async function png(motion: string | undefined, name: string): Promise<Buffer> {
  const out = join(outDir, `${name}.png`);
  const receipt = await exportPage({ html: page(motion), format: 'png', out, scale: 1 });
  expect(receipt.blockedRequests).toBe(0);
  expect(receipt.scenes).toBe(0);
  return readFileSync(out);
}

test.describe('diagram PNG export', () => {
  test.describe.configure({ timeout: 120_000 });

  test('an arrival preset exports the same still drawing as no motion at all', async () => {
    const still = await png(undefined, 'still');
    expect(still.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    for (const motion of ['edge-trace', 'signal-relay', 'node-activation']) {
      expect((await png(motion, motion)).equals(still), motion).toBe(true);
    }
  });

  test('looping and stepped presets export a settled, repeatable snapshot', async () => {
    for (const motion of ['edge-flow', 'sequence-playback']) {
      const first = await png(motion, `${motion}-1`);
      const second = await png(motion, `${motion}-2`);
      expect(first.equals(second), motion).toBe(true);
    }
  });
});

// Export always runs under reduced motion with no selection, where freeze()
// has nothing to undo. These pages are left unsettled on purpose (motion
// allowed, a deep-linked selection, a sequence mid-step, a running flow), so
// they fail when settleDiagrams stops calling freeze().
test.describe('settling diagrams before a capture', () => {
  test.describe.configure({ timeout: 120_000 });

  async function open(p: Page, name: string, motion: string | undefined, hash = '') {
    const target = workspace.write(name, page(motion));
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.setViewportSize({ width: 1000, height: 700 });
    await p.goto(`file://${target}${hash}`, { waitUntil: 'load' });
  }
  const figure = (p: Page) => p.locator('[data-ak-id="arch"]');
  const canvas = (p: Page) => figure(p).locator('[data-ak-diagram-contract]');
  /** Animations running inside the diagram (the page's scroll-driven ones are not motion). */
  const running = (p: Page) =>
    p.evaluate(
      () =>
        document.getAnimations().filter((animation) => {
          const target = (animation.effect as KeyframeEffect | null)?.target;
          return (
            animation.playState === 'running' &&
            target instanceof Element &&
            target.closest('[data-ak-diagram-contract]') !== null
          );
        }).length,
    );
  async function still(p: Page, part: 'figure' | 'drawing' = 'figure'): Promise<Buffer> {
    // No hover or focus ring from the steps taken; a deep link scrolls its node
    // into view, and the same scroll keeps subpixels equal.
    await p.mouse.move(0, 0);
    await p.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.scrollTo(0, 0);
    });
    // The whole figure is drawing, viewer bar and status, and details panel.
    // Controls that were clicked repaint their borders with a 1-level
    // antialiasing difference, so a test that clicked compares the drawing.
    return (part === 'figure' ? figure(p) : canvas(p)).screenshot({ animations: 'disabled' });
  }

  test('clears a deep-linked selection and captures the unselected drawing', async ({
    page: p,
    browser,
  }) => {
    await open(p, 'settle-selection', undefined, '#arch:node:api');
    await expect(canvas(p)).toHaveAttribute('data-ak-dv-active', '');
    await expect(p.locator('[data-ak-dv-state]')).not.toHaveCount(0);
    await settleDiagrams(p);
    await expect(canvas(p)).not.toHaveAttribute('data-ak-dv-active', /.*/u);
    await expect(p.locator('[data-ak-dv-state]')).toHaveCount(0);
    const settled = await still(p);

    const reference = await browser.newPage();
    await open(reference, 'settle-reference', undefined);
    await expect(reference.locator('[data-ak-dv-state]')).toHaveCount(0);
    const ref = await still(reference);
    expect(settled.equals(ref)).toBe(true);
    await reference.close();
  });

  test('ends a sequence left mid-step and captures it unstepped', async ({ page: p, browser }) => {
    await open(p, 'settle-sequence', 'sequence-playback');
    const bar = p.locator('[data-ak-id="arch"] .ak-dm-bar');
    await bar.locator('[data-ak-dm-next]').click();
    await bar.locator('[data-ak-dm-next]').click();
    await expect(bar.locator('[data-ak-dm-status]')).toContainText('Step 2 of 2');
    await expect(canvas(p)).toHaveAttribute('data-ak-dm-seq', '');
    await settleDiagrams(p);
    await expect(p.locator('[data-ak-dm-step]')).toHaveCount(0);
    await expect(canvas(p)).not.toHaveAttribute('data-ak-dm-seq', /.*/u);
    await expect(bar.locator('[data-ak-dm-status]')).toHaveText('');
    await expect(bar.locator('[data-ak-dm-play]')).toHaveText('Play sequence');
    const settled = await still(p, 'drawing');

    const reference = await browser.newPage();
    await open(reference, 'settle-sequence-reference', 'sequence-playback');
    expect(settled.equals(await still(reference, 'drawing'))).toBe(true);
    await reference.close();
  });

  test('stops a running flow for good', async ({ page: p }) => {
    await open(p, 'settle-edge-flow', 'edge-flow');
    await expect.poll(() => running(p)).toBeGreaterThan(0);
    await settleDiagrams(p);
    await expect.poll(() => running(p)).toBe(0);
    await expect(p.locator('[data-ak-dm-flow]')).toHaveCount(0);
    await p.waitForTimeout(400);
    expect(await running(p)).toBe(0);
  });

  test('does nothing on a page without a diagram', async ({ page: p }) => {
    await p.setContent('<p>no diagram</p>');
    await settleDiagrams(p);
    expect(await p.evaluate(() => 'akRenderDiagram' in window)).toBe(false);
  });
});
