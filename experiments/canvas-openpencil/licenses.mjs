/**
 * Licences of every package in the spike lockfile (installed) and of the subset
 * the browser bundle actually contains. Metadata comes from the npm registry.
 */
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);
const lock = readFileSync('pnpm-lock.yaml', 'utf8');
const section = lock.slice(lock.indexOf('\npackages:\n'), lock.indexOf('\nsnapshots:\n'));
const ids = [...section.matchAll(/^ {2}'?((?:@[^@/\s]+\/)?[^@\s':]+@[^\s':(]+)'?:$/gm)].map((m) => m[1]);

// The bundle's members, read from esbuild's metafile: `.pnpm/<scope+name>@<version>` segments.
const meta = JSON.parse(readFileSync('out/meta.json', 'utf8'));
const bundled = new Set();
for (const input of Object.keys(meta.inputs)) {
  const found = input.match(/\.pnpm\/((?:@[^@+]+\+)?[^@/]+)@([^_/(]+)/);
  if (found) bundled.add(`${found[1].replace('+', '/')}@${found[2]}`);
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
const report = {
  installed: { packages: rows.length, byLicense: count(rows) },
  bundled: { packages: inBundle.length, byLicense: count(inBundle) },
  review: rows
    .filter((r) => !/^(MIT|ISC|Apache-2\.0|BSD-[23]-Clause|0BSD)$/.test(r.license))
    .map((r) => ({ ...r, bundled: bundled.has(r.id) })),
  packages: rows.map((r) => ({ ...r, bundled: bundled.has(r.id) })),
};
writeFileSync('results/licenses.json', `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ ...report, packages: undefined }, null, 1));
