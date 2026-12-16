// Build both editor bundles and the editable copies of each fixture.
// Output goes to out/ (ignored). Usage: node build.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { compile } from '@bestagentkits/render';
import { build } from 'esbuild';
import { parse } from 'yaml';
import { buildEditable } from './src/editable-export.ts';
import { largeSpec } from './src/large-fixture.mjs';

const OUT = new URL('./out/', import.meta.url);
mkdirSync(OUT, { recursive: true });

// Node built-ins are reachable only behind options the editor never passes
// (local asset files). In the browser they resolve to a stub that throws.
const nodeBuiltinStub = {
  name: 'node-builtin-stub',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (args) => ({ path: args.path, namespace: 'node-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'node-stub' }, (args) => ({
      contents: `const fail = () => { throw new Error('${'${args.path}'} is not available in the editor'); };
module.exports = new Proxy({}, { get: (_, key) => key === '__esModule' ? false : fail });`,
      loader: 'js',
    }));
  },
};

const SHELL_CSS = `.ak-edit-host{max-width:72ch;margin:2rem auto;padding:0 1rem;font:inherit}
.ak-edit-host .ProseMirror{outline:none;min-height:50vh;position:relative;word-wrap:break-word;white-space:pre-wrap;white-space:break-spaces;font-variant-ligatures:none}
.ak-edit-host .ProseMirror [contenteditable=false]{white-space:normal}
.ak-edit-widget{border:1px dashed currentColor;border-radius:.5rem;padding:.75rem 1rem;margin:.5rem 0;opacity:.75;font-size:.875em;user-select:none}`;

async function bundle(entry, withCss) {
  const js = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'eof',
    metafile: true,
    plugins: [nodeBuiltinStub],
  });
  let css = SHELL_CSS;
  if (withCss) {
    const out = await build({
      stdin: { contents: `@import '@blocknote/core/style.css';`, resolveDir: process.cwd(), loader: 'css' },
      bundle: true,
      write: false,
      minify: true,
      loader: { '.woff2': 'empty', '.woff': 'empty' },
    });
    css = out.outputFiles[0].text + css;
  }
  return { js: js.outputFiles[0].text, css, metafile: js.metafile };
}

const fixtures = {
  small: parse(readFileSync(new URL('./fixtures/small.yaml', import.meta.url), 'utf8')),
  large: largeSpec(),
};
const sizes = {};
for (const [name, entry, withCss] of [
  ['blocknote', './src/blocknote-entry.mjs', true],
  ['tiptap', './src/tiptap-entry.mjs', false],
]) {
  const payload = await bundle(entry, withCss);
  const inputs = Object.entries(payload.metafile.outputs)[0][1].inputs;
  const byPackage = {};
  for (const [path, { bytesInOutput }] of Object.entries(inputs)) {
    const match = path.match(/node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/u);
    const key = match ? match[1] : path.startsWith('src/') ? 'spike' : 'compiler';
    byPackage[key] = (byPackage[key] ?? 0) + bytesInOutput;
  }
  sizes[name] = { jsBytes: payload.js.length, cssBytes: payload.css.length, byPackage };
  for (const [fixture, spec] of Object.entries(fixtures)) {
    const staticHtml = compile(spec).html;
    writeFileSync(new URL(`${fixture}.static.html`, OUT), staticHtml);
    writeFileSync(new URL(`${fixture}.spec.json`, OUT), JSON.stringify(spec));
    writeFileSync(new URL(`${name}-${fixture}.editable.html`, OUT), buildEditable(staticHtml, spec, payload));
  }
}
writeFileSync(new URL('bundle-sizes.json', OUT), `${JSON.stringify(sizes, null, 2)}\n`);
for (const [name, s] of Object.entries(sizes)) {
  const top = Object.entries(s.byPackage).sort((a, b) => b[1] - a[1]).slice(0, 6);
  console.log(name, 'js', s.jsBytes, 'css', s.cssBytes, top.map(([k, v]) => `${k}=${v}`).join(' '));
}
