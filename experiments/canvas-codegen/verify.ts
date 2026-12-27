/** Build and execute only the repository fixture and its known local adapters.
 * No input paths, project discovery, user-provided plugins or external fetches. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileScript, parse } from '@vue/compiler-sfc';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';
import postcss from 'postcss';
import tailwind from 'tailwindcss';
import { prepareFrame } from '../../src/canvas/io/export-frame.js';
import { parseDesign } from '../../src/design/index.js';
import { edgeCase, edgeMap } from './fixture/edges.js';
import { type Mapping, propose } from './index.js';

const home = fileURLToPath(new URL('.', import.meta.url));
const read = (file: string) => readFileSync(join(home, 'fixture', file), 'utf8');
const source = read('journey.akdesign');
const map = read('system.json');
const root = mkdtempSync(join(home, '.check-'));
const evidence = mkdtempSync(join(tmpdir(), 'canvas-codegen-'));
console.error('Screenshots and compiled candidates in', evidence);
const widths = [375, 768, 1440];
const versions = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')).devDependencies;
const known = new Map<string, string>();
const checks: unknown[] = [];
const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const write = (directory: string, file: string, value: string) =>
  writeFileSync(join(directory, file), value, { flag: 'wx' });

async function compile(directory: string, vue: boolean, ssr: boolean) {
  let component = './CanvasView.tsx';
  if (vue) {
    const { descriptor, errors } = parse(readFileSync(join(directory, 'CanvasView.vue'), 'utf8'));
    assert.deepEqual(errors, []);
    const name = ssr ? 'server.ts' : 'client.ts';
    const script = compileScript(descriptor, {
      id: 'fixture',
      inlineTemplate: true,
      templateOptions: { ssr },
    });
    write(directory, name, script.content);
    component = `./${name}`;
  }
  const driver = vue
    ? ssr
      ? "import {createSSRApp} from 'vue';import {renderToString} from 'vue/server-renderer';export const html=await renderToString(createSSRApp(View));"
      : "import {createApp} from 'vue';createApp(View).mount('#app');"
    : ssr
      ? "import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';export const html=renderToStaticMarkup(createElement(View));"
      : "import {createElement} from 'react';import {createRoot} from 'react-dom/client';createRoot(document.getElementById('app')).render(createElement(View));";
  const result = await build({
    stdin: { contents: `import View from '${component}';${driver}`, resolveDir: directory },
    bundle: true,
    jsx: 'automatic',
    write: false,
    platform: ssr ? 'node' : 'browser',
    format: ssr ? 'esm' : 'iife',
    ...(ssr ? { packages: 'external' as const } : {}),
    define: {
      'process.env.NODE_ENV': '"production"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    },
  });
  const output = result.outputFiles[0]?.text;
  if (!output) throw new Error('Build produced no component');
  if (!ssr) return output;
  write(directory, 'ssr.mjs', output);
  return (await import(pathToFileURL(join(directory, 'ssr.mjs')).href)).html as string;
}

function compare(variant: string, width: number, layers: Mapping[], measured: number[][]) {
  const data = JSON.parse(variant);
  data.nodes.journey.width = Math.min(width, data.nodes.journey.width);
  const doc = parseDesign(JSON.stringify(data));
  assert(doc.ok);
  const { scene } = prepareFrame(doc.document, 'journey', 'html');
  let maximum = 0;
  layers.forEach(({ key }, i) => {
    const sourceBox = scene.layout.nodes.get(key)?.bounds;
    const observed = measured[i];
    assert(sourceBox && observed);
    const { x, y, width: w, height: h } = sourceBox;
    const values = [x, y, w, h];
    const delta = Math.max(...values.map((n, k) => Math.abs(n - Number(observed[k]))));
    if (delta > 1) console.error(width, key, { values, observed, delta });
    maximum = Math.max(maximum, delta);
  });
  return Number(maximum.toFixed(4));
}

async function inspect(page: Page, variant: string, layers: Mapping[], name: string, mode: string) {
  await page.locator('article[lang=vi]').waitFor();
  assert.equal(
    await page.getByRole('heading', { level: 1 }).textContent(),
    'Một ngày bên sông Hoài',
  );
  assert.equal(await page.getByRole('heading', { level: 2 }).count(), 3);
  assert.equal(await page.locator('section[data-variant=ink]').count(), 3);
  assert.deepEqual(await page.locator('[data-tone=accent]').allTextContents(), [
    'SỔ TAY ĐƯỜNG PHỐ',
    '06:30',
    '11:30',
    '17:30',
  ]);
  assert(!(await page.content()).includes('HIDDEN_LOCAL_NOTE'));
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const measured = await page.evaluate(
      (list) => {
        const root = document.querySelector('article')?.getBoundingClientRect();
        if (!root || ![...document.fonts].some((face) => face.status === 'loaded'))
          throw new Error('Missing root or embedded font');
        if (document.documentElement.scrollWidth > innerWidth)
          throw new Error('Horizontal overflow');
        return list.map((selector) => {
          const found = document.getElementsByClassName(selector);
          if (found.length !== 1) throw new Error('Unstable selector');
          const element = found.item(0) as HTMLElement;
          const box = element.getBoundingClientRect();
          if (
            element.scrollHeight > element.clientHeight + 1 ||
            element.scrollWidth > element.clientWidth + 1
          )
            throw new Error(
              'Clipped content ' +
                selector +
                ' ' +
                [
                  element.scrollHeight,
                  element.clientHeight,
                  element.scrollWidth,
                  element.clientWidth,
                ],
            );
          return [box.x - root.x, box.y - root.y, box.width, box.height];
        });
      },
      layers.map((layer) => layer.selector),
    );
    const maximum = compare(variant, width, layers, measured);
    const png = await page.screenshot({
      fullPage: true,
      path: join(evidence, `${mode}-${width}-${name}.png`),
    });
    const hash = digest(png);
    const key = `${mode}-${width}`;
    if (known.has(key))
      assert.equal(
        hash,
        known.get(key),
        'SSR, mounted React and mounted Vue should draw identical pixels',
      );
    else known.set(key, hash);
    checks.push({
      mode,
      width,
      render: name,
      layers: layers.length,
      maxBoxDeltaPx: maximum,
      sha256: hash,
    });
    assert(maximum <= 1, `Geometry differs by ${maximum} px`);
  }
}

const regressions: unknown[] = [];
async function inspectEdges(page: Page, variant: string, name: string, mode: string) {
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.getByRole('heading', { level: 1 }).waitFor();
  const actual = await page.locator('h1').evaluate(async (element) => {
    await document.fonts.ready;
    const title = element as HTMLElement;
    const frame = title.parentElement as HTMLElement;
    const box = frame.getBoundingClientRect();
    const line = title.getBoundingClientRect();
    const style = getComputedStyle(title);
    const y = box.top + box.height / 2;
    const left = line.left < box.left;
    const inside = document.elementFromPoint(left ? box.left + 1 : box.right - 1, y) === title;
    const outside = document.elementFromPoint(left ? box.left - 1 : box.right + 1, y) === title;
    // Measure the natural line stack independently of fixed layout height.
    const previous = title.style.height;
    title.style.height = 'auto';
    const naturalHeight = title.getBoundingClientRect().height;
    title.style.height = previous;
    return {
      text: title.textContent,
      width: box.width,
      height: box.height,
      overflow: getComputedStyle(frame).overflow,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      color: style.color,
      naturalHeight,
      inside,
      outside,
    };
  });
  const expected = JSON.parse(variant).nodes.title.text;
  assert.equal(actual.text, expected);
  assert.equal(actual.width, 200);
  assert.equal(actual.height, 80);
  assert.equal(actual.overflow, 'hidden');
  assert.equal(actual.inside, true);
  assert.equal(actual.outside, false);
  assert.equal(actual.fontSize, '42px');
  assert.equal(actual.fontWeight, '700');
  assert.equal(actual.color, 'rgb(18, 52, 86)');
  assert(
    Math.abs(actual.naturalHeight - expected.split('\n').length * 42 * 1.4) < 1,
    JSON.stringify(actual),
  );
  const png = await page.screenshot({ path: join(evidence, `${mode}-${name}.png`) });
  const hash = digest(png);
  if (known.has(mode)) assert.equal(hash, known.get(mode), 'SSR and mounted edge fixtures differ');
  else known.set(mode, hash);
  regressions.push({ mode, render: name, ...actual, sha256: hash });
}

const browser = await chromium.launch();
try {
  assert.match(browser.version(), /^153\./);
  for (const mode of ['token', 'literal', 'light', 'dark']) {
    const edge = mode === 'token' || mode === 'literal';
    const bindings = edge ? edgeMap : map;
    const variant = edge
      ? edgeCase(mode === 'literal')
      : mode === 'light'
        ? source
        : JSON.stringify({ ...JSON.parse(source), mode });
    const proposal = propose(variant, bindings);
    assert.equal(
      proposal.status,
      'review',
      JSON.stringify(proposal.report.layers.filter((r) => r.unsupported.length)),
    );
    const result = propose(variant, bindings, proposal.report.review);
    assert(result.status === 'candidate');
    const { files, report } = result;
    assert.deepEqual(result, propose(variant, bindings, report.review));
    const dir = join(evidence, mode);
    mkdirSync(dir);
    for (const [name, value] of Object.entries(files)) write(dir, name, value);
    write(dir, 'report.json', JSON.stringify(report, null, 2));
    const compiled = await postcss([
      tailwind({
        prefix: 'tw-',
        corePlugins: { preflight: false },
        content: [{ raw: files['utilities.txt'], extension: 'txt' }],
      }),
    ]).process('@tailwind utilities;', { from: undefined });
    for (const utility of files['utilities.txt'].trim().split('\n'))
      assert(compiled.css.includes(`.${utility} `), utility);
    const css = compiled.css + files['fonts.css'] + files['canvas.css'];
    for (const framework of ['react', 'vue']) {
      const vue = framework === 'vue';
      const directory = join(root, `${mode}-${framework}`);
      mkdirSync(directory);
      const ext = vue ? 'vue' : 'tsx';
      write(
        directory,
        `CanvasView.${ext}`,
        vue ? files['CanvasView.vue'] : files['CanvasView.tsx'],
      );
      write(
        directory,
        vue ? 'design-system.ts' : 'design-system.tsx',
        read(vue ? 'vue.ts' : 'react.tsx'),
      );
      write(
        directory,
        'tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            jsx: 'react-jsx',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
        }),
      );
      execFileSync(
        process.execPath,
        [
          join(home, 'node_modules', vue ? 'vue-tsc/bin/vue-tsc.js' : 'typescript/bin/tsc'),
          '-p',
          directory,
        ],
        { stdio: 'inherit' },
      );
      for (const ssr of [true, false]) {
        const render = await compile(directory, vue, ssr);
        const page = await browser.newPage({
          offline: true,
          serviceWorkers: 'block',
          javaScriptEnabled: !ssr,
        });
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('request', (req) => {
          if (!req.url().startsWith('data:')) errors.push('External request');
        });
        const html = `<!doctype html><html lang="vi"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hội An</title><style>body{margin:0;min-height:100vh;display:grid;align-items:center;background:${mode === 'light' ? '#e5e5da' : '#061d21'}}#app{width:100%;max-width:1024px;margin:auto}${css}</style><main id="app">${ssr ? render : ''}</main></html>`;
        if (ssr) write(dir, `${framework}.html`, html);
        await page.setContent(html);
        if (!ssr) await page.addScriptTag({ content: render });
        const label = framework + (ssr ? '-ssr' : '-mounted');
        if (edge) await inspectEdges(page, variant, label, mode);
        else await inspect(page, variant, report.layers, label, mode);
        assert.deepEqual(errors, []);
        await page.close();
        console.error(mode, label, 'OK');
      }
    }
  }
  console.log(
    JSON.stringify(
      {
        fixtureSha256: digest(source),
        mapSha256: digest(map),
        node: process.version,
        chromium: browser.version(),
        versions,
        checks,
        regressions,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
