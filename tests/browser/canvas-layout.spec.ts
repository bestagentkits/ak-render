/**
 * The browser's flexbox as an independent oracle: the HTML form of a resolved
 * layout must put every layer where the resolver put it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import {
  layerCss,
  type ResolvedLayout,
  type ResolvedNode,
  resolveLayout,
} from '../../src/canvas/layout/index.js';
import type { DesignDocument } from '../../src/design/types.js';
import { fakeMeasure, randomDesign, wordWidths } from '../unit/canvas-layout-support.js';

const declarations = (style: Record<string, string>) =>
  Object.entries(style)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');

/** A layer as nested boxes; text is one box per word, matching the fake measure. */
function html(layout: ResolvedLayout, key: string): string {
  const node = layout.nodes.get(key) as ResolvedNode;
  const css = layerCss(layout, key);
  if (!css) throw new Error(key);
  let inner = node.children.map((child) => html(layout, child)).join('');
  if (node.node.type === 'text') {
    const { text, textStyle } = node.node as { text: string; textStyle?: { fontSize?: number } };
    const size = textStyle?.fontSize ?? 10;
    inner = wordWidths(text, size)
      .map(
        (width) =>
          `<i style="display:inline-block;vertical-align:top;width:${width}px;height:${size * 1.2}px"></i><wbr>`,
      )
      .join('');
  }
  const box = `<div data-key="${key}" style="${declarations(css.style)};font-size:0;line-height:0">${inner}</div>`;
  return css.wrapper ? `<div style="${declarations(css.wrapper)}">${box}</div>` : box;
}

async function disagreements(page: Page, layout: ResolvedLayout): Promise<string[]> {
  await page.setContent(
    `<!doctype html><body style="margin:0"><div id="canvas" style="position:absolute;left:600px;top:600px">${layout.roots
      .map((key) => html(layout, key))
      .join('')}</div>`,
  );
  const boxes = await page.evaluate(() => {
    const origin = (document.querySelector('#canvas') as Element).getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>('[data-key]')].map((el) => {
      const r = el.getBoundingClientRect();
      return [el.dataset.key as string, r.x - origin.x, r.y - origin.y, r.width, r.height] as const;
    });
  });
  const out: string[] = [];
  for (const [key, ...got] of boxes) {
    const node = layout.nodes.get(key) as ResolvedNode;
    if (node.hidden) continue;
    const want = [node.bounds.x, node.bounds.y, node.bounds.width, node.bounds.height];
    if (want.some((v, i) => Math.abs(v - (got[i] as number)) > 0.5))
      out.push(
        `${key} ${node.node.type}: resolved ${want.map((v) => +v.toFixed(2))}, browser ${got.map((v) => +v.toFixed(2))}`,
      );
  }
  return out;
}

const folder = new URL('../../fixtures/canvas/layout/', import.meta.url);

test('golden layouts match the browser', async ({ page }) => {
  for (const file of readdirSync(folder).filter((f) => f.endsWith('.json'))) {
    const fixture = JSON.parse(readFileSync(new URL(file, folder), 'utf8'));
    const layout = resolveLayout(fixture.design as DesignDocument, fakeMeasure);
    expect(await disagreements(page, layout), file).toEqual([]);
  }
});

test('random nested layouts match the browser', async ({ page }) => {
  test.setTimeout(240_000);
  const failures: string[] = [];
  for (let seed = 1; seed <= 2000; seed += 1) {
    const layout = resolveLayout(randomDesign(seed), fakeMeasure);
    const found = await disagreements(page, layout);
    if (found.length > 0) failures.push(`seed ${seed}: ${found[0]}`);
  }
  console.log(`compared 2000 random designs; ${failures.length} disagree`);
  expect(failures.slice(0, 15)).toEqual([]);
});
