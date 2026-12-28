import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { snapshot } from './layers.mjs';
import { project, studio } from './studio.mjs';

const source = readFileSync(new URL('night-flight.json', import.meta.url), 'utf8');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const choose = (page, name) => page.getByRole('button', { name, exact: true });
const field = (page, name) =>
  page.getByRole(['Layer', 'Object', 'Material'].includes(name) ? 'combobox' : 'spinbutton', {
    name,
    exact: true,
  });
async function focused(page, label) {
  assert.ok(
    await field(page, label).evaluate((node) => document.activeElement === node),
    `focus should be on ${label}`,
  );
}
async function change(page, label, value, key = 'Tab') {
  const control = field(page, label);
  await control.fill(String(value));
  await control.press(key);
}

async function open(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'motion-'));
  const file = join(dir, 'flight.json');
  writeFileSync(file, options.source ?? source);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const server = await studio(file);
  t.after(() => server.close());
  const browser = await chromium.launch({
    args: options.noWebGL ? ['--disable-webgl', '--disable-gpu'] : [],
  });
  t.after(() => browser.close());
  assert.match(browser.version(), /^153\./);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
    javaScriptEnabled: options.scripts ?? true,
  });
  const local = [],
    external = [],
    errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith(server.url)) local.push(url.slice(server.url.length));
    else if (/^https?:/.test(url)) external.push(new URL(url).origin);
  });
  await page.goto(server.url);
  await page.locator('#poster').evaluate((image) => image.decode());
  assert.deepEqual(
    local.slice().sort(),
    options.scripts === false ? ['', 'studio.css'] : ['', 'studio.css', 'studio.js'],
  );
  return {
    page,
    local,
    file,
    read: () => readFileSync(file, 'utf8'),
    done: () => {
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
    },
  };
}

async function dimensions(page) {
  for (const [width, height, colorScheme] of [
    [375, 810, 'dark'],
    [768, 1024, 'light'],
    [1440, 960, 'light'],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      String(width),
    );
  }
}

test('timeline loads alone, freezes an identical SVG after scrubbing and honors reduced motion', async (t) => {
  const { page, local, read, done } = await open(t);
  await page.click('#motion');
  const image = page.locator('#workspace img');
  await image.waitFor();
  assert.ok(await page.locator('#cover').isHidden());
  const seek = async (ms) => {
    await page.getByRole('slider').evaluate((input, at) => {
      input.value = String(at);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, ms);
    const pixels = await image.evaluate(async (node) => {
      await node.decode();
      const raster = document.createElement('canvas');
      raster.width = node.naturalWidth;
      raster.height = node.naturalHeight;
      const context = raster.getContext('2d');
      context.drawImage(node, 0, 0);
      const rgba = context.getImageData(0, 0, raster.width, raster.height).data;
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', rgba)));
    });
    const svg = decodeURIComponent((await image.getAttribute('src')).split(',')[1]);
    assert.equal(hash(svg), hash(snapshot(project(source), ms)));
    return {
      pixels: Buffer.from(pixels).toString('hex'),
      svg: hash(svg),
      screen: hash(await image.screenshot()),
    };
  };
  await dimensions(page);
  const first = await seek(0);
  const midpoint = await seek(1200);
  assert.notEqual(first.pixels, midpoint.pixels);
  assert.notEqual(first.screen, midpoint.screen);
  await seek(2400);
  assert.deepEqual(await seek(1200), midpoint);
  const download = page.waitForEvent('download');
  await choose(page, 'Freeze SVG').click();
  const frozen = await download;
  assert.equal(frozen.suggestedFilename(), 'frame-1200.svg');
  assert.equal(hash(readFileSync(await frozen.path())), hash(snapshot(project(source), 1200)));
  await choose(page, 'First frame').click();
  await choose(page, 'Play').click();
  await page.waitForFunction(() => Number(document.querySelector('input[type=range]').value) > 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('button:disabled').filter({ hasText: 'Play' }).waitFor();
  assert.deepEqual(await seek(1200), midpoint);
  await page.emulateMedia({ media: 'print' });
  assert.ok(await page.locator('#poster').isVisible());
  assert.ok(await page.locator('#cover aside').isHidden());
  assert.ok(await page.locator('#workspace').isHidden());
  assert.ok(local.includes('motion.js'));
  assert.ok(!local.includes('scene.js') && !local.some((route) => route.startsWith('preview/')));
  assert.equal(read(), source);
  done();
});

test('edit, undo, redo, protect locked layers and refuse a concurrent write', async (t) => {
  const { page, file, read, done } = await open(t);
  await page.click('#motion');
  await field(page, 'Layer').focus();
  await field(page, 'Layer').selectOption('sky');
  await focused(page, 'Layer');
  assert.ok(await choose(page, 'Add motion').isDisabled());
  await field(page, 'Layer').selectOption('swift');
  await page.getByRole('slider').fill('300');
  await choose(page, 'Insert at playhead').click();
  await choose(page, '300 ms').waitFor();
  await change(page, 'Offset X', 13);
  await focused(page, 'Offset Y');
  await change(page, 'Offset Y', 6, 'Shift+Tab');
  await focused(page, 'Offset X');
  await page.click('#undo');
  assert.equal(await field(page, 'Offset Y').inputValue(), '0');
  await page.click('#undo');
  assert.equal(await field(page, 'Offset X').inputValue(), '0');
  await page.click('#redo');
  assert.equal(await field(page, 'Offset X').inputValue(), '13');
  // A rejected edit keeps the last good value and the same tab order.
  await change(page, 'Offset X', 1600);
  await focused(page, 'Offset Y');
  assert.equal(await field(page, 'Offset X').inputValue(), '13');
  assert.equal(await page.locator('#status').getAttribute('data-error'), 'true');
  await change(page, 'Out Y', -30, 'Shift+Tab');
  await focused(page, 'Out X');
  await change(page, 'Target Y', 21);
  await page.click('#scene');
  await page.getByText('Save or reset', { exact: false }).waitFor();
  assert.equal(read(), source);
  await page.click('#save');
  await page.getByText('Saved to the local project.').waitFor();
  const doc = project(read());
  assert.deepEqual(doc.design, project(source).design);
  assert.equal(doc.tracks[0].keyframes[1].x, 13);
  assert.equal(doc.tracks[0].path[0].c2.y, -30);
  assert.equal(doc.tracks[0].morph[0].points[0].y, 21);
  await page.reload();
  await page.click('#motion');
  await choose(page, '300 ms').click();
  assert.equal(await field(page, 'Offset X').inputValue(), '13');
  await change(page, 'Offset X', 4);
  appendFileSync(file, ' ');
  const disk = read();
  await page.click('#save');
  await page.locator('#status[data-error=true]').waitFor();
  assert.match(await page.locator('#status').textContent(), /changed on disk/);
  assert.equal(read(), disk);
  assert.equal(await field(page, 'Offset X').inputValue(), '4');
  await page.click('#reset');
  done();
});

test('3D loads alone, edits real scene materials and camera and keeps object IDs', async (t) => {
  const { page, local, read, done } = await open(t);
  await page.click('#scene');
  const preview = page.frameLocator('iframe');
  await preview.locator('.ak-3d-stage canvas').waitFor();
  await dimensions(page);
  await field(page, 'Object').focus();
  await field(page, 'Object').selectOption('base');
  await focused(page, 'Object');
  assert.ok(await field(page, 'Material').isDisabled());
  await field(page, 'Object').selectOption('core');
  await field(page, 'Material').selectOption('wireframe');
  await change(page, 'Camera X', 5);
  await focused(page, 'Camera Y');
  await change(page, 'Position Y', 1.8, 'Shift+Tab');
  await focused(page, 'Position X');
  await change(page, 'Position Y', 2);
  await focused(page, 'Position Z');
  const before = await page.locator('iframe').getAttribute('src');
  await choose(page, 'Preview scene').click();
  await page.getByText('Scene preview updated.').waitFor();
  assert.notEqual(await page.locator('iframe').getAttribute('src'), before);
  await preview.locator('.ak-3d-stage canvas').waitFor();
  assert.equal(read(), source);
  await page.click('#save');
  await page.getByText('Saved to the local project.').waitFor();
  const expected = project(source);
  expected.scene.objects[0].material = 'wireframe';
  expected.scene.objects[0].position[1] = 2;
  expected.scene.camera.position[0] = 5;
  assert.deepEqual(project(read()), expected);
  assert.ok(local.includes('scene.js') && local.some((route) => route.startsWith('preview/')));
  assert.ok(!local.includes('motion.js'));
  done();
});

test('no-WebGL devices get a labelled scene plan and a static policy still allows seeking', async (t) => {
  const doc = project(source);
  doc.policy = 'none';
  const { page, done } = await open(t, { noWebGL: true, source: JSON.stringify(doc) });
  await page.click('#scene');
  const preview = page.frameLocator('iframe');
  await preview.locator('.ak-3d-stage .ak-3d-poster').waitFor();
  await preview.getByText('West satellite', { exact: true }).first().waitFor();
  assert.equal(await preview.locator('canvas').count(), 0);
  await page.click('#motion');
  await page.getByRole('slider').fill('600');
  assert.ok(await choose(page, 'Play').isDisabled());
  assert.equal(await page.locator('output').textContent(), '600 / 2400 ms');
  done();
});

test('the initial poster remains readable without JavaScript', async (t) => {
  const { page, done } = await open(t, { scripts: false });
  assert.ok(await page.locator('#poster').isVisible());
  assert.equal(await page.locator('#poster').evaluate((node) => node.naturalWidth), 800);
  done();
});
