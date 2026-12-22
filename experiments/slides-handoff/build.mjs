// Bundle the adapters from source and write two independent runs into out/.
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../package.json', import.meta.url));
const esbuild = require('esbuild');
const here = fileURLToPath(new URL('./', import.meta.url));
mkdirSync(`${here}out`, { recursive: true });
const base = { bundle: true, platform: 'node', format: 'esm', absWorkingDir: here, logLevel: 'warning', nodePaths: [here], banner: { js: "import { createRequire } from 'node:module';const require=createRequire(import.meta.url);" } };
await esbuild.build({ ...base, entryPoints: ['src/main.ts'], outfile: 'out/main.mjs' });
await esbuild.build({ ...base, entryPoints: ['src/metrics-entry.ts'], outfile: 'out/metrics.mjs' });
const sizes = {};
for (const [name, entry] of [['native', 'src/pptx-native.ts'], ['gen', 'src/pptx-gen.ts']]) {
  await esbuild.build({ ...base, entryPoints: [entry], outfile: `out/size-${name}.mjs`, minify: true });
  sizes[name] = statSync(`${here}out/size-${name}.mjs`).size;
}
mkdirSync(`${here}results`, { recursive: true });
writeFileSync(`${here}results/sizes.json`, `${JSON.stringify({ minifiedBundleBytes: sizes }, null, 1)}\n`);
console.log(JSON.stringify({ bundleBytes: sizes }));
for (const run of ['1', '2']) {
  execFileSync(process.execPath, ['out/main.mjs', run], { cwd: here, stdio: 'inherit' });
  if (run === '1') await new Promise((r) => setTimeout(r, 2100));
}
