/**
 * Licences of every package in the spike lockfile (installed), of the subset
 * the browser bundles contain (main and workers), and of every file the
 * scenario loaded. Package metadata comes from the npm registry; font licences
 * are read from the name table of the built font files.
 */
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { fontLicence } from './font-licence.mjs';

const run = promisify(execFile);
const lock = readFileSync('pnpm-lock.yaml', 'utf8');
const section = lock.slice(lock.indexOf('\npackages:\n'), lock.indexOf('\nsnapshots:\n'));
const ids = [...section.matchAll(/^ {2}'?((?:@[^@/\s]+\/)?[^@\s':]+@[^\s':(]+)'?:$/gm)].map((m) => m[1]);

// Members of a bundle are read from `.pnpm/<scope+name>@<version>` path segments.
const packageOf = (path) => {
  const found = path.match(/\.pnpm\/((?:@[^@+]+\+)?[^@/]+)@([^_/(]+)/);
  return found ? `${found[1].replace('+', '/')}@${found[2]}` : undefined;
};
const bundled = new Set();
/** Output file name to the packages it came from. */
const sources = new Map();
for (const meta of JSON.parse(readFileSync('out/meta.json', 'utf8'))) {
  // Every input counts, including ones tree-shaking emptied: the cautious reading.
  for (const id of Object.keys(meta.inputs).map(packageOf)) if (id) bundled.add(id);
  for (const [file, output] of Object.entries(meta.outputs)) {
    const from = new Set(Object.keys(output.inputs).map(packageOf).filter(Boolean));
    sources.set(basename(file), from);
  }
}
for (const { from, to } of JSON.parse(readFileSync('out/siblings.json', 'utf8'))) {
  const id = packageOf(from);
  if (!id) continue;
  sources.set(to, new Set([...(sources.get(to) ?? []), id]));
  bundled.add(id);
}

const rows = [];
let next = 0;
const worker = async () => {
  while (next < ids.length) {
    const id = ids[next++];
    try {
      const { stdout } = await run('npm', ['view', id, 'license', '--json']);
      const value = stdout.trim() ? JSON.parse(stdout) : null;
      rows.push({ id, license: typeof value === 'string' ? value : (value?.type ?? 'UNDECLARED') });
    } catch (error) {
      rows.push({ id, license: `LOOKUP FAILED: ${String(error.message).slice(0, 80)}` });
    }
  }
};
await Promise.all(Array.from({ length: 6 }, worker));
rows.sort((a, b) => (a.id < b.id ? -1 : 1));
const count = (list) =>
  list.reduce((acc, r) => ({ ...acc, [r.license]: (acc[r.license] ?? 0) + 1 }), {});
const inBundle = rows.filter((r) => bundled.has(r.id));
const licenceOf = new Map(rows.map((r) => [r.id, r.license]));
const loaded = JSON.parse(readFileSync('results/scenario.json', 'utf8')).network.loaded;
const assets = [...new Set(loaded.map(({ url }) => basename(url)))]
  .filter((name) => !name.endsWith('.js') && name !== 'index.html')
  .map((name) => ({
    file: name,
    packages: [...(sources.get(name) ?? [])].map((id) => ({ id, license: licenceOf.get(id) })),
    ...(/\.(ttf|otf|woff2)$/.test(name) ? { font: fontLicence(join('out', name)) } : {}),
  }));
const report = {
  loadedAssets: assets,
  installed: { packages: rows.length, byLicense: count(rows) },
  bundled: { packages: inBundle.length, byLicense: count(inBundle) },
  review: rows
    .filter((r) => !/^(MIT|ISC|Apache-2\.0|BSD-[23]-Clause|0BSD)$/.test(r.license))
    .map((r) => ({ ...r, bundled: bundled.has(r.id) })),
  packages: rows.map((r) => ({ ...r, bundled: bundled.has(r.id) })),
};
writeFileSync('results/licenses.json', `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ ...report, packages: undefined }, null, 1));
