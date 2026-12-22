// Build the two controllers around the same slide markup into out/.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const require = createRequire(new URL('../../package.json', import.meta.url));
const esbuild = require('esbuild');
const here = fileURLToPath(new URL('./', import.meta.url));
mkdirSync(`${here}out`, { recursive: true });
await esbuild.build({ absWorkingDir: here, entryPoints: ['src/reveal-entry.js'], bundle: true, minify: true, format: 'iife', outfile: 'out/reveal-entry.js', logLevel: 'warning', loader: { '.woff': 'dataurl', '.ttf': 'dataurl' } });
await esbuild.build({ absWorkingDir: here, entryPoints: ['src/main.ts'], bundle: true, platform: 'node', format: 'esm', outfile: 'out/main.mjs', logLevel: 'warning', nodePaths: [`${here}../slides-handoff`], banner: { js: "import { createRequire } from 'node:module';const require=createRequire(import.meta.url);" } });
execFileSync(process.execPath, ['out/main.mjs'], { cwd: here, stdio: 'inherit' });

const size = (path) => {
  const bytes = readFileSync(`${here}${path}`);
  return { bytes: statSync(`${here}${path}`).size, gzip: gzipSync(bytes).length };
};
const native = [await esbuild.transform(readFileSync(`${here}src/native.js`, 'utf8'), { minify: true }), await esbuild.transform(readFileSync(`${here}src/native.css`, 'utf8'), { minify: true, loader: 'css' })].map((r) => r.code).join('');
const sizes = {
  nativeRuntimeMinified: { bytes: native.length, gzip: gzipSync(native).length },
  revealJsMinified: size('out/reveal-entry.js'),
  revealCssMinified: size('out/reveal-entry.css'),
  nativeAudienceFile: size('out/native.html'),
  revealAudienceFile: size('out/reveal.html'),
};
mkdirSync(`${here}results`, { recursive: true });
writeFileSync(`${here}results/sizes.json`, `${JSON.stringify(sizes, null, 1)}\n`);
console.log(JSON.stringify(sizes));
