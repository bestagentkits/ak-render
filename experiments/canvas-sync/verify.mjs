// Exercise only two pinned versions of the repository fixture. No imported
// project, uploaded snapshot, external URL, plugin or caller-provided path.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import ts from 'typescript';
import { prepareFrame } from '../../dist/canvas/io/export-frame.js';
import { TEXT_RENDERING_CSS } from '../../dist/canvas/text/font-face.js';
import { createDesignSession, emptyDesign } from '../../dist/design/index.js';
import { inspectSnapshot } from '../canvas-import/import.mjs';
import { sha } from '../canvas-import/markup.mjs';
import { fixture } from './fixture.mjs';
import { rollback, stage, verify } from './sync.mjs';

const home = fileURLToPath(new URL('.', import.meta.url));
const evidence = mkdtempSync(join(tmpdir(), 'canvas-sync-'));
const write = (path, data) => writeFileSync(join(evidence, path), data, { flag: 'wx' });
console.error('Evidence', evidence);
const input = fixture();
const review = process.argv[2];
const { candidate, plan } = stage(input, review);
assert.deepEqual(plan.files, {
  source: '9e15bcefcbb87db5530d82ea9307cd6299434c3a3dfd8602d46f82203b6800d0',
  css: '3f4d4806edcbc5d2485bd8c086e91d889b8b3b115fb0b6b384322bdbb8a0ccf6',
});
assert.deepEqual(plan.candidate, {
  source: '3ce08e558ca322809600c4f9188481bf4b11c0211d799f3bf416be90dc79a64b',
  css: '56697a99ffcca9759fb6cfce2fdb938d77b457533c3709f380cd44aad397ed77',
});
assert.deepEqual(rollback(input, review, candidate), { source: input.source, css: input.css });

async function compile(source) {
  const file = join(home, 'fixture', 'Route.tsx');
  const settings = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: ['react'],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
  };
  const host = ts.createCompilerHost(settings);
  const read = host.readFile.bind(host);
  host.readFile = (name) => (name === file ? source : read(name));
  const program = ts.createProgram([file], settings, host);
  assert.equal(program.getSourceFile(file)?.text, source);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.deepEqual(
    diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
    [],
  );
  const bundle = await build({
    stdin: {
      contents: `${source}\nimport {createRoot} from 'react-dom/client';
      createRoot(document.getElementById('app')!).render(<Route/>);`,
      loader: 'tsx',
      resolveDir: home,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    define: { 'process.env.NODE_ENV': '"production"' },
    minify: true,
    supported: { 'inline-script': true },
  });
  return bundle.outputFiles[0].text;
}

const behavior = [];
const visuals = [];
const builds = [];
const browser = await chromium.launch();
try {
  assert.match(browser.version(), /^153\./u);
  for (const [label, files] of [
    ['before', input],
    ['after', candidate],
  ]) {
    const script = await compile(files.source);
    assert(!/<\/script/iu.test(script));
    builds.push({ label, bundle: sha(script) });
    const updated = label === 'after';
    for (const width of [375, 759, 760, 768, 1440]) {
      const { document: doc, report } = inspectSnapshot(
        createDesignSession(emptyDesign('snapshot')),
        { ...input, ...files, width },
      );
      const frame = prepareFrame(doc, report.frame, 'html');
      const markup = `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Đường sắt miền Trung</title>
<style>${frame.fontCss}
*{box-sizing:border-box;margin:0;min-width:0;font-family:"AK Geist";${TEXT_RENDERING_CSS}white-space:normal}
body{background:#fdf6e8}aside{display:flex;gap:20px;align-items:center;justify-content:space-between;padding:4px 24px 32px;color:#472a36;font-size:17px}
button{border:0;border-radius:8px;background:#953b1b;color:white;font-weight:700;font-size:17px;padding:12px 19px;cursor:pointer}
@media(min-width:760px){aside{padding:4px 42px 40px;justify-content:flex-start;gap:32px}}
${files.css}</style><div id="app"></div><aside><button id="reserve" type="button">Thêm vé</button><output aria-live="polite" id="status"></output></aside>
<script>${script}</script></html>`;
      if (width === 375) write(`${label}.html`, markup);
      const page = await browser.newPage({
        viewport: { width, height: 500 },
        offline: true,
        serviceWorkers: 'block',
      });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (r) => {
        if (!r.url().startsWith('data:')) errors.push('External request');
      });
      await page.setContent(markup);
      await page.getByText('0 vé · 0 đ', { exact: true }).waitFor();
      assert.equal(
        (await page.locator('#title').textContent()).trim(),
        updated ? 'Tàu qua Hải Vân' : 'Qua đèo Hải Vân',
      );
      assert.equal(
        (await page.locator('#bay h2').textContent()).trim(),
        updated ? 'Vịnh Lăng Cô' : 'Lăng Cô',
      );
      const measured = await page.evaluate(async () => {
        await document.fonts.ready;
        if (!Array.from(document.fonts).some((f) => f.status === 'loaded'))
          throw new Error('Font did not load');
        if (document.documentElement.scrollWidth > innerWidth)
          throw new Error('Horizontal overflow');
        const elements = document.querySelectorAll('main,main *');
        return {
          title: getComputedStyle(document.getElementById('title')).color,
          gap: getComputedStyle(document.getElementById('stations')).gap,
          backgrounds: Array.from(
            document.querySelectorAll('article'),
            (n) => getComputedStyle(n).backgroundColor,
          ),
          boxes: Array.from(elements, (n) => {
            const { x, y, width, height } = n.getBoundingClientRect();
            if (n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1)
              throw new Error('Clipped content');
            return [x, y, width, height];
          }),
        };
      });
      const tone = updated ? 'rgb(18, 71, 73)' : 'rgb(71, 42, 54)';
      assert.equal(measured.title, tone);
      assert.equal(measured.gap, updated ? '20px' : '10px');
      assert.deepEqual(measured.backgrounds, Array(3).fill(tone));
      assert.equal(measured.boxes.length, 19);
      assert.equal(frame.layers.size, 19);
      let maxDelta = 0;
      for (const [i, layer] of report.layers.entries()) {
        const { x, y, width: w, height: h } = frame.scene.layout.nodes.get(layer.id).bounds;
        const delta = Math.max(
          ...[x, y, w, h].map((value, k) => Math.abs(value - measured.boxes[i][k])),
        );
        assert(delta <= 1, `${width} ${layer.key} deviates by ${delta}px`);
        maxDelta = Math.max(maxDelta, delta);
      }
      const png = await page.screenshot({
        fullPage: true,
        path: join(evidence, `${label}-${width}.png`),
      });
      visuals.push({
        label,
        width,
        layers: 19,
        maxDeltaPx: Number(maxDelta.toFixed(4)),
        sha256: sha(png),
      });
      const button = page.getByRole('button', { name: 'Thêm vé' });
      for (const [action, expected] of [
        ['click', '1 vé · 80.000 đ'],
        ['Enter', '2 vé · 160.000 đ'],
        ['click', '3 vé · 220.000 đ'],
        ['click', '3 vé · 220.000 đ'],
        ['Escape', '0 vé · 0 đ'],
      ]) {
        if (action === 'click') await button.click();
        else await button.press(action);
        await page.getByText(expected, { exact: true }).waitFor();
        assert.equal(await page.locator('#status').textContent(), expected);
      }
      behavior.push({ label, width, steps: 5 });
      assert.deepEqual(errors, []);
      await page.close();
      console.error(label, width, 'OK');
    }
  }
} finally {
  await browser.close();
}
const receipts = {};
for (const [kind, checks, results] of [
  ['build', ['TypeScript strict', 'Bundled React production build', 'Exact inverse'], builds],
  ['behavior', ['Click, Enter, Escape', 'Fare discount', 'Reservation limit'], behavior],
  [
    'visual',
    ['Offline Chromium', 'Native geometry within 1 CSS px', 'Text, colors, gaps and clipping'],
    visuals,
  ],
]) {
  const record = { kind, review, candidate: plan.candidate, passed: true, checks, results };
  receipts[kind] = record;
  write(`${kind}.json`, JSON.stringify(record, null, 2));
}
const result = verify(input, review, candidate, receipts);
console.log(
  JSON.stringify({ node: process.version, chromium: browser.version(), result, receipts }, null, 2),
);
