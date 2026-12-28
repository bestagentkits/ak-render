// Render the checked-in, script-free HTML snapshot only. Never execute an input application.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { prepareFrame } from '../../dist/canvas/io/export-frame.js';
import { frameHtml } from '../../dist/canvas/io/export-html.js';
import { TEXT_RENDERING_CSS } from '../../dist/canvas/text/font-face.js';
import {
  createDesignSession,
  emptyDesign,
  parseDesign,
  serializeDesign,
} from '../../dist/design/index.js';
import { importSnapshot, inspectSnapshot } from './import.mjs';
import { sha } from './markup.mjs';

const files = mkdtempSync(join(tmpdir(), 'canvas-import-'));
console.error('Evidence', files);
const write = (name, text) => writeFileSync(join(files, name), text, { flag: 'wx' });
const read = (ext) =>
  readFileSync(new URL(`fixture/coast.${ext}`, import.meta.url), ext === 'png' ? null : 'utf8');
const png = read('png');
const css = read('css');
const html = read('html');
const tsx = read('tsx');
const measurements = [];
const browser = await chromium.launch();
try {
  assert.match(browser.version(), /^153\./u);
  for (const width of [375, 549, 550, 759, 760, 768, 1023, 1024, 1440]) {
    let baseline;
    for (const format of ['html', 'tsx']) {
      const source = format === 'html' ? html : tsx;
      const input = {
        source,
        format,
        namespace: 'coast',
        css,
        width,
        assets: new Map([['coast.png', png]]),
      };
      const session = createDesignSession(emptyDesign('snapshot'));
      const { report } = inspectSnapshot(session, input);
      assert.deepEqual(report, importSnapshot(session, input, report.review));
      assert.equal(report.layers.length, 19);
      assert.equal(report.omitted.length, format === 'html' ? 0 : 1);
      const bytes = serializeDesign(session.document);
      const parsed = parseDesign(bytes);
      assert(parsed.ok);
      assert.equal(serializeDesign(parsed.document), bytes);
      write(`${width}-${format}.origin.json`, JSON.stringify(report, null, 2));
      if (format === 'html') {
        baseline = { report, document: parsed.document };
        write(`${width}.akdesign`, bytes);
      } else assert.equal(bytes, serializeDesign(baseline.document));
    }
    const { document: doc, report } = baseline;
    const frame = prepareFrame(doc, report.frame, 'html');
    assert.equal(frame.scene.layout.diagnostics.length, 0);
    assert.equal(frame.layers.size, report.layers.length);
    const height = Math.ceil(frame.height);
    const published = frameHtml(frame);
    assert(!published.includes('<script'));
    assert(!published.includes('data-component'));
    const sourceHtml = `<!doctype html><html lang="vi"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src data:;font-src data:;style-src 'unsafe-inline'"><style>${frame.fontCss}
*{box-sizing:border-box;margin:0;min-width:0;font-family:"AK Geist";${TEXT_RENDERING_CSS}white-space:normal}
${css}</style><body>${html.replace('src="coast.png"', `src="data:image/png;base64,${png.toString('base64')}"`)}</body></html>`;
    if (width === 375) write('reference.html', sourceHtml);
    write(`${width}-native.html`, published);
    const record = { width, height, layers: report.layers.length, revision: report.revision };
    for (const [label, markup] of [
      ['source', sourceHtml],
      ['native', published],
    ]) {
      const page = await browser.newPage({
        javaScriptEnabled: false,
        offline: true,
        serviceWorkers: 'block',
        viewport: { width, height },
      });
      const errors = [];
      page.on('request', (req) => {
        if (!req.url().startsWith('data:')) errors.push('External request');
      });
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setContent(markup);
      const boxes = await page.evaluate(async (source) => {
        await document.fonts.ready;
        for (const image of document.images) await image.decode();
        if (![...document.fonts].some((face) => face.status === 'loaded'))
          throw new Error('Font missing');
        if (document.documentElement.scrollWidth > innerWidth)
          throw new Error('Horizontal overflow');
        const nodes = document.querySelectorAll(source ? 'main,main *' : '.stage div');
        return Array.from(nodes, (node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return [x, y, width, height];
        });
      }, label === 'source');
      assert.equal(boxes.length, report.layers.length);
      let maximum = 0;
      for (const [i, { key, id }] of report.layers.entries()) {
        const { x, y, width: w, height: h } = frame.scene.layout.nodes.get(id).bounds;
        const delta = Math.max(...[x, y, w, h].map((n, index) => Math.abs(n - boxes[i][index])));
        if (delta > 1) console.error(label, width, key, delta, [x, y, w, h], boxes[i]);
        maximum = Math.max(maximum, delta);
      }
      const picture = await page.screenshot({ path: join(files, `${width}-${label}.png`) });
      await page.close();
      assert.deepEqual(errors, []);
      record[label] = { maxDeltaPx: Number(maximum.toFixed(4)), sha256: sha(picture) };
      assert(maximum <= 1, 'Geometry exceeds one CSS pixel');
    }
    measurements.push(record);
    console.error(width, 'OK');
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        chromium: browser.version(),
        inputs: { html: sha(html), tsx: sha(tsx), css: sha(css), png: sha(png) },
        measurements,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
