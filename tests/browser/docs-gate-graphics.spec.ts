/**
 * The editor previews blocks from a copy of the compiled page while that page
 * stays hidden. A drawing whose fills, masks or filters point at ids has to
 * paint the same in the preview as on the page, in Edit, in Read after an
 * edit, and in print after a save.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { build } from 'esbuild';
import { parse } from 'yaml';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { browserWorkspace } from './browser-workspace.js';
import {
  fakeFileSystem,
  placeCaretAtEnd,
  ready,
  setMode,
  useGateEngine,
} from './docs-gate-support.js';

useGateEngine();
const workspace = browserWorkspace('docs-gate-graphics');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const fixture = (name: string) =>
  parse(
    readFileSync(fileURLToPath(new URL(`../../fixtures/3d/${name}.yaml`, import.meta.url)), 'utf8'),
  ) as { meta: Record<string, unknown>; blocks: unknown[] };

const series = [{ label: 'Orders', values: [3, 5, 4] }];
const labels = ['T1', 'T2', 'T3'];

const PAGES: Record<string, () => { blocks: unknown[] }> = {
  charts: () => ({
    version: 1,
    meta: { title: 'Charts', locale: 'en' },
    blocks: [
      { type: 'chart', kind: 'bar', title: 'Bars', labels, series },
      { type: 'chart', kind: 'area', title: 'Area', labels, series },
      { type: 'kpi', items: [{ label: 'Orders', value: '1.204', series: [3, 4, 6, 5, 8] }] },
    ],
  }),
  ...Object.fromEntries(
    [
      'text-3d-hero',
      'morph-3d-shapes',
      'globe-3d-routes',
      'timeline-3d-space',
      'shader-3d-controls',
      'particles-3d-galaxy',
      'terrain-3d-alpine',
      'bars-3d-dense',
      'scatter-3d-basic',
      'network-3d-basic',
    ].map((name) => [name, () => fixture(name)]),
  ),
};

/** Drawings in `root` that point at an id, sized alike so two copies compare. */
async function drawings(target: Page, root: string): Promise<Buffer[]> {
  const found = target.locator(`${root} svg`);
  const shots: Buffer[] = [];
  for (let index = 0; index < (await found.count()); index += 1) {
    const svg = found.nth(index);
    const refers = await svg.evaluate((node) =>
      /url\((?:&quot;|["'])?#|href="#/u.test(node.outerHTML),
    );
    if (!refers || !(await svg.isVisible())) continue;
    await svg.evaluate((node) => {
      const style = (node as SVGElement).style;
      style.setProperty('width', '480px', 'important');
      style.setProperty('height', '270px', 'important');
      style.setProperty('max-width', 'none', 'important');
      style.setProperty('background', 'var(--ak-color-background)', 'important');
      // Both copies start on a whole pixel; otherwise the half pixel between
      // their layouts shows up along every hard edge.
      style.setProperty('position', 'relative', 'important');
      const at = node.getBoundingClientRect();
      style.setProperty('left', `${Math.round(at.x) - at.x}px`, 'important');
      style.setProperty('top', `${Math.round(at.y + scrollY) - at.y - scrollY}px`, 'important');
    });
    // The fixed toolbar would otherwise be part of the picture. The page's CSP
    // refuses an injected stylesheet, so it is hidden through the style object.
    const toolbar = (visibility: string) =>
      target.evaluate((value) => {
        const bar = document.querySelector<HTMLElement>('.ak-ed-bar');
        bar?.style.setProperty('visibility', value);
      }, visibility);
    await toolbar('hidden');
    shots.push(await svg.screenshot({ animations: 'disabled' }));
    await toolbar('');
  }
  return shots;
}

/** The share of pixels that differ visibly between two screenshots. */
async function difference(blank: Page, a: Buffer, b: Buffer): Promise<number> {
  return blank.evaluate(
    async ([first, second]) => {
      // Compared at a fifth of the size: a one-pixel shift of the frame is not
      // a difference, a fill or a mask that no longer paints is.
      const pixels = async (data: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = new OffscreenCanvas(96, 54);
        const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        context.imageSmoothingQuality = 'high';
        // The outermost 4% is the frame: its hairline and rounded corners.
        const [w, h] = [image.width, image.height];
        context.drawImage(image, w * 0.04, h * 0.04, w * 0.92, h * 0.92, 0, 0, 96, 54);
        return context.getImageData(0, 0, 96, 54).data;
      };
      const x = await pixels(first as string);
      const y = await pixels(second as string);
      let changed = 0;
      for (let i = 0; i < x.length; i += 4) {
        const delta = Math.max(
          Math.abs((x[i] as number) - (y[i] as number)),
          Math.abs((x[i + 1] as number) - (y[i + 1] as number)),
          Math.abs((x[i + 2] as number) - (y[i + 2] as number)),
        );
        if (delta > 16) changed += 1;
      }
      return changed / (96 * 54);
    },
    [a.toString('base64'), b.toString('base64')],
  );
}

for (const [name, page] of Object.entries(PAGES)) {
  test(`${name}: previews paint like the page`, async ({
    browser,
    page: target,
    context,
  }, testInfo) => {
    test.setTimeout(90_000);
    const source = page();
    const spec = {
      ...source,
      blocks: [{ type: 'text', id: 'note', text: 'Note.' }, ...source.blocks],
    };
    const html = compileEditable(spec, { editorCompiler: bundle }).html;
    const path = join(workspace.dir(), `${name}.html`);
    writeFileSync(path, html, 'utf8');
    await target.emulateMedia({ reducedMotion: 'reduce' });
    // The page as written, without its scripts, is what a preview must match.
    const still = await browser.newContext({ javaScriptEnabled: false });
    const page0 = await still.newPage();
    await page0.emulateMedia({ reducedMotion: 'reduce' });
    await page0.goto(`file://${path}`);
    const original = await drawings(page0, '#ak-main-content');
    await page0.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    const printed = await drawings(page0, '#ak-main-content');
    await still.close();
    await fakeFileSystem(target, { [`${name}.html`]: html });
    await target.goto(`file://${path}`);
    await ready(target);
    test.skip(original.length === 0, 'no drawing on this page points at an id');

    const blank = await context.newPage();
    const same = async (when: string, original: Buffer[]) => {
      const shown = await drawings(target, '.ak-ed-host');
      expect(shown.length, when).toBe(original.length);
      for (const [index, shot] of shown.entries()) {
        const changed = await difference(blank, original[index] as Buffer, shot);
        if (changed >= 0.02) {
          // Kept with the results: the workspace goes when the worker exits.
          const kept = testInfo.outputPath(`${name}-page.png`);
          writeFileSync(kept, original[index] as Buffer);
          writeFileSync(testInfo.outputPath(`${name}-preview.png`), shot);
          console.log('differs', dirname(kept), name, when, index);
        }
        expect(changed, `${when}, drawing ${index + 1}`).toBeLessThan(0.02);
      }
    };
    await setMode(target, 'edit');
    await same('Edit', original);
    await placeCaretAtEnd(target, 'note');
    await target.keyboard.insertText(' Changed.');
    await setMode(target, 'read');
    await same('Read after an edit', original);
    await target.keyboard.press('Control+s');
    await expect(target.locator('.ak-ed-status')).toContainText(`${name}.html`, {
      timeout: 30_000,
    });
    await target.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    await same('print after Save', printed);
  });
}

test('a preview re-ids every definition and every reference to it', async ({ page: target }) => {
  const script = await build({
    entryPoints: [fileURLToPath(new URL('../../src/editor/runtime/snapshot.js', import.meta.url))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'snapshot',
  });
  await target.setContent(`<main><figure data-ak-id="f"><svg aria-labelledby="t d">
    <title id="t">T</title><desc id="d">D</desc>
    <style>.a{fill:url(#g)}</style>
    <defs><linearGradient id="g"/><clipPath id="c"/><mask id="m"/><marker id="k"/>
    <filter id="f"/><path id="p"/></defs>
    <rect fill="url(#g)" clip-path="url(#c)" mask="url(&quot;#m&quot;)" filter="url(#f)"
      marker-end="url(#k)" aria-describedby="d"/>
    <use href="#p"/><use xlink:href="#p"/><a href="#elsewhere">x</a></svg></figure></main>`);
  await target.addScriptTag({ content: script.outputFiles[0]?.text ?? '' });
  const result = await target.evaluate(() => {
    const main = document.querySelector('main') as HTMLElement;
    const take = (
      window as unknown as {
        snapshot: { pageSnapshot: (m: HTMLElement) => (id: string) => HTMLElement };
      }
    ).snapshot.pageSnapshot(main);
    document.body.append(take('f'), take('f'));
    const ids = [...document.querySelectorAll('[id]')].map((node) => node.id);
    const copy = document.body.lastElementChild as HTMLElement;
    const own = new Set([...copy.querySelectorAll('[id]')].map((node) => node.id));
    const refs: string[] = [];
    for (const node of copy.querySelectorAll('*')) {
      for (const attribute of node.attributes) {
        if (/^aria-/u.test(attribute.name)) refs.push(...attribute.value.split(' '));
        else if (/href$/u.test(attribute.name)) refs.push(attribute.value.slice(1));
        else for (const m of attribute.value.matchAll(/url\("?#([^")]+)/gu)) refs.push(m[1] ?? '');
      }
    }
    for (const m of (copy.querySelector('style')?.textContent ?? '').matchAll(/url\(#([^)]+)/gu))
      refs.push(m[1] ?? '');
    return {
      duplicates: ids.length - new Set(ids).size,
      outside: refs.filter((id) => !own.has(id)),
      count: refs.length,
    };
  });
  // The link to an id outside the block stays as written.
  expect(result).toEqual({ duplicates: 0, outside: ['elsewhere'], count: 12 });
});
