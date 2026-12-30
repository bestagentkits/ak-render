/**
 * An embedded face is there for the first layout. Without that, a page paints in
 * the system fallback, wraps a long title differently and moves everything below
 * it when the face arrives. Each preset is loaded at phone width in a browser
 * that has no font resembling the embedded ones.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, expect, test } from '@playwright/test';
import { compile } from '../../src/index.js';
import { themePresetNames } from '../../src/theme/load-theme.js';

let dir: string;
let browser: Browser;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ak-fonts-'));
  // Fontconfig (Linux): hide installed copies and near twins of the embedded
  // faces, so the fallback is a face with other metrics.
  const rejected = [
    'Inter',
    'Inter Tight',
    'Inter Display',
    'Inter Variable',
    'Geist',
    'Fraunces',
    'Bricolage Grotesque',
    'Plus Jakarta Sans',
    'JetBrains Mono',
  ]
    .map((family) => `<pattern><patelt name="family"><string>${family}</string></patelt></pattern>`)
    .join('');
  const config = join(dir, 'fonts.conf');
  writeFileSync(
    config,
    `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include ignore_missing="yes">/etc/fonts/fonts.conf</include><selectfont><rejectfont>${rejected}</rejectfont></selectfont></fontconfig>`,
  );
  browser = await chromium.launch({ env: { ...process.env, FONTCONFIG_FILE: config } });
});

test.afterAll(async () => {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
});

const PAGE = {
  version: 1,
  meta: { title: 'Migration review' },
  blocks: [
    {
      type: 'hero',
      eyebrow: 'Decision memo',
      title: 'Quarterly review of the infrastructure migration and what we learned',
      description: 'One page that says what changed, what it cost and who decides next.',
    },
    {
      type: 'section',
      title: 'Context',
      blocks: [
        {
          type: 'text',
          text: 'The old service could not keep up with the weekly peak, and every release needed a manual step that only two people knew how to run.',
        },
      ],
    },
    { type: 'callout', tone: 'info', title: 'Note', text: 'A short note below the fold.' },
  ],
};

for (const theme of themePresetNames()) {
  test(`${theme}: a long title does not move the page at phone width`, async () => {
    const file = join(dir, `${theme}.html`);
    writeFileSync(file, compile({ ...PAGE, theme: { preset: theme } }).html);
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    await context.addInitScript(() => {
      const w = window as unknown as { __cls: number };
      w.__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as {
          value: number;
          hadRecentInput: boolean;
        }[]) {
          if (!entry.hadRecentInput) w.__cls += entry.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const page = await context.newPage();
    // A slow CPU widens the gap between the first paint and a late face.
    const session = await context.newCDPSession(page);
    await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.goto(`file://${file}`);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    expect(await page.evaluate(() => (window as unknown as { __cls: number }).__cls)).toBeLessThan(
      0.1,
    );
    await context.close();
  });
}
