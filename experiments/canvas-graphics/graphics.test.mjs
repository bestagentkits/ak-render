import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { insideFill } from '../../dist/canvas/vector/bounds-hit.js';
import {
  createDesignSession,
  emptyDesign,
  parseDesign,
  serializeDesign,
  worldMatrix,
} from '../../dist/design/index.js';
import { edit } from './graphics.mjs';

const card = () => parseDesign(readFileSync('postcard.akdesign', 'utf8')).document;
const operations = JSON.parse(readFileSync('operations.json', 'utf8'));
const shape = (id, x, extra = {}) => ({
  type: 'shape',
  shape: 'rectangle',
  id,
  x,
  y: 0,
  width: 10,
  height: 10,
  fills: [{ kind: 'solid', color: '#000' }],
  ...extra,
});
const design = (a = shape('a', 0), b = shape('b', 4)) => ({
  ...emptyDesign('test'),
  children: ['a', 'b'],
  nodes: { a, b },
});
const undo = { allowLockChanges: false };
function reopened(session) {
  const source = serializeDesign(session.document);
  const result = parseDesign(source);
  assert(result.ok);
  assert.equal(serializeDesign(result.document), source);
  return result.document;
}
function assertHistory(session, original) {
  const edited = reopened(session);
  assert(session.undo(undo)?.ok);
  assert.equal(serializeDesign(session.document), serializeDesign(original));
  assert(session.redo(undo)?.ok);
  assert.deepEqual(reopened(session), edited);
}
function area(node) {
  return Math.abs(
    node.subpaths.reduce(
      (total, part) =>
        total +
        part.points.reduce((sum, { x, y }, i, list) => {
          const b = list[(i + 1) % list.length];
          return sum + (x * b.y - y * b.x) / 2;
        }, 0),
      0,
    ),
  );
}
const action = { op: 'union', id: 'new', ids: ['a', 'b'] };
for (const [op, expected] of Object.entries({ union: 140, intersect: 60, subtract: 40, xor: 80 })) {
  test(`${op} keeps operands and creates one reversible path`, async () => {
    const s = createDesignSession(design());
    const source = s.document;
    const report = await edit(s, { ...action, op });
    assert.deepEqual(
      report.layers.map((l) => l.outcome),
      ['outlined', 'outlined'],
    );
    assert.equal(area(s.document.nodes.new), expected);
    for (const id of ['a', 'b'])
      assert.deepEqual(s.document.nodes[id], { ...source.nodes[id], hidden: true });
    assert.equal(s.undoStack.length, 1);
    assertHistory(s, source);
  });
}

test('self-crossings, winding and transformed holes retain filled area', async () => {
  const box = shape('b', -10, { y: -10, width: 30, height: 30 });
  const path = {
    type: 'path',
    id: 'a',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    fills: box.fills,
    fillRule: 'evenodd',
    rotation: 90,
    flipX: true,
    subpaths: [
      {
        closed: true,
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
          { x: 0, y: 10 },
          { x: 10, y: 0 },
        ],
      },
    ],
  };
  const s = createDesignSession(design(path, box));
  await edit(s, { ...action, op: 'intersect' });
  const result = reopened(s).nodes.new;
  assert.equal(area(result), 50);
  assert.equal(result.subpaths.length, 2);
  const ring = createDesignSession(
    design(shape('a', 0), shape('b', 3, { width: 4, height: 2, y: 4, rotation: 90, flipY: true })),
  );
  await edit(ring, { ...action, op: 'subtract' });
  const outline = reopened(ring).nodes.new;
  assert.equal(area(outline), 92);
  assert(!insideFill(outline, { x: 5, y: 3.5 }));
  assert(insideFill(outline, { x: 3.5, y: 5 }));
});

test('an outline turns a rotated square-capped stroke into a filled path', async () => {
  const a = {
    type: 'shape',
    shape: 'line',
    id: 'a',
    x: 0,
    y: 0,
    width: 10,
    height: 0,
    rotation: 90,
    strokes: [{ paint: { kind: 'solid', color: '#234' }, width: 2, cap: 'square' }],
  };
  const s = createDesignSession(design(a));
  const original = s.document;
  await edit(s, { op: 'outline', id: 'border', target: 'a' });
  const layer = s.document.nodes.border;
  assert.equal(layer.width, 2);
  assert.equal(layer.height, 12);
  assert.equal(area(layer), 24);
  assert.equal(layer.fills[0].color, '#234');
  assertHistory(s, original);
});

test('nested masks keep transforms, text and the original inputs across all six edits', async () => {
  const doc = card();
  doc.nodes.card.rotation = -15;
  doc.nodes.card.flipX = true;
  const before = serializeDesign(doc);
  const s = createDesignSession(doc);
  for (const action of operations) {
    const original = s.document;
    await edit(s, action);
    assertHistory(s, original);
  }
  const result = reopened(s);
  assert.equal(serializeDesign(doc), before);
  assert.deepEqual(result.nodes.title, doc.nodes.title);
  assert.equal(result.nodes.title.text, 'Mùa vàng');
  assert.deepEqual(result.nodes.outside.children, ['inside']);
  assert.deepEqual(result.nodes.inside.children, ['land']);
  assert(result.nodes.outside.clip && result.nodes.inside.clip);
  const expected = worldMatrix(doc, 'land');
  for (const [i, n] of worldMatrix(result, 'land').entries())
    assert(Math.abs(n - expected[i]) < 1e-8);
  assert.equal(s.undoStack.length, operations.length);
  for (const _ of operations) assert(s.undo(undo).ok);
  assert.equal(serializeDesign(s.document), before);
});

test('a shared vertex moves every edge and control handle, after reopen', async () => {
  const s = createDesignSession(card());
  await edit(s, operations.at(-1));
  const session = createDesignSession(reopened(s));
  const original = session.document;
  const source = original.nodes.sprig;
  const from = source.subpaths[0].points[1];
  const to = { x: from.x + 3, y: from.y - 2 };
  await edit(session, { op: 'moveVertex', id: 'sprig', from, to });
  const parts = reopened(session).nodes.sprig.subpaths;
  assert.equal(
    parts.flatMap((p) => p.points).filter((p) => p.x === to.x && p.y === to.y).length,
    4,
  );
  assert.equal(parts[2].points[0].out.x, source.subpaths[2].points[0].out.x + 3);
  assertHistory(session, original);
});

test('lock, invalid input, unsupported styles, empty result and stale revision preserve source', async () => {
  for (const extra of [
    { locks: { geometry: true } },
    { constraints: { horizontal: 'left' } },
    { strokes: [{ width: 1, paint: { kind: 'solid', color: '#000' } }] },
  ]) {
    const s = createDesignSession(design(shape('a', 0, extra)));
    const before = s.hash;
    await assert.rejects(edit(s, action));
    assert.equal(s.hash, before);
    assert.equal(s.undoStack.length, 0);
  }
  const doc = card();
  doc.nodes.title.locks = { content: true };
  const s = createDesignSession(doc);
  await assert.rejects(edit(s, { op: 'flatten', id: 'copy', target: 'card' }), /Locked/);
  await assert.rejects(edit(s, operations[0], 'stale'), /Stale/);
  await assert.rejects(edit(s, { ...operations[0], junk: 1 }), /Unsupported field/);
  await assert.rejects(edit(s, { ...operations[0], id: 'line' }), /new valid/);
  assert.equal(s.undoStack.length, 0);
  const empty = createDesignSession(design(shape('a', 0), shape('b', 15)));
  await assert.rejects(edit(empty, { ...action, op: 'intersect' }), /Empty/);
  assert.equal(empty.undoStack.length, 0);
});

test('Chromium 153 flattens only on request, clips nested masks and applies two distinct effects', async () => {
  const s = createDesignSession(card());
  for (const action of operations) await edit(s, action);
  const original = reopened(s);
  const pictures = [];
  for (const step of [
    { op: 'flatten' },
    { op: 'duotone', low: '#000000', high: '#ffffff' },
    { op: 'blur', radius: 6 },
  ]) {
    const report = await edit(s, { ...step, target: 'card', id: 'print' });
    const doc = reopened(s);
    assert.equal(doc.nodes.card.hidden, true);
    assert.deepEqual(doc.nodes.title, original.nodes.title);
    assert.equal(report.layers.find((l) => l.id === 'title').outcome, 'rasterized');
    assert.equal(report.layers.find((l) => l.id === 'sun').outcome, 'omitted');
    const asset = doc.assets[doc.nodes.print.asset];
    pictures.push(`data:image/png;base64,${asset.data}`);
    assertHistory(s, original);
    assert(s.undo(undo).ok);
  }
  assert.equal(new Set(pictures).size, 3);
  const browser = await chromium.launch();
  try {
    assert.match(browser.version(), /^153\./);
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.abort());
    const colors = await page.evaluate(async (images) => {
      const rows = [];
      for (const src of images) {
        const img = new Image();
        img.src = src;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        rows.push([20, 31, 34, 50].map((x) => Array.from(ctx.getImageData(x, 220, 1, 1).data)));
      }
      return rows;
    }, pictures);
    assert.deepEqual(colors[0][0], [250, 244, 226, 255]);
    assert.deepEqual(colors[0][3], [35, 88, 71, 255]);
    for (const [r, g, b] of colors[1]) assert(r === g && g === b);
    assert(colors[2][1][0] > 35 && colors[2][1][0] < 250);
  } finally {
    await browser.close();
  }
});
