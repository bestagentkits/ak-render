import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, expect, type TestInfo, test } from '@playwright/test';
import { auditUi } from '../../src/audit/ui-audit.js';
import type { BrowserLike } from '../../src/audit/ui-audit-browser.js';
import { listPageStates, samplePageStates } from '../../src/audit/ui-audit-states-probe.js';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

const pagesDir = fileURLToPath(new URL('../../fixtures/pages', import.meta.url));
const workspace = browserWorkspace('qgp-states');
const source = readFileSync(`${pagesDir}/motion-recipes.yaml`, 'utf8');

/** Launch the browser this Playwright project is configured with. */
function launcher(info: TestInfo): () => Promise<BrowserLike> {
  const executablePath = info.project.use.launchOptions?.executablePath;
  return () =>
    chromium.launch(
      executablePath === undefined ? {} : { executablePath },
    ) as unknown as Promise<BrowserLike>;
}

test.describe('QGP state coverage in a real browser', () => {
  test('motion-state samples tab, disclosure, dialog and motion states of a clean page', async () => {
    test.setTimeout(120_000);
    const report = await auditUi(source, {
      source: 'motion-recipes.yaml',
      qgp: { invocation: 'motion-state' },
      launch: launcher(test.info()),
    });
    const receipt = report.qgp?.receipt;
    expect(receipt?.execution).toBe('completed');
    expect(receipt?.verdict).toBe('pass');
    const checked = report.states?.checked ?? [];
    for (const prefix of ['tab:plan-tabs#', 'dialog:', 'motion:']) {
      expect(
        checked.some((id) => id.startsWith(prefix)),
        prefix,
      ).toBe(true);
    }
    expect(report.findings.filter((finding) => finding.state !== undefined)).toEqual([]);
  });

  test('a wide element hidden in a second tab is found only in that state', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const file = workspace.write(
      'motion-recipes',
      compile(source, { source: 'motion-recipes.yaml' }).html,
    );
    await page.goto(`file://${file}`, { waitUntil: 'load' });
    // Plant the defect in the panel the second tab controls, which is hidden on load.
    const planted = await page.evaluate(() => {
      const tab = document.querySelectorAll('[data-ak-id="plan-tabs"] [role="tab"]')[1];
      const panel = document.getElementById(tab?.getAttribute('aria-controls') ?? '');
      if (panel === null) return false;
      const wide = document.createElement('div');
      wide.style.width = '1600px';
      wide.style.height = '8px';
      panel.append(wide);
      return true;
    });
    expect(planted).toBe(true);
    const before = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(before).toBe(false);

    const ids = (await page.evaluate(listPageStates, 64)).map((state) => state.id);
    expect(ids).toContain('tab:plan-tabs#1');
    const samples = await page.evaluate(samplePageStates, {
      ids: ['tab:plan-tabs#1'],
      timeMs: 10_000,
    });
    expect(samples).toHaveLength(1);
    expect(samples[0]?.checked).toBe(true);
    expect(samples[0]?.overflow?.scrollWidth).toBeGreaterThan(375);
    // The probe restores the first tab, so the page is back to its clean state.
    const after = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(after).toBe(false);
  });
});
