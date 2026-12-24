/** A deleted drawing brought back in a saved copy still saves. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('canvas-restore');

const fixture = readFileSync(
  fileURLToPath(new URL('../../fixtures/pages/canvas-frame.yaml', import.meta.url)),
  'utf8',
);

let editorCompiler: string;
test.beforeAll(async () => {
  editorCompiler = await buildEditorCompiler();
});

/** The page without its inert compiler and the spec it embeds. */
const drawing = (html: string) =>
  /<figure[^>]*ak-canvas[\s\S]*?<\/figure>/u.exec(
    html.replace(/<script type="text\/plain" id="ak-edit-compiler">[\s\S]*?<\/script>/u, ''),
  )?.[0];

async function open(page: Page, file: string): Promise<void> {
  await page.goto(pathToFileURL(file).href);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { akEditor?: { history: () => { ready: boolean } } }
          ).akEditor?.history().ready ?? false,
      ),
    )
    .toBe(true);
}

async function editMode(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: 'Edit', exact: true });
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
}

async function removeDrawing(page: Page): Promise<void> {
  await editMode(page);
  await page.locator('.ak-ed-doc [data-block-id="design-board"]').click();
  await page.getByRole('button', { name: 'Delete block' }).click();
}

/** Press Save and write the downloaded page over `file`. */
async function save(page: Page, file: string): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.keyboard.press('ControlOrMeta+s'),
  ]);
  const html = readFileSync((await download.path()) as string, 'utf8');
  writeFileSync(file, html);
  return html;
}

async function start(page: Page, name: string) {
  // Save by download, as a browser without a file picker does.
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'showSaveFilePicker');
    Reflect.deleteProperty(window, 'showOpenFilePicker');
  });
  const file = join(workspace.dir(), `${name}.html`);
  const html = compileEditable(fixture, { documentId: name, editorCompiler }).html;
  writeFileSync(file, html);
  await open(page, file);
  return { file, html };
}

test('saves a drawing restored from History in a copy saved without it', async ({ page }) => {
  const { file, html } = await start(page, 'from-history');
  await page.getByRole('button', { name: 'History' }).click();
  const panel = page.getByRole('dialog', { name: 'History' });
  await panel.getByRole('textbox', { name: 'Snapshot name' }).fill('With drawing');
  await panel.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(panel.locator('.ak-ed-panel-message')).toHaveText(/saved in this browser/);
  await panel.getByRole('button', { name: 'Close' }).click();

  await removeDrawing(page);
  expect(drawing(await save(page, file))).toBeUndefined();

  await open(page, file);
  await page.getByRole('button', { name: 'History' }).click();
  const entry = page.locator('.ak-ed-snap', { hasText: 'With drawing' });
  await entry.getByRole('button', { name: 'Restore' }).click();
  await entry.locator('.ak-ed-confirm').getByRole('button', { name: 'Restore' }).click();
  await expect(page.locator('.ak-ed-doc [data-block-id="design-board"]')).toBeVisible();
  expect(drawing(await save(page, file))).toBe(drawing(html));
});

test('saves a drawing restored from a draft in a copy saved without it', async ({ context }) => {
  const stale = await context.newPage();
  const { file, html } = await start(stale, 'from-draft');

  const other = await context.newPage();
  await other.addInitScript(() => {
    Reflect.deleteProperty(window, 'showSaveFilePicker');
    Reflect.deleteProperty(window, 'showOpenFilePicker');
  });
  await open(other, file);
  await removeDrawing(other);
  expect(drawing(await save(other, file))).toBeUndefined();
  await other.close();

  // The first tab still has the drawing, and leaves a draft with it.
  await editMode(stale);
  await stale.locator('.ak-ed-doc [data-block-id="revenue"] p').first().click();
  await stale.keyboard.press('End');
  await stale.keyboard.type(' Still rising.');
  await stale.evaluate(() =>
    (window as unknown as { akEditor: { flushDraft: () => Promise<void> } }).akEditor.flushDraft(),
  );
  await stale.close();

  const reopened = await context.newPage();
  await reopened.addInitScript(() => {
    Reflect.deleteProperty(window, 'showSaveFilePicker');
    Reflect.deleteProperty(window, 'showOpenFilePicker');
  });
  await open(reopened, file);
  const banner = reopened.getByRole('region', { name: 'Unsaved draft found' });
  await banner.getByRole('button', { name: 'Restore draft' }).click();
  await expect(reopened.locator('.ak-ed-doc [data-block-id="design-board"]')).toBeVisible();
  expect(drawing(await save(reopened, file))).toBe(drawing(html));
});
