/**
 * Release-gate comparison: default pages carry no editor, and the editor's
 * cost stays comparable with the feasibility measurements of
 * `docs/adr/0007-offline-editor-feasibility.md`. The timing run is opt-in
 * (`AK_DOCS_GATE_PERF=1`) because it needs a quiet machine; it prints its
 * numbers and asserts no budget.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
// @ts-expect-error The feasibility fixture is plain JavaScript without types.
import { largeSpec } from '../../experiments/docs-editor/src/large-fixture.mjs';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';
import { EDITOR_MARKERS, ready } from './docs-gate-support.js';

const workspace = browserWorkspace('docs-gate-compare');
const pages = fileURLToPath(new URL('../../fixtures/pages', import.meta.url));

test('default pages carry no editor code and ignore editable: false', () => {
  const names = readdirSync(pages).filter((name) => name.endsWith('.yaml'));
  expect(names.length).toBeGreaterThan(20);
  for (const name of names) {
    const text = readFileSync(join(pages, name), 'utf8');
    const html = compile(text).html;
    expect(compile(text, { editable: false }).html, name).toBe(html);
    for (const marker of EDITOR_MARKERS) {
      expect(html.includes(marker), `${name}: ${marker}`).toBe(false);
    }
  }
});

const median = (values: number[]) => percentile(values, 50);
function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const value = sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
  return Math.round(value * 10) / 10;
}

async function heapMB(target: Page): Promise<{ heap: number; nodes: number }> {
  const cdp = await target.context().newCDPSession(target);
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('Performance.enable');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const get = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0;
  await cdp.detach();
  return { heap: get('JSHeapUsedSize') / 2 ** 20, nodes: get('Nodes') };
}

test('editor timings on the feasibility fixtures', async ({ browser }) => {
  test.skip(process.env.AK_DOCS_GATE_PERF !== '1', 'opt in with AK_DOCS_GATE_PERF=1');
  test.setTimeout(600_000);
  const bundle = await buildEditorCompiler();
  const small = parse(
    readFileSync(
      new URL('../../experiments/docs-editor/fixtures/small.yaml', import.meta.url),
      'utf8',
    ),
  );
  for (const [name, spec] of [
    ['small', small],
    ['large', largeSpec()],
  ] as const) {
    const path = join(workspace.dir(), `${name}.html`);
    writeFileSync(path, compileEditable(spec, { editorCompiler: bundle }).html, 'utf8');
    const runs = {
      load: [] as number[],
      mount: [] as number[],
      heap: [] as number[],
      heapAfter: [] as number[],
      nodes: [] as number[],
      keys: [] as number[],
    };
    for (let run = 0; run < 5; run += 1) {
      const context = await browser.newContext();
      const target = await context.newPage();
      await target.goto(`file://${path}`);
      await ready(target);
      runs.load.push(
        await target.evaluate(
          () =>
            (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)
              .loadEventEnd,
        ),
      );
      // The product mounts the editor on the first Edit, not on load.
      runs.mount.push(
        await target.evaluate(() => {
          const start = performance.now();
          (window as unknown as { akEditor: { setMode: (mode: string) => void } }).akEditor.setMode(
            'edit',
          );
          document.body.getBoundingClientRect();
          return performance.now() - start;
        }),
      );
      const mounted = await heapMB(target);
      runs.heap.push(mounted.heap);
      runs.nodes.push(mounted.nodes);
      await target.locator('.ak-ed-doc p[data-block-id]').first().click();
      await target.keyboard.press('End');
      await target.evaluate(() => {
        const latencies: number[] = [];
        Object.assign(window, { gateLatencies: latencies });
        let start = 0;
        document.addEventListener(
          'keydown',
          () => {
            start = performance.now();
          },
          true,
        );
        new MutationObserver(() => {
          const from = start;
          if (from === 0) return;
          start = 0;
          requestAnimationFrame(() => latencies.push(performance.now() - from));
        }).observe(document.querySelector('.ak-ed-doc') as Node, {
          subtree: true,
          childList: true,
          characterData: true,
        });
      });
      for (const key of ' Da duyet ngay 12 thang 12, cho ky tiep theo.') {
        await target.keyboard.press(key === ' ' ? 'Space' : key);
        await target.waitForTimeout(20);
      }
      await target.waitForTimeout(100);
      runs.keys.push(
        ...(await target.evaluate(
          () => (window as unknown as { gateLatencies: number[] }).gateLatencies,
        )),
      );
      runs.heapAfter.push((await heapMB(target)).heap);
      await context.close();
    }
    console.log(
      `docs-gate perf ${name}: ${JSON.stringify({
        browser: browser.version(),
        loadMs: median(runs.load),
        mountMs: median(runs.mount),
        heapMB: median(runs.heap),
        heapAfterTypingMB: median(runs.heapAfter),
        domNodes: median(runs.nodes),
        keyMedianMs: median(runs.keys),
        keyP95Ms: percentile(runs.keys, 95),
        keystrokes: runs.keys.length,
      })}`,
    );
  }
});
