#!/usr/bin/env node
/**
 * Generate the published Page Spec JSON Schema from the built registry.
 *
 * The schema is generated, never hand-edited, so a documented prop and a
 * validated prop cannot disagree. `--check` fails when the committed file is
 * stale, which is what CI runs.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const checkMode = process.argv.includes('--check');

const load = async (path) => {
  try {
    return await import(new URL(path, import.meta.url));
  } catch {
    console.error('generate-json-schema: the build is missing; run "pnpm build" first');
    process.exit(1);
  }
};
const { buildPageSpecJsonSchema } = await load('../dist/registry/registry.js');
const { DECK_JSON_SCHEMA } = await load('../dist/deck/schema.js');

for (const [file, schema] of [
  ['page-spec.v1.json', buildPageSpecJsonSchema()],
  ['deck.v1.json', DECK_JSON_SCHEMA],
]) {
  const target = fileURLToPath(new URL(`../schema/${file}`, import.meta.url));
  const generated = `${JSON.stringify(schema, null, 2)}\n`;
  if (checkMode) {
    if (!existsSync(target) || readFileSync(target, 'utf8') !== generated) {
      console.error(
        `generate-json-schema: ${relative(repoRoot, target)} is stale; run "pnpm schema:generate"`,
      );
      process.exit(1);
    }
    console.log(`generate-json-schema: ${relative(repoRoot, target)} is up to date`);
    continue;
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, generated, 'utf8');
  console.log(`generate-json-schema: wrote ${relative(repoRoot, target)}`);
}
