/**
 * The toolbar sits over the page: it keeps one height while the status line
 * goes from unchanged to unsaved to a kept draft, so it never jumps over the
 * text being typed.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { browserWorkspace } from './browser-workspace.js';
import { offlineContext, ready, setMode, useGateEngine } from './docs-gate-support.js';

useGateEngine();
const workspace = browserWorkspace('docs-gate-bar');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const WIDTHS = [360, 390, 640, 641, 700, 768, 900, 1100, 1101, 1200, 1280, 1366, 1440, 1920];

for (const locale of ['en', 'vi'] as const) {
  test(`the toolbar keeps its height while the status changes, ${locale}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const path = join(workspace.dir(), `bar-${locale}.html`);
    const spec = {
      version: 1,
      meta: { title: 'Note', locale },
      blocks: [{ type: 'text', id: 'intro', text: 'First.' }],
    };
    writeFileSync(path, compileEditable(spec, { editorCompiler: bundle }).html, 'utf8');
    const wrong: string[] = [];
    const screens = [
      ...WIDTHS.map((width) => ({ width, touch: false })),
      ...[360, 390, 768, 1024].map((width) => ({ width, touch: true })),
    ];
    for (const { width, touch } of screens) {
      const { context, page } = await offlineContext(browser, {
        viewport: { width, height: 900 },
        hasTouch: touch,
        isMobile: touch,
      });
      await page.goto(`file://${path}`);
      await ready(page);
      await setMode(page, 'edit');
      await page.locator('.ak-ed-doc [data-block-id="intro"]').click();
      const measure = () =>
        page.evaluate(() => {
          const status = document.querySelector('.ak-ed-status') as HTMLElement;
          return {
            bar: (document.querySelector('.ak-ed-bar') as HTMLElement).offsetHeight,
            cut: status.scrollHeight > status.clientHeight + 1,
            said: status.textContent,
          };
        });
      const clean = await measure();
      await page.keyboard.press('End');
      await page.keyboard.type(' More.');
      const unsaved = await measure();
      await expect(page.locator('.ak-ed-status')).toHaveAttribute('data-draft', 'saved');
      const kept = await measure();
      const at = touch ? `${width} touch` : `${width}`;
      for (const [name, now] of Object.entries({ clean, unsaved, kept })) {
        if (now.bar !== clean.bar) wrong.push(`${at} ${name}: ${now.bar}px, was ${clean.bar}px`);
        if (now.cut) wrong.push(`${at} ${name}: status cut off: ${now.said}`);
      }
      await context.close();
    }
    expect(wrong).toEqual([]);
  });
}
