/** A design frame pinned in pages: what a reader gets, and reopening it in the Studio. */
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import {
  embedFrame,
  frameStatus,
  recoverFrame,
  refreshFrame,
} from '../../src/canvas/bridge/refresh.js';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { compile } from '../../src/index.js';
import { row, state, test } from './canvas-studio-support.js';

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/pages/${name}`, import.meta.url)), 'utf8');

const HOST = `version: 1
meta:
  title: Host
blocks:
  - type: text
    text: Before the drawing.
`;

/** Write the fixture page beside the test and open it, noting anything fetched. */
const open = async (page: Page, folder: string) => {
  const file = join(folder, 'page.html');
  writeFileSync(file, compile(fixture('canvas-frame.yaml')).html);
  const fetched: string[] = [];
  page.on('request', (request) => {
    if (!/^(file|data):/.test(request.url())) fetched.push(request.url());
  });
  await page.goto(pathToFileURL(file).href);
  return fetched;
};

for (const width of [390, 1440]) {
  test(`reads and fits at ${width} px without scripts or a network`, async ({
    browser,
    studio,
  }) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      viewport: { width, height: 900 },
    });
    const page = await context.newPage();
    const fetched = await open(page, studio.folder);

    const art = page.getByRole('img', { name: /^A release goes from a drafted change/ });
    await expect(art).toBeVisible();
    const box = await art.boundingBox();
    expect(box?.width).toBeGreaterThan(200);
    expect(box?.width).toBeLessThanOrEqual(Math.min(width, 640));
    expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(2, 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );

    // The words of the drawing are read in the order they are seen.
    await expect(page.locator('.ak-canvas .ak-sr li')).toHaveText([
      'How a release ships',
      'Draft the change',
      'Review it twice',
      'Ship to staging',
      'Revenue',
      'Read the full report',
    ]);
    await page.getByRole('link', { name: 'Revenue', exact: true }).click();
    expect(page.url()).toContain('#ak-sec-revenue');

    await page.emulateMedia({ media: 'print' });
    await expect(art).toBeVisible();
    // Printing neither stretches a frame past itself nor loses its proportions.
    const printed = await art.boundingBox();
    expect(printed?.width).toBeLessThanOrEqual(Math.min(width, 640));
    expect((printed?.width ?? 0) / (printed?.height ?? 1)).toBeCloseTo(2, 1);
    expect(fetched).toEqual([]);
    await context.close();
  });
}

test('reopens a linked frame in the Studio and refreshes one page only', async ({
  page,
  studio,
}) => {
  const design = join(studio.folder, 'demo.akdesign');
  writeFileSync(design, fixture('assets/release-path.akdesign'));
  const [first, second] = ['first.yaml', 'second.yaml'].map((name) => {
    const file = join(studio.folder, name);
    writeFileSync(file, HOST);
    embedFrame(file, { design, frame: 'board', alt: 'The release path' });
    return file;
  }) as [string, string];
  const untouched = readFileSync(second, 'utf8');
  const before = readFileSync(first, 'utf8');

  await studio.open(page);
  await row(page, 'title').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');

  // Saving the design changes no page by itself.
  expect(readFileSync(first, 'utf8')).toBe(before);
  expect(frameStatus(first).map((frame) => frame.status)).toEqual(['changed']);

  refreshFrame(first);
  expect(frameStatus(first).map((frame) => frame.status)).toEqual(['current']);
  expect(readFileSync(second, 'utf8')).toBe(untouched);
  expect(frameStatus(second).map((frame) => frame.status)).toEqual(['changed']);
});

test('opens a recovered copy of a deleted source with the same layers', async ({
  page,
  studio,
}) => {
  const host = join(studio.folder, 'page.yaml');
  writeFileSync(host, HOST);
  // The page was linked to a design that is deleted afterwards.
  const linked = join(studio.folder, 'art.akdesign');
  writeFileSync(linked, fixture('assets/release-path.akdesign'));
  embedFrame(host, { design: linked, frame: 'board', alt: 'The release path' });
  rmSync(linked);
  rmSync(join(studio.folder, 'demo.akdesign'));
  expect(frameStatus(host).map((frame) => frame.status)).toEqual(['source-missing']);
  expect(compile(readFileSync(host, 'utf8')).html).toContain('How a release ships');

  recoverFrame(host, { out: join(studio.folder, 'demo.akdesign') });

  await studio.open(page);
  for (const id of ['board', 'title', 'label-1', 'numbers', 'more'])
    await expect(row(page, id)).toBeAttached();
});

test('opens in an editable copy with the drawing in place', async ({ page, studio }) => {
  const editorCompiler = await buildEditorCompiler();
  const file = join(studio.folder, 'editable.html');
  writeFileSync(file, compileEditable(fixture('canvas-frame.yaml'), { editorCompiler }).html);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(pathToFileURL(file).href);
  await expect(page.getByRole('img', { name: /^A release goes/ }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('loads and republishes a page with a compressed design font', async ({ page, studio }) => {
  const bytes = readFileSync(
    fileURLToPath(new URL('../../assets/fonts/geist/latin.woff2', import.meta.url)),
  );
  const design = JSON.parse(fixture('assets/release-path.akdesign'));
  design.nodes.title.textStyle = { ...design.nodes.title.textStyle, fontFamily: 'Brand Sans' };
  design.assets = {
    ...design.assets,
    brand: {
      mime: 'font/woff2',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
      data: bytes.toString('base64'),
      family: 'Brand Sans',
      weight: [100, 900],
      fontStyle: 'normal',
    },
  };
  const source = join(studio.folder, 'brand.akdesign');
  writeFileSync(source, JSON.stringify(design));
  const host = join(studio.folder, 'brand.yaml');
  writeFileSync(host, HOST);
  embedFrame(host, { design: source, frame: 'board', alt: 'The release path' });
  const file = join(studio.folder, 'brand.html');
  const editorCompiler = await buildEditorCompiler();
  writeFileSync(file, compileEditable(readFileSync(host, 'utf8'), { editorCompiler }).html);
  await page.goto(pathToFileURL(file).href);

  // The browser's own font checks accept the rewritten file.
  const loaded = await page.evaluate(async () => {
    const faces = [...document.fonts].filter((face) => face.family.includes('AKC '));
    await Promise.all(faces.map((face) => face.load().catch(() => undefined)));
    return faces.map((face) => face.status);
  });
  expect(loaded).toContain('loaded');
  expect(loaded).not.toContain('error');

  // The page's own compiler has no zlib, and still builds the published copy.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.locator('.ak-ed-doc [data-block-id]').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Edited.');
  await page.getByRole('button', { name: 'More options' }).click();
  const [published] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download: Export published page' }).click(),
  ]);
  const html = readFileSync(await published.path(), 'utf8');
  expect(html).toContain('AKC ');
  expect(html).toContain('Edited.');
});

test('prints a tall frame on one page, in its proportions', async ({ page, studio }) => {
  const size = { width: 390, height: 1600 };
  const source = join(studio.folder, 'tall.akdesign');
  writeFileSync(
    source,
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'tall',
      name: 'Tall',
      children: ['board'],
      nodes: {
        board: {
          id: 'board',
          type: 'artboard',
          x: 0,
          y: 0,
          ...size,
          children: [],
          fills: [{ kind: 'solid', color: '#4f46e5' }],
        },
      },
    }),
  );
  const host = join(studio.folder, 'tall.yaml');
  writeFileSync(host, HOST);
  embedFrame(host, { design: source, frame: 'board', alt: 'A tall frame' });
  const file = join(studio.folder, 'tall.html');
  writeFileSync(file, compile(readFileSync(host, 'utf8')).html);
  // An A4 sheet in CSS pixels.
  await page.setViewportSize({ width: 794, height: 1123 });
  await page.goto(pathToFileURL(file).href);

  const art = page.getByRole('img', { name: 'A tall frame' });
  const onScreen = await art.boundingBox();
  expect(onScreen?.height).toBeCloseTo(size.height, 0);

  await page.emulateMedia({ media: 'print' });
  const printed = await art.boundingBox();
  expect(printed?.height).toBeLessThanOrEqual(1123 * 0.85);
  expect((printed?.width ?? 0) / (printed?.height ?? 1)).toBeCloseTo(size.width / size.height, 2);
});
