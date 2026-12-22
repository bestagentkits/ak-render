/**
 * Bundles a spike entry into out/, together with the WASM, font and worker
 * assets it loads at run time. `node build.mjs [entry]`.
 *
 * The SDK is packaged for Vite. With esbuild (what ak-render uses) it needs the
 * four shims below, which is itself a spike finding.
 */
import { copyFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { dirname, join } from 'node:path';
import * as esbuild from 'esbuild';

/** Published files import Node built-ins behind runtime guards. */
const nodeBuiltins = new Set();
const stubNode = {
  name: 'stub-node-builtins',
  setup(build) {
    const filter = new RegExp(`^(node:.*|${builtinModules.join('|')})$`);
    build.onResolve({ filter }, (args) => {
      nodeBuiltins.add(args.path);
      return { path: args.path, namespace: 'node-stub' };
    });
    build.onLoad({ filter: /.*/, namespace: 'node-stub' }, () => ({
      contents: 'module.exports = {};',
    }));
  },
};

/** The asset installer imports WASM and fonts with Vite's `?url` suffix. */
const urlImports = {
  name: 'vite-url-suffix',
  setup(build) {
    build.onResolve({ filter: /\?url$/ }, async (args) => {
      const found = await build.resolve(args.path.slice(0, -'?url'.length), {
        kind: args.kind,
        resolveDir: args.resolveDir,
        importer: args.importer,
      });
      return found.errors.length
        ? { errors: found.errors }
        : { path: found.path, namespace: 'as-url' };
    });
    build.onLoad({ filter: /.*/, namespace: 'as-url' }, async (args) => ({
      contents: await readFile(args.path),
      loader: 'file',
    }));
  },
};

/** esbuild does not follow `new URL('x', import.meta.url)`: collect and rename those siblings. */
const siblings = new Map(); // source file -> name in out/
const urlAssets = {
  name: 'new-url-assets',
  setup(build) {
    build.onLoad({ filter: /\.m?js$/ }, async (args) => {
      const source = await readFile(args.path, 'utf8');
      const contents = source.replace(
        /new URL\(\s*["'](?:\.\/)?([\w.-]+\.(?:wasm|js))["'](\s*,\s*import\.meta\.url)/g,
        (match, name, rest) => {
          const file = join(dirname(args.path), name);
          if (!existsSync(file)) return match;
          // Several packages ship a `worker.js`; each needs its own output name.
          const taken = [...siblings.values()].filter((v) => v.endsWith(name)).length;
          const outName = siblings.get(file) ?? (name.endsWith('.js') ? `w${taken}-${name}` : name);
          siblings.set(file, outName);
          return `new URL("./${outName}"${rest}`;
        },
      );
      return { contents, loader: 'js' };
    });
  },
};

const common = {
  outdir: 'out',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  metafile: true,
  logLevel: 'error',
  legalComments: 'eof',
  loader: { '.wasm': 'file', '.ttf': 'file', '.woff2': 'file' },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [urlImports, urlAssets, stubNode],
};

rmSync('out', { recursive: true, force: true });
const entry = process.argv[2] ?? 'src/scenario.js';
const result = await esbuild.build({ ...common, entryPoints: [entry], splitting: true });
const built = new Set();
// Worker bundles carry their own packages and assets, so every metafile is kept.
const metafiles = [result.metafile];
// Bundling a worker can discover further siblings; loop until none are left.
for (let pending = [...siblings]; pending.length; pending = [...siblings].filter(([f]) => !built.has(f))) {
  for (const [file, name] of pending) {
    built.add(file);
    if (name.endsWith('.js'))
      metafiles.push(
        (await esbuild.build({ ...common, entryPoints: [file], entryNames: name.slice(0, -3) }))
          .metafile,
      );
  }
}
for (const [file, name] of siblings) {
  if (name.endsWith('.wasm')) copyFileSync(file, join('out', name));
}
writeFileSync('out/meta.json', JSON.stringify(metafiles));
// Assets copied beside the bundle do not appear in any metafile.
writeFileSync('out/siblings.json', JSON.stringify([...siblings].map(([from, to]) => ({ from, to }))));
writeFileSync('out/node-builtins.json', JSON.stringify([...nodeBuiltins].sort()));
