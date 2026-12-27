import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { buildCanvasEditor } from '../../scripts/editor-compiler-bundle.mjs';
import { assemble, type Payload } from '../../src/canvas/offline/file.js';
import { pack } from '../../src/canvas/offline/pack.js';
import { serializeDesign } from '../../src/design/serialize.js';
import { board } from '../unit/canvas-export-fixtures.js';
import { postcard } from '../unit/canvas-offline-fixtures.js';

let html: string;
test.beforeAll(async () => {
  const runtime = await buildCanvasEditor();
  html = assemble(pack(postcard()), runtime).html;
});

function fixture(name = 'autumn.html') {
  const path = test.info().outputPath(name);
  writeFileSync(path, html);
  return pathToFileURL(path).href;
}

async function offline(page: Page) {
  await page.context().setOffline(true);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (request.resourceType() !== 'document' || !request.url().startsWith('file:'))
      errors.push(request.url().slice(0, 150));
  });
  page.on('websocket', (socket) => errors.push(socket.url()));
  return errors;
}

function draft(page: Page) {
  return page.frameLocator('#editor iframe').getByRole('textbox', { name: 'Layer text' });
}

async function edit(page: Page, text: string) {
  await page.getByRole('combobox', { name: 'Layer' }).selectOption('title');
  await draft(page).fill(text);
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('#status')).toContainText('Unsaved changes');
}

async function take(page: Page, label: string, name: string) {
  const transfer = page.waitForEvent('download');
  await page.getByRole('button', { name: label, exact: true }).click();
  const file = await transfer;
  const output = test.info().outputPath(name);
  await file.saveAs(output);
  return output;
}

const payload = (page: Page) =>
  page
    .locator('#ak-canvas-source')
    .evaluate((element) => JSON.parse(element.textContent ?? '') as Payload);

test('file:// edits with download fallback reopen offline and publish only the visible frame', async ({
  page,
}) => {
  const errors = await offline(page);
  await page.addInitScript(() =>
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }),
  );
  const original = fixture();
  await page.goto(original);
  await expect(page.locator('#status')).toContainText('File picker unavailable');
  await expect(page.locator('script')).toHaveCount(2);
  const start = await payload(page);
  await page.getByRole('combobox', { name: 'Layer' }).selectOption('title');
  await draft(page).fill('Huế mùa thu');
  await page.getByRole('button', { name: 'Save a copy' }).click();
  await expect(page.locator('#status')).toContainText('pending text');
  await expect(draft(page)).toHaveValue('Huế mùa thu');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('#status')).toContainText('Unsaved changes');
  const copy = await take(page, 'Save a copy', 'copy.html');
  await expect(page.locator('#status')).toContainText('picker is unavailable');
  expect(readFileSync(new URL(original), 'utf8')).toBe(html);
  await page.goto(pathToFileURL(copy).href);
  await expect(page.locator('#status')).toContainText('File picker unavailable');
  const saved = await payload(page);
  expect(saved.id).not.toBe(start.id);
  const native = JSON.parse(saved.source);
  expect(native.nodes.title.text).toBe('Huế mùa thu');
  expect(native.nodes['hidden-note'].text).toBe('PRIVATE PRESS NOTE');
  expect(native.nodes.paper.locks).toEqual({ geometry: true });
  expect(native.assets).toEqual(postcard().assets);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await page.getByRole('combobox', { name: 'Layer' }).selectOption('title');
  await expect(draft(page)).toHaveValue('Huế mùa thu');
  await edit(page, 'Đà Lạt');
  const nativePath = await take(page, 'Download .akdesign', 'source.akdesign');
  native.nodes.title.text = 'Đà Lạt';
  expect(readFileSync(nativePath, 'utf8')).toBe(serializeDesign(native));
  page.on('dialog', (dialog) => dialog.accept());
  const published = await take(page, 'Publish HTML', 'public.html');
  const output = readFileSync(published, 'utf8');
  expect(output).not.toMatch(
    /ak-canvas-|akdesign|PRIVATE PRESS NOTE|press-private|<script\b|<iframe\b|Save a copy/i,
  );
  expect(output).not.toContain(saved.id);
  expect(output).toContain('Press Sans');
  await page.goto(pathToFileURL(published).href);
  await expect(page.locator('body')).toContainText('Đà Lạt');
  expect(
    await page.evaluate(async () => {
      await document.fonts.ready;
      return Array.from(document.fonts).some(
        (face) => face.family.includes('Press Sans') && face.status === 'loaded',
      );
    }),
  ).toBe(true);
  expect(errors).toEqual([]);
});

test('Save a copy writes a new local file and reopens with an independent history', async ({
  page,
}) => {
  const errors = await offline(page);
  const saved = test.info().outputPath('saved.html');
  // Chromium denies OPFS to file: pages. Stand in for the OS picker with a
  // handle that can read or create only this test's destination on disk.
  await page.exposeFunction('pickedSize', () => (existsSync(saved) ? statSync(saved).size : 0));
  await page.exposeFunction('writePickedFile', (html: string) =>
    writeFileSync(saved, html, { flag: 'wx' }),
  );
  await page.addInitScript(() => {
    const host = window as unknown as {
      pickedSize: () => Promise<number>;
      writePickedFile: (html: string) => Promise<void>;
    };
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async () => ({
        name: 'saved.html',
        queryPermission: async () => 'granted',
        getFile: async () => ({ size: await host.pickedSize() }),
        createWritable: async () => {
          let staged = '';
          return {
            write: async (text: string) => {
              staged = text;
            },
            close: () => host.writePickedFile(staged),
          };
        },
      }),
    });
  });
  await page.goto(fixture());
  await edit(page, 'Mùa xuân');
  await page.getByRole('button', { name: 'Save a copy' }).click();
  await expect(page.locator('#status')).toContainText('Saved a new editable copy');
  const written = readFileSync(saved, 'utf8');
  await page.goto(pathToFileURL(saved).href);
  await page.getByRole('combobox', { name: 'Layer' }).selectOption('title');
  await expect(draft(page)).toHaveValue('Mùa xuân');
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await edit(page, 'Hạ');
  await take(page, 'Save a copy', 'fresh.html');
  await expect(page.locator('#status')).toContainText('left unchanged');
  expect(readFileSync(saved, 'utf8')).toBe(written);
  expect(errors).toEqual([]);
});

test('cancellation, denied permission and aborted writes keep the draft and the original', async ({
  page,
}) => {
  const errors = await offline(page);
  const path = fixture();
  await page.addInitScript(() => {
    let calls = 0;
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async () => {
        calls++;
        if (calls === 1) throw new DOMException('Cancel', 'AbortError');
        return {
          queryPermission: async () => (calls === 2 ? 'prompt' : 'granted'),
          requestPermission: async () => 'denied',
          getFile: async () => ({ size: 0 }),
          createWritable: async () => ({
            write: async () => {
              throw new Error('Device full');
            },
            abort: async () => {
              document.body.dataset.aborted = 'yes';
            },
          }),
        };
      },
    });
  });
  await page.goto(path);
  await edit(page, 'Biển xanh');
  let count = 0;
  page.on('download', () => count++);
  await page.getByRole('button', { name: 'Save a copy' }).click();
  await expect(page.locator('#status')).toContainText('Save cancelled');
  expect(count).toBe(0);
  await take(page, 'Save a copy', 'denied.html');
  await expect(page.locator('#status')).toContainText('permission was denied');
  const fallback = await take(page, 'Save a copy', 'aborted.html');
  await expect(page.locator('#status')).toContainText('Could not write');
  await expect(page.locator('body')).toHaveAttribute('data-aborted', 'yes');
  await expect(draft(page)).toHaveValue('Biển xanh');
  expect(readFileSync(new URL(path), 'utf8')).toBe(html);
  expect(count).toBe(2);
  await page.goto(pathToFileURL(fallback).href);
  await page.getByRole('combobox', { name: 'Layer' }).selectOption('title');
  await expect(draft(page)).toHaveValue('Biển xanh');
  expect(errors).toEqual([]);
});

test('no-script preview is readable and the editor fits small and large screens', async ({
  page,
  browser,
}) => {
  const errors = await offline(page);
  const path = fixture();
  const preview = await browser.newPage({ javaScriptEnabled: false, offline: true });
  try {
    await preview.goto(path);
    await expect(preview.locator('#preview')).toBeVisible();
    await expect(preview.locator('#status')).toContainText('Enable JavaScript');
    expect(
      await preview.locator('#preview').evaluate((el) => (el as HTMLImageElement).naturalWidth),
    ).toBe(700);
    await expect(preview.locator('#files')).toBeHidden();
  } finally {
    await preview.close();
  }
  await page.goto(path);
  await page.getByRole('combobox', { name: 'Layer' }).selectOption('title');
  await expect(draft(page)).toHaveValue('Mùa vàng');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 768, 375]) {
      await page.setViewportSize({ width, height: 950 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: test.info().outputPath(`canvas-${browser.version()}-${colorScheme}-${width}.png`),
        fullPage: true,
      });
    }
  }
  expect(errors).toEqual([]);
});

test('without a required picture decoder the preview and complete source remain available', async ({
  page,
}) => {
  const errors = await offline(page);
  const bytes = readFileSync('fixtures/canvas/image/quadrants.png');
  const design = board(
    [{ id: 'photo', type: 'image', asset: 'photo', x: 0, y: 0, width: 60, height: 60 }],
    {
      assets: {
        photo: {
          mime: 'image/png',
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          data: bytes.toString('base64'),
        },
      },
    },
  );
  const path = test.info().outputPath('photo.html');
  writeFileSync(path, assemble(pack(design), await buildCanvasEditor()).html);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'createImageBitmap', { value: undefined });
  });
  await page.goto(pathToFileURL(path).href);
  await expect(page.locator('#status')).toContainText('cannot decode embedded pictures');
  await expect(page.locator('#preview')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save a copy' })).toBeDisabled();
  const native = await take(page, 'Download .akdesign', 'photo.akdesign');
  expect(readFileSync(native, 'utf8')).toBe(serializeDesign(design));
  expect(errors).toEqual([]);
});

test('print uses the last applied state across draft, cancel, undo and redo', async ({ page }) => {
  const errors = await offline(page);
  await page.goto(fixture());
  const print = async (name: string, expected: string, absent: string, pending: boolean) => {
    const file = test.info().outputPath(`${name}.pdf`);
    await page.pdf({ path: file, printBackground: true });
    const text = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' })
      .normalize('NFC')
      .replace(/\s+/gu, ' ');
    expect(text).toContain(expected);
    expect(text).not.toContain(absent);
    expect(text.includes('Pending text is excluded')).toBe(pending);
    expect(text).not.toMatch(/DRAFTONLY|PRIVATE PRESS NOTE|press-private|akdesign|Save a copy/);
  };
  await edit(page, 'GOOD');
  await draft(page).fill('DRAFTONLY');
  await print('pending', 'GOOD', 'Mùa vàng', true);
  await expect(draft(page)).toHaveValue('DRAFTONLY');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await print('cancel', 'GOOD', 'Mùa vàng', false);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(draft(page)).toHaveValue('Mùa vàng');
  await draft(page).fill('DRAFTONLY');
  await print('undo', 'Mùa vàng', 'GOOD', true);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(draft(page)).toHaveValue('GOOD');
  await draft(page).fill('DRAFTONLY');
  await print('redo', 'GOOD', 'Mùa vàng', true);
  await expect(draft(page)).toHaveValue('DRAFTONLY');
  expect(errors).toEqual([]);
});
