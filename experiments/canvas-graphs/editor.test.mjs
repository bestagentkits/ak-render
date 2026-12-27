import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { editor } from './build.mjs';
import { drawing } from './drawing.mjs';
import { graphOf, parse } from './graph.mjs';
import { published } from './handoff.mjs';

async function open(t, name, setup = () => {}) {
  const doc = parse(readFileSync(new URL(`examples/${name}.json`, import.meta.url), 'utf8'));
  setup(doc);
  const dir = mkdtempSync(join(tmpdir(), 'canvas-board-'));
  const file = join(dir, 'initial.html');
  writeFileSync(file, editor(doc));
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.match(browser.version(), /^153\./);
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, offline: true });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push(new URL(r.url()).origin);
  });
  page.setDefaultTimeout(12000);
  await page.goto(pathToFileURL(file).href);
  await page.locator('#surface svg').waitFor();
  async function download(id, filename) {
    const wait = page.waitForEvent('download');
    await page.click(`#${id}`);
    const target = join(dir, filename);
    await (await wait).saveAs(target);
    return target;
  }
  async function save() {
    return parse(readFileSync(await download('json', 'current.json'), 'utf8'));
  }
  return { page, doc, download, save, done: () => assert.deepEqual(errors, []) };
}
const svgEdges = (page) =>
  page
    .locator('[data-edge-id]')
    .evaluateAll((elements) =>
      elements.map((e) => [e.dataset.edgeId, e.dataset.from, e.dataset.to]),
    );
const expected = (doc) => doc.edges.map((e) => [e.id, e.from, e.to]);
async function arrange(page, direction) {
  await page.selectOption('#direction', direction);
  await page.click('#arrange');
  await page.waitForFunction(() => !document.querySelector('main').inert);
  assert.match(await page.textContent('#status'), /Updated/);
}
async function drag(page, id) {
  const g = page.locator(`[data-node-id="${id}"]`);
  const box = await g.boundingBox();
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 48, y + 20, { steps: 6 });
  await page.mouse.up();
}
async function clear(page) {
  const labels = await page.locator('[data-node-id=archive] text').allTextContents();
  assert.equal(labels.slice(1).join(' '), 'Reading archive');
  const gap = await page.evaluate(() => {
    const card = document.querySelector('[data-node-id=archive] rect').getBoundingClientRect();
    const chip = document.querySelector('[data-edge-id=notify] rect').getBoundingClientRect();
    return Math.max(
      card.left - chip.right,
      card.top - chip.bottom,
      chip.left - card.right,
      chip.top - card.bottom,
    );
  });
  assert.ok(gap >= 5, `Warning caption intersects Reading archive: ${gap}`);
}

test('drag, nudge, relayout both ways, undo and reopen offline with no lost connectors', async (t) => {
  const { doc, page, save, download, done } = await open(t, 'weather');
  const sequence = expected(doc);
  await clear(page);
  const wire = page.locator('[data-edge-id=notify] .wire');
  const original = await wire.getAttribute('d');
  await drag(page, 'relay');
  const moved = await save();
  assert.notEqual(moved.nodes[0].x, doc.nodes[0].x);
  assert.notEqual(await wire.getAttribute('d'), original);
  assert.deepEqual(graphOf(moved), graphOf(doc));
  await page.locator('[data-node-id=relay]').press('ArrowRight');
  assert.equal((await save()).nodes[0].x, moved.nodes[0].x + 8);
  await page.click('#undo');
  assert.deepEqual(await save(), moved);
  for (const direction of ['TB', 'LR']) {
    await arrange(page, direction);
    await clear(page);
    assert.deepEqual(await svgEdges(page), sequence);
    const arranged = await save();
    assert.deepEqual(graphOf(arranged), graphOf(doc));
    const view = await download('publish', 'view.html');
    assert.equal(readFileSync(view, 'utf8'), published(arranged));
    const reader = await page
      .context()
      .browser()
      .newPage({ offline: true, javaScriptEnabled: false, viewport: { width: 1440, height: 980 } });
    await reader.goto(pathToFileURL(view).href);
    await clear(reader);
    assert.deepEqual(await svgEdges(reader), sequence);
    assert.equal(await reader.locator('script').count(), 0);
    await reader.close();
    await page.click('#undo');
    assert.deepEqual(await save(), moved);
  }
  await page.click('#redo');
  const copy = await download('copy', 'edited.html');
  await page.goto(pathToFileURL(copy).href);
  assert.deepEqual(await svgEdges(page), sequence);
  const current = await save();
  assert.deepEqual(graphOf(current), graphOf(doc));
  assert.equal(readFileSync(copy, 'utf8'), editor(current));
  await page.click('#white');
  await page.click('#add');
  await page.fill('#label', 'Đo gió ở đảo Cô Tô');
  await page.locator('#label').press('Enter');
  const note = (await save()).nodes.at(-1);
  assert.equal(note.shape, 'note');
  assert.equal(note.label, 'Đo gió ở đảo Cô Tô');
  done();
});

test('wide labels fit editable and published cards without stretching ordinary text', async (t) => {
  const { page, doc, download, done } = await open(t, 'weather', (model) => {
    model.groups[0].label = 'N'.repeat(14);
    model.nodes[0].label = 'N'.repeat(14);
    model.nodes[1].label = 'Q'.repeat(14);
    model.nodes[2].label = 'H'.repeat(14);
    model.nodes[4].label = 'QwNưHNQwHƯwNQH'.normalize('NFD');
    model.nodes[5].label = 'i'.repeat(17);
  });
  const view = await download('publish', 'wide.html');
  for (const mode of ['editor', 'published']) {
    if (mode === 'published') await page.goto(pathToFileURL(view).href);
    const cards = await page.locator('g[data-node-id]').evaluateAll((nodes) =>
      nodes.map((node) =>
        Array.from(node.querySelectorAll('text'), (row) => {
          const box = row.getBBox();
          return {
            text: row.textContent,
            x: box.x,
            width: box.width,
            fit: row.hasAttribute('textLength'),
          };
        }),
      ),
    );
    assert.equal(cards.length, doc.nodes.length);
    for (const [i, [tag, row]] of cards.entries()) {
      assert.equal(row.text, doc.nodes[i].label);
      for (const [line, left, width] of [
        [tag, 43, 128],
        [row, 16, 152],
      ]) {
        assert.ok(
          line.width > 0 && line.x >= left - 0.5 && line.x + line.width <= left + width + 0.5,
          `${mode} ${line.text} spans ${line.width} units at x=${line.x}`,
        );
      }
      if (i === 3 || i === 5) assert.equal(row.fit, false, `${mode} stretched ${row.text}`);
    }
  }
  done();
});

test('a cyclic whiteboard refuses explicit DAG mode until the return link is removed', async (t) => {
  const { doc, page, save, done } = await open(t, 'tide');
  await page.click('#dag');
  assert.equal(await page.isChecked('#dag'), false);
  assert.match(await page.textContent('#status'), /Cycle/);
  assert.deepEqual(await save(), doc);
  await page.selectOption('#choose', 'f');
  await page.click('#remove');
  await page.click('#dag');
  assert.ok((await save()).dag);
  await page.selectOption('#choose', 'again');
  await page.click('#connect');
  await page.selectOption('#to', 'visit');
  await page.fill('#label', 'Return');
  await page.click('#apply');
  assert.match(await page.textContent('#status'), /Cycle/);
  await page.click('#cancel');
  await page.click('#dag');
  await page.click('#connect');
  await page.locator('[data-node-id=visit]').click();
  await page.fill('#label', 'Go back');
  await page.click('#apply');
  const modified = await save();
  assert.equal(modified.edges.at(-1).from, 'again');
  assert.equal(modified.edges.at(-1).to, 'visit');
  assert.equal(modified.edges.at(-1).label, 'Go back');
  await page.click('#diagram');
  await arrange(page, 'TB');
  assert.deepEqual(graphOf(await save()), graphOf(modified));
  done();
});

test('responsive board, inert text, locks, keyboard selection and a mind map child', async (t) => {
  const { page, save, done } = await open(t, 'mind', (doc) => {
    doc.nodes[1].locked = true;
    doc.nodes[3].label = '</script><img src=x onerror=alert(1)>';
    doc.nodes[4].label = 'Khảo sát vùng cửa biển'.normalize('NFD');
  });
  for (const [width, height] of [
    [375, 810],
    [768, 1024],
    [1440, 980],
  ]) {
    for (const colorScheme of ['light', 'dark']) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
  }
  assert.equal(await page.locator('img').count(), 0);
  assert.equal(
    await page.locator('[data-node-id=flow] text').evaluateAll((nodes) =>
      nodes
        .slice(1)
        .map((n) => n.textContent)
        .join('')
        .replaceAll(' ', ''),
    ),
    'Khảo sát vùng cửa biển'.normalize('NFD').replaceAll(' ', ''),
  );
  const root = page.locator('[data-node-id=estuary]');
  await root.press('PageDown');
  assert.ok(
    await page.locator('[data-node-id=water]').evaluate((node) => document.activeElement === node),
  );
  await page.keyboard.press('ArrowRight');
  assert.match(await page.textContent('#status'), /Locked/);
  await page.keyboard.press('PageUp');
  await page.keyboard.press('Enter');
  assert.ok(await page.locator('#label').evaluate((node) => document.activeElement === node));
  await page.fill('#label', 'Bờ biển');
  await page.click('#arrange');
  assert.match(await page.textContent('#status'), /Apply/);
  await page.click('#apply');
  await page.click('#add');
  const doc = await save();
  assert.equal(doc.nodes[0].label, 'Bờ biển');
  assert.equal(doc.edges.at(-1).from, 'estuary');
  assert.equal(doc.edges.at(-1).to, doc.nodes.at(-1).id);
  await page.click('#remove');
  assert.equal((await save()).nodes.length, 7);
  done();
});
test('drop and keyboard moves patch affected paths including obstructions, matching a fresh reopen', async (t) => {
  const { page, doc, save, download, done } = await open(t, 'weather', (model) => {
    // One keypress moves a free note into the route of an unrelated link.
    Object.assign(
      model.nodes.find((n) => n.id === 'reminder'),
      { x: 548, y: 192 },
    );
  });
  const stable = await page.evaluateHandle(() =>
    Array.from(
      document.querySelectorAll(
        '#surface svg, [data-node-id], [data-edge-id], [data-edge-id=swell] .wire, #choose option',
      ),
    ),
  );
  const geometry = async (model) => {
    const matches = await page.evaluate(
      ({ references, expected }) => {
        const template = document.createElement('template');
        template.innerHTML = expected;
        const geometry = (svg) => ({
          box: svg.getAttribute('viewBox'),
          tiles: Array.from(svg.querySelectorAll('[data-node-id]'), (n) =>
            n.getAttribute('transform'),
          ),
          curves: Array.from(svg.querySelectorAll('[data-edge-id]'), (e) => e.innerHTML),
        });
        return {
          retained: references.every((node) => node.isConnected),
          actual: geometry(document.querySelector('#surface svg')),
          expected: geometry(template.content.querySelector('svg')),
        };
      },
      { references: stable, expected: drawing(model, true) },
    );
    assert.deepEqual(matches.actual, matches.expected);
    assert.ok(matches.retained, 'A pure move replaced an unrelated SVG or inspector element');
  };
  const trend = page.locator('[data-edge-id=trend] .wire');
  const before = await trend.getAttribute('d');
  await page.selectOption('#choose', 'reminder');
  await page.locator('[data-node-id=reminder]').press('ArrowRight');
  assert.notEqual(await trend.getAttribute('d'), before);
  const nudged = await save();
  await geometry(nudged);
  await page.click('#undo');
  assert.equal(await trend.getAttribute('d'), before);
  await geometry(doc);
  await page.click('#redo');
  await geometry(nudged);
  // Changing a boundary changes the viewBox. A second move needs to use
  // the first move's endpoint, not the node from before the first drag.
  await drag(page, 'alert');
  const first = await save();
  assert.notEqual(first.nodes[4].x, doc.nodes[4].x);
  await geometry(first);
  await drag(page, 'archive');
  const both = await save();
  assert.notEqual(both.nodes[3].x, doc.nodes[3].x);
  await geometry(both);
  await page.selectOption('#choose', 'waves');
  await page.click('#undo');
  assert.equal(await page.inputValue('#choose'), 'waves');
  await geometry(first);
  await page.click('#redo');
  await geometry(both);
  await stable.dispose();
  const copy = await download('copy', 'patched.html');
  await page.goto(pathToFileURL(copy).href);
  assert.deepEqual(await save(), both);
  assert.deepEqual(await svgEdges(page), expected(doc));
  done();
});
