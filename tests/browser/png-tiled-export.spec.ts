import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { ExportError } from '../../src/export/export-errors.js';
import { exportPage, MAX_CAPTURE_PIXELS } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { pngPixels } from '../unit/support/png-pixels.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('png-tiled-export');
const outDir = workspace.write('placeholder', '').replace(/[^\\/]+$/u, '');

/** A plain, still page a few viewports tall: callouts only, no motion or 3D. */
const html = compile(
  [
    'version: 1',
    'meta: { title: Tall export }',
    'blocks:',
    '  - { type: hero, eyebrow: Export, title: A page taller than one band, description: Bands must meet without a seam. }',
    ...Array.from(
      { length: 14 },
      (_, index) =>
        `  - { type: callout, tone: ${['info', 'success', 'warning'][index % 3]}, title: Section ${index + 1}, text: Every band boundary must land on a whole device row and match the single capture exactly. }`,
    ),
  ].join('\n'),
  { source: 'tall-export' },
).html;

async function png(name: string, scale: number, maxCapturePixels?: number) {
  const out = join(outDir, `${name}.png`);
  const receipt = await exportPage({
    html,
    format: 'png',
    out,
    scale,
    ...(maxCapturePixels === undefined ? {} : { maxCapturePixels }),
  });
  return { receipt, image: pngPixels(readFileSync(out)) };
}

test.describe('tall PNG export', () => {
  test.describe.configure({ timeout: 120_000 });

  for (const scale of [1, 1.5, 2]) {
    test(`bands at scale ${scale} stitch to the same pixels as one capture`, async () => {
      const single = await png(`single-${scale}`, scale);
      expect(single.receipt.tiles).toBe(1);
      // Bands of about 300 CSS px: several seams on a page of a few thousand px.
      const cap = Math.round(1440 * scale) * Math.round(300 * scale);
      const tiled = await png(`tiled-${scale}`, scale, cap);
      const bands = Math.ceil(single.image.height / Math.round(300 * scale));
      expect(single.image.width * single.image.height).toBeGreaterThan(cap * 4);
      expect(tiled.receipt.tiles).toBeGreaterThanOrEqual(bands - 1);
      expect(tiled.receipt.tiles).toBeGreaterThan(4);
      expect(tiled.image.width).toBe(single.image.width);
      expect(tiled.image.height).toBe(single.image.height);
      expect(tiled.image.pixels.equals(single.image.pixels)).toBe(true);
      expect(tiled.receipt.bytes).toBe(readFileSync(join(outDir, `tiled-${scale}.png`)).length);
    });
  }

  test('a page within the cap is one capture, as it always was', async () => {
    const { receipt, image } = await png('default-cap', 1);
    expect(image.width * image.height).toBeLessThanOrEqual(MAX_CAPTURE_PIXELS);
    expect(receipt.tiles).toBe(1);
  });

  test('a full disk while stitching is write-failed and leaves nothing behind', async () => {
    test.skip(!existsSync('/dev/full'), 'needs /dev/full, which fails every write with ENOSPC');
    const out = join(outDir, 'full-disk.png');
    // A device behind a link is written into, not replaced: a real ENOSPC.
    rmSync(out, { force: true });
    symlinkSync('/dev/full', out);
    const error = await exportPage({
      html,
      format: 'png',
      out,
      scale: 1,
      maxCapturePixels: 1440 * 300,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ExportError);
    expect((error as ExportError).code).toBe('write-failed');
    expect((error as ExportError).message).toMatch(/ENOSPC/u);
    expect(lstatSync(out).isSymbolicLink()).toBe(true);
    expect(readdirSync(tmpdir()).filter((n) => /^\.ak-render-.*\.partial$/u.test(n))).toEqual([]);
  });
});
