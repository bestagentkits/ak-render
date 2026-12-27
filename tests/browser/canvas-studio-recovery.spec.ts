/** The shipped Studio uses SVG. An independent lost GL device must not own
 * the document, its edits or its history. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { field, layer, ready, row, type Studio, state, test } from './canvas-studio-support.js';

async function editAndSave(page: Page, studio: Studio, duringEdit: () => Promise<void>) {
  const path = join(studio.folder, 'demo.akdesign');
  const original = readFileSync(path, 'utf8');
  await studio.open(page);
  await row(page, 'screen').click();
  await row(page, 'screen').press('ArrowRight');
  await row(page, 'tilted').click();
  const edited = layer(page, 'tilted');
  const before = await edited.getAttribute('transform');
  await field(page, 'X').fill('100');
  await field(page, 'X').press('Enter');
  await page.locator('.stage').focus();
  await page.keyboard.press('Control+Shift+L');
  const lock = page.locator('.inspector').getByRole('button', { name: 'Lock position' });
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  const transform = await edited.getAttribute('transform');
  if (!transform || transform === before) throw new Error('Edit did not reach the stage');
  await duringEdit();
  await expect(state(page)).toHaveText('Unsaved changes');
  await expect(edited).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(edited).toHaveAttribute('transform', transform);
  expect(readFileSync(path, 'utf8')).toBe(original);
  await page.keyboard.press('Control+z');
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Control+Shift+z');
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  expect(JSON.parse(readFileSync(path, 'utf8')).nodes.tilted).toMatchObject({
    x: 100,
    locks: { geometry: true },
  });
  await page.reload();
  await ready(page);
  await expect(edited).toHaveAttribute('transform', transform);
}

test('a lost WebGL device leaves an unsaved locked edit and history intact @gl', async ({
  page,
  studio,
}) => {
  await editAndSave(page, studio, async () => {
    const lost = await page.evaluate(async () => {
      const context = document.createElement('canvas').getContext('webgl2');
      const control = context?.getExtension('WEBGL_lose_context');
      if (!context || !control) throw new Error('Expected a WebGL2 context with loss simulation');
      return new Promise<boolean>((resolve) => {
        context.canvas.addEventListener(
          'webglcontextlost',
          (event) => {
            event.preventDefault();
            resolve(context.isContextLost());
          },
          { once: true },
        );
        control.loseContext();
      });
    });
    expect(lost).toBe(true);
  });
});

const software = test.extend({ launchOptions: { args: ['--disable-gpu', '--disable-webgl'] } });
software('supports editing from startup without WebGL', async ({ page, studio }) => {
  await editAndSave(page, studio, async () => {
    expect(
      await page.evaluate(() => document.createElement('canvas').getContext('webgl2') === null),
    ).toBe(true);
  });
});

test('panning culls only clipped roots and restores them in place', async ({ page, studio }) => {
  const path = join(studio.folder, 'demo.akdesign');
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  const remote = { ...doc.nodes.screen, x: 4000, children: [] };
  doc.children.push('far', 'open', 'stroked');
  doc.nodes.far = { ...remote, id: 'far' };
  doc.nodes.open = { ...remote, id: 'open', clip: false, children: ['overflow'] };
  doc.nodes.overflow = { ...doc.nodes.plate, id: 'overflow', x: -3990, y: 200 };
  doc.nodes.stroked = {
    ...remote,
    id: 'stroked',
    strokes: [{ paint: { kind: 'solid', color: '#882244' }, width: 10 }],
  };
  writeFileSync(path, JSON.stringify(doc));
  await studio.open(page);
  const far = layer(page, 'far');
  const original = await far.elementHandle();
  await row(page, 'screen').dblclick();
  await expect(far).toHaveAttribute('display', 'none');
  await expect(layer(page, 'overflow')).toBeInViewport();
  await expect(layer(page, 'stroked')).not.toHaveAttribute('display', 'none');
  await row(page, 'far').dblclick();
  await expect(far).toBeInViewport();
  await expect(layer(page, 'screen')).toHaveAttribute('display', 'none');
  expect(await far.evaluate((node, old) => node === old, original)).toBe(true);
  await page.locator('.stage').press('0');
  await expect(layer(page, 'screen')).toBeInViewport();
  await expect(far).toBeInViewport();
});

declare const StageTest: {
  App: typeof import('../../src/canvas/studio/client/app.js').App;
  Stage: typeof import('../../src/canvas/studio/client/stage.js').Stage;
  emptyDesign: typeof import('../../src/design/create.js').emptyDesign;
};

// The Studio does not expose a switch for clipping in its inspector. Drive the
// same Stage and App directly, with no test-only API in the shipped bundle.
test('an empty offscreen artboard reappears after an edit or load removes clipping', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      contents: `
      export { App } from './src/canvas/studio/client/app.ts';
      export { Stage } from './src/canvas/studio/client/stage.ts';
      export { emptyDesign } from './src/design/create.ts';
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'StageTest',
  });
  await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? '' });
  const result = await page.evaluate(() => {
    const { App, Stage, emptyDesign } = StageTest;
    const app = new App();
    const stage = new Stage(app);
    stage.element.setAttribute('width', '800');
    stage.element.setAttribute('height', '500');
    document.body.append(stage.element);
    const fixture = (clip: boolean) => {
      const doc = emptyDesign('demo');
      doc.children = ['far'];
      doc.nodes.far = {
        id: 'far',
        type: 'artboard',
        x: 4000,
        y: 45,
        width: 250,
        height: 125,
        children: [],
        clip,
        fills: [{ kind: 'solid', color: '#cc3366' }],
      };
      return doc;
    };
    const width = () => stage.layer('far')?.getBoundingClientRect().width;
    app.load('demo.akdesign', fixture(true), []);
    const hidden = width();
    const changed = app.run([{ type: 'set', id: 'far', props: { clip: false } }]);
    stage.pan(-3900, 0);
    const edited = width();
    stage.pan(3900, 0);
    app.load('demo.akdesign', fixture(true), []);
    const hiddenAgain = width();
    app.load('open.akdesign', fixture(false), []);
    stage.pan(-3900, 0);
    return { hidden, changed, edited, hiddenAgain, reopened: width() };
  });
  expect(result).toEqual({ hidden: 0, changed: true, edited: 250, hiddenAgain: 0, reopened: 250 });
});
