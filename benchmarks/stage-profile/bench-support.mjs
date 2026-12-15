/**
 * Fixtures and compiler loading shared by stage-bench.mjs and compare.mjs.
 * Every fixture starts as a file read; the generated stress page is written
 * once per scratch directory.
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stringify } from 'yaml';
import { STRESS_FIXTURE_ID, stressSpec } from './stress-fixture.mjs';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** Fixtures by id. `compose` inputs go through `composeSpec` first. */
export const FIXTURES = {
  tiny: { path: 'fixtures/pages/brainstorm.yaml' },
  'all-components': { path: 'fixtures/pages/all-components.yaml' },
  compose: { path: 'fixtures/compose/investment-report.input.yaml', compose: true },
  [STRESS_FIXTURE_ID]: { generated: true },
};

/** Write the generated stress fixture once, so every fixture starts as a file read. */
export function fixtureFile(id, scratch) {
  const fixture = FIXTURES[id];
  if (fixture === undefined) throw new Error(`unknown fixture ${id}`);
  if (!fixture.generated) return join(REPO_ROOT, fixture.path);
  const file = join(scratch, `${id}.yaml`);
  writeFileSync(file, stringify(stressSpec()), 'utf8');
  return file;
}

/**
 * Import a built compiler from a `dist` directory (this checkout's by default)
 * and time the import. Two directories load as two independent module graphs.
 */
export async function loadCompiler(distDir = join(REPO_ROOT, 'dist')) {
  const started = performance.now();
  try {
    const library = await import(pathToFileURL(join(distDir, 'index.js')).href);
    const memory = await import(pathToFileURL(join(distDir, 'profile/node-memory.js')).href).catch(
      () => ({}),
    );
    return { ...library, ...memory, moduleLoadMs: performance.now() - started };
  } catch {
    console.error(`stage-bench: no compiler in ${distDir}; run "pnpm build" first`);
    process.exit(1);
  }
}
