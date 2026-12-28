import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { prepareFrame } from '../../dist/canvas/io/export-frame.js';
import { frameSvg } from '../../dist/canvas/io/export-svg.js';
import {
  createDesignSession,
  emptyDesign,
  parseDesign,
  serializeDesign,
} from '../../dist/design/index.js';
import { importPdf } from './pdf.mjs';
import { PDF_BYTES } from './pdf-reader.mjs';
import { contents, sample } from './sample-pdf.mjs';

const fresh = () => createDesignSession(emptyDesign('pdf-test'));

for (const compress of [true, false])
  test(`import and reopen two pages with position, text, paths and RGB, Flate ${compress}`, () => {
    const bytes = sample({ two: true, compress });
    const copy = Buffer.from(bytes);
    const s = fresh();
    const original = s.hash;
    const report = importPdf(s, bytes);
    assert.equal(report.pages, 2);
    assert.deepEqual(
      report.layers.map((l) => l.outcome),
      [
        'outlined',
        'outlined',
        'editable',
        'rasterized',
        'outlined',
        'outlined',
        'editable',
        'rasterized',
      ],
    );
    assert.match(report.layers[2].reason, /replaces Helvetica/);
    assert.match(report.layers[3].reason, /nearest neighbour to 56 x 56/);
    const source = serializeDesign(s.document);
    const reopened = parseDesign(source);
    assert(reopened.ok);
    assert.equal(serializeDesign(reopened.document), source);
    const { nodes, assets } = reopened.document;
    assert.equal(nodes['pdf-p2'].x, 360);
    assert.equal(nodes['pdf-p1-3'].text, 'Summer print');
    assert.equal(nodes['pdf-p1-3'].x, 32);
    assert.equal(nodes['pdf-p2-2'].fillRule, 'evenodd');
    assert.equal(nodes['pdf-p2-2'].x, 38);
    assert.equal(nodes['pdf-p2-4'].y, 79);
    assert.equal(Object.keys(assets).length, 1);
    assert(!source.includes('%PDF-'));
    assert.deepEqual(bytes, copy);
    assert.equal(s.undoStack.length, 1);
    assert(s.undo({ allowLockChanges: false }).ok);
    assert.equal(s.hash, original);
    assert(s.redo({ allowLockChanges: false }).ok);
    assert.equal(serializeDesign(s.document), source);
    assert.throws(() => importPdf(s, bytes), /Existing/);
    assert.throws(() => importPdf(s, bytes, 'new', original), /Stale/);
    assert.equal(s.undoStack.length, 1);
  });

test('the rendered 2x2 grid has crisp boundaries in Chromium 153 at 1:1', async () => {
  const s = fresh();
  importPdf(s, sample());
  const frame = prepareFrame(s.document, 'pdf-p1', 'svg');
  const svg = frameSvg(frame);
  assert(svg.includes('Summer print'));
  const browser = await chromium.launch();
  try {
    assert.match(browser.version(), /^153\./);
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.abort());
    const result = await page.evaluate(async (content) => {
      const image = new Image();
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const bytes = ctx.getImageData(224, 79, 56, 56).data;
      return Array.from(bytes);
    }, svg);
    const colors = [
      [186, 87, 55],
      [231, 183, 96],
      [237, 210, 173],
      [88, 126, 101],
    ];
    for (let i = 0; i < 56 * 56; i++) {
      const index = (i % 56 >= 28 ? 1 : 0) + (i >= 28 * 56 ? 2 : 0);
      assert.deepEqual(result.slice(i * 4, i * 4 + 4), [...colors[index], 255]);
    }
  } finally {
    await browser.close();
  }
});

test('reports interpolation per placement of a reused PNG in native page coordinates', () => {
  const operations = [
    'q 56 0 0 56 0 45 cm /Im1 Do Q',
    'q 56 0 0 56 60.5 45 cm /Im1 Do Q',
    'q 56 0 0 56 120 45.5 cm /Im1 Do Q',
    'q 1 0 0 1 0.25 0.5 cm 56 0 0 56 180 45 cm /Im1 Do Q',
    'q 2 0 0 2 240 45.5 cm /Im1 Do Q',
    'q 55 0 0 56 260.5 45 cm /Im1 Do Q',
  ].join('\n');
  const s = fresh();
  const { layers } = importPdf(s, sample({ operations }));
  const risk = /Fractional placement can cause interpolation even at 1:1/;
  assert.doesNotMatch(layers[0].reason, risk);
  for (const layer of layers.slice(1)) assert.match(layer.reason, risk);
  for (const layer of layers.slice(0, 4)) {
    assert.match(layer.reason, /nearest neighbour to 56 x 56/);
    assert.equal(s.document.nodes[layer.id].asset, s.document.nodes[layers[0].id].asset);
  }

  // Fractional page height can introduce or cancel a fractional PDF offset.
  const other = fresh();
  const adjusted = importPdf(other, sample({ operations, pageHeight: 180.5 }));
  assert.equal(other.document.nodes['pdf-p1-1'].y, 79.5);
  assert.match(adjusted.layers[0].reason, risk);
  assert.equal(other.document.nodes['pdf-p1-3'].y, 79);
  assert.doesNotMatch(adjusted.layers[2].reason, risk);
});

test('noninteger scale reports interpolation. Many image paints share a pixel budget', () => {
  const s = fresh();
  const report = importPdf(s, sample({ operations: 'q 55 0 0 50 0 0 cm /Im1 Do Q' }));
  assert.match(report.layers[0].reason, /interpolation/);
  assert.throws(
    () =>
      importPdf(fresh(), sample({ operations: 'q 1024 0 0 1024 0 0 cm /Im1 Do Q\n'.repeat(5) })),
    /painted PDF pixels/,
  );
});

test('preserves PDF winding, affine transforms, escaped text and cubic handles', () => {
  const s = fresh();
  importPdf(
    s,
    sample({
      operations:
        'q 0 1 -1 0 100 50 cm 1 0 0 RG 2 w 0 0 m 10 0 10 10 20 10 c S Q BT /F1 14 Tf 1 0 0 1 12 65 Tm (A \\(leaf\\)) Tj ET',
    }),
  );
  const path = s.document.nodes['pdf-p1-1'];
  assert.equal(path.x, 90);
  assert.equal(path.y, 110);
  assert.equal(path.strokes[0].width, 2);
  assert.equal(path.strokes[0].paint.color, '#ff0000');
  assert.deepEqual(path.subpaths[0].points[0].out, { x: 10, y: 10 });
  assert.equal(s.document.nodes['pdf-p1-2'].text, 'A (leaf)');
});

test('rejects active content, bad references, unknown operators, oversized resources and malformed PDFs atomically', () => {
  const s = fresh();
  const hash = s.hash;
  const bad = [
    sample({ catalog: '/OpenAction 4 0 R' }),
    sample({ catalog: '/Names << /JavaScript 4 0 R >>' }),
    sample({ catalog: '/Open#41ction 4 0 R' }),
    sample({ page: '/Annots [4 0 R]' }),
    sample({ page: '/Parent 3 0 R' }),
    sample({ image: '/SMask 4 0 R' }),
    sample({ images: Buffer.alloc(10) }),
    sample({ extra: '<< /Type /Filespec >>' }),
    sample({ operations: `${contents}\n /Unknown Do` }),
    sample({ operations: `${contents}\n 20 20 m` }),
    sample({ operations: 'q '.repeat(17) }),
    sample({ operations: '0 0 0 0 0 0 cm' }),
    sample({ operations: '1 2 3 4 re f\n'.repeat(513) }),
    sample({ operations: ' '.repeat(270000) }),
    sample({ operations: ' '.repeat(4 * 1024 * 1024 + 10000) }),
    sample({ operations: `BT /F1 10 Tf 0 0 Td (${'x'.repeat(2049)}) Tj ET` }),
    Buffer.alloc(PDF_BYTES + 1),
    sample().subarray(0, -10),
    Buffer.concat([sample(), Buffer.from('additional data')]),
    Buffer.from(
      sample().toString('latin1').replace('0000000015 00000 n', '0000000014 00000 n'),
      'latin1',
    ),
  ];
  bad.forEach((bytes, index) => {
    assert.throws(() => importPdf(s, bytes), undefined, `bad case ${index}`);
    assert.equal(s.hash, hash);
    assert.equal(s.undoStack.length, 0);
  });
});

test('CLI keeps input bytes and refuses existing folders and partial output', () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-print-'));
  const child = (...args) =>
    spawnSync(process.execPath, ['cli.mjs', ...args], { encoding: 'utf8' });
  try {
    const source = join(root, 'in.pdf');
    const output = join(root, 'native');
    writeFileSync(source, sample());
    assert.equal(child('import-pdf', source, output).status, 0);
    for (const file of [source, join(output, 'source.pdf')])
      assert.deepEqual(readFileSync(file), sample());
    const native = readFileSync(join(output, 'result.akdesign'), 'utf8');
    assert(parseDesign(native).ok);
    assert.equal(child('import-pdf', source, output).status, 1);
    assert.equal(readFileSync(join(output, 'result.akdesign'), 'utf8'), native);
    const declined = join(root, 'declined');
    writeFileSync(source, sample({ page: '/Annots [1 0 R]' }));
    assert.equal(child('import-pdf', source, declined).status, 1);
    assert(!existsSync(declined));
    const plan = join(root, 'ops.json');
    const recipe = JSON.parse(readFileSync('operations.json', 'utf8'));
    writeFileSync(plan, JSON.stringify([...recipe, { op: 'unsupported' }]));
    assert.equal(child('edit', 'postcard.akdesign', plan, declined).status, 1);
    assert(!existsSync(declined));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
