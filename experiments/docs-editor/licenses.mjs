// List the license of every third-party package bundled into each editor.
// Usage: node build.mjs && node licenses.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const listed = JSON.parse(
  execFileSync('pnpm', ['licenses', 'list', '--json', '--ignore-workspace'], { encoding: 'utf8' }),
);
const licenseOf = new Map();
for (const [license, packages] of Object.entries(listed)) {
  for (const p of packages) licenseOf.set(p.name, { license, versions: p.versions });
}
const sizes = JSON.parse(readFileSync(new URL('./out/bundle-sizes.json', import.meta.url), 'utf8'));
const out = {};
for (const [editor, { byPackage }] of Object.entries(sizes)) {
  out[editor] = Object.keys(byPackage)
    .filter((name) => !['compiler', 'spike'].includes(name))
    .sort()
    .map((name) => ({ name, ...(licenseOf.get(name) ?? { license: 'UNKNOWN' }), bytes: byPackage[name] }));
}
writeFileSync(new URL('./results/licenses.json', import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
for (const [editor, rows] of Object.entries(out)) {
  const counts = {};
  for (const row of rows) counts[row.license] = (counts[row.license] ?? 0) + 1;
  console.log(editor, JSON.stringify(counts), rows.filter((r) => r.license !== 'MIT').map((r) => `${r.name}:${r.license}`).join(' '));
}
