#!/usr/bin/env node
/**
 * Deterministic stage microbenchmark for compose-to-publish.
 *
 * Runs each fixture through the local pipeline an agent drives
 * (read → [compose] → validate → compile → audit (quick) → handoff) with the
 * stage profiler on, and reports p50/p95 per stage and in total, peak heap and
 * RSS at stage boundaries, input/output counts, and whether every sample (and
 * an unprofiled compile) emitted the same bytes.
 *
 *   warm  one process: `--warmup` untimed runs, then `--samples` timed runs
 *   cold  one fresh `node` process per sample (`--cold` of them), so module
 *         load, JIT and first-use costs are in the number; module load is
 *         reported apart from the stages
 *
 * Not measured here, and listed so in the artifact: the publication browser
 * audit (`pnpm bench:browser`, `audit-ui --preset publication`) and the cloud
 * store/share path (a cloud smoke with credentials). The model's own time is
 * the A/B harness's (`pnpm bench:agent`).
 *
 * Usage:
 *   node benchmarks/stage-profile/stage-bench.mjs [--samples 30] [--warmup 5]
 *     [--cold 5] [--out docs/artifacts/stage-profile.json]
 *     [--baseline docs/artifacts/stage-profile.json] [--fixtures tiny,stress]
 *
 * With `--baseline`, exits 1 when a fixture's warm total median is slower by a
 * statistically meaningful margin (see `regressions` in report.mjs).
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { aggregate, environment, regressions, writeArtifact } from './report.mjs';
import { STRESS_FIXTURE_ID, stressSpec } from './stress-fixture.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SELF = fileURLToPath(import.meta.url);

/** Fixtures by id. `compose` inputs go through `composeSpec` first. */
const FIXTURES = {
  tiny: { path: 'fixtures/pages/brainstorm.yaml' },
  'all-components': { path: 'fixtures/pages/all-components.yaml' },
  compose: { path: 'fixtures/compose/investment-report.input.yaml', compose: true },
  [STRESS_FIXTURE_ID]: { generated: true },
};

function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    console.error(`stage-bench: ${flag} needs a value`);
    process.exit(2);
  }
  return value;
}

async function loadCompiler() {
  const started = performance.now();
  try {
    const library = await import(new URL('../../dist/index.js', import.meta.url));
    const memory = await import(new URL('../../dist/profile/node-memory.js', import.meta.url));
    return { ...library, ...memory, moduleLoadMs: performance.now() - started };
  } catch {
    console.error('stage-bench: dist/ is missing; run "pnpm build" first');
    process.exit(1);
  }
}

/** Write the generated stress fixture once, so every fixture starts as a file read. */
function fixtureFile(id, scratch) {
  const fixture = FIXTURES[id];
  if (fixture === undefined) throw new Error(`unknown fixture ${id}`);
  if (!fixture.generated) return join(REPO_ROOT, fixture.path);
  const file = join(scratch, `${id}.yaml`);
  writeFileSync(file, stringify(stressSpec()), 'utf8');
  return file;
}

/** One profiled pass through the pipeline. Returns the profile and the emitted hash. */
function runPipeline(lib, id, file, scratch) {
  const profiler = lib.createStageProfiler({
    operation: 'stage-bench',
    memory: lib.nodeMemorySampler(),
  });
  const text = profiler.time('read', () => readFileSync(file, 'utf8'));
  let spec = text;
  if (FIXTURES[id].compose) {
    const expanded = profiler.time('compose', () => lib.composeSpec(text));
    if (!expanded.ok) throw new Error(`${id}: compose failed`);
    spec = expanded.spec;
  }
  const checked = profiler.time('validate', () => lib.validate(spec, { source: id }));
  profiler.count('diagnostics', checked.diagnostics.length);
  const result = profiler.time('compile', () => lib.compile(spec, { source: id, profiler }));
  profiler.time('audit', () => lib.auditUiQuick(result.html));
  profiler.time('handoff', () => writeFileSync(join(scratch, `${id}.html`), result.html, 'utf8'));
  return { report: profiler.report('ok'), hash: result.hash };
}

/** Child mode: one cold sample, printed as JSON on stdout. */
async function child(id) {
  const lib = await loadCompiler();
  const scratch = mkdtempSync(join(tmpdir(), 'ak-stage-bench-'));
  try {
    const sample = runPipeline(lib, id, fixtureFile(id, scratch), scratch);
    process.stdout.write(JSON.stringify({ ...sample, moduleLoadMs: lib.moduleLoadMs }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const samples = Number(argValue('--samples', '30'));
  const warmup = Number(argValue('--warmup', '5'));
  const coldRuns = Number(argValue('--cold', '5'));
  const outJson = resolve(REPO_ROOT, argValue('--out', 'docs/artifacts/stage-profile.json'));
  const baselinePath = argValue('--baseline', undefined);
  const ids = argValue('--fixtures', Object.keys(FIXTURES).join(',')).split(',');

  const lib = await loadCompiler();
  const scratch = mkdtempSync(join(tmpdir(), 'ak-stage-bench-'));
  const results = [];
  try {
    for (const id of ids) {
      const file = fixtureFile(id, scratch);
      // The unprofiled reference: profiling must not change a single byte.
      const source = FIXTURES[id].compose
        ? lib.composeSpec(readFileSync(file, 'utf8')).spec
        : readFileSync(file, 'utf8');
      const reference = lib.compile(source, { source: id }).hash;

      for (let run = 0; run < warmup; run += 1) runPipeline(lib, id, file, scratch);
      const warm = [];
      for (let run = 0; run < samples; run += 1) warm.push(runPipeline(lib, id, file, scratch));

      const cold = [];
      for (let run = 0; run < coldRuns; run += 1) {
        const output = execFileSync(process.execPath, [SELF, '--child', id], {
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
        });
        cold.push(JSON.parse(output));
      }
      results.push(aggregate(id, reference, { warm, cold }));
      console.log(`stage-bench: ${id} done (${samples} warm, ${coldRuns} cold)`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const artifact = {
    artifact: 'stage-profile',
    schema: 'ak-render.stage-bench/v1',
    producer: 'benchmarks/stage-profile/stage-bench.mjs',
    measuredAt: new Date().toISOString(),
    compiler: { name: '@bestagentkits/render', version: lib.VERSION },
    environment: environment(REPO_ROOT, { samples, warmup, cold: coldRuns }),
    fixtures: results,
  };
  writeArtifact(outJson, artifact);
  console.log(`stage-bench: wrote ${outJson} and its .md`);

  if (baselinePath !== undefined) {
    const baseline = JSON.parse(readFileSync(resolve(REPO_ROOT, baselinePath), 'utf8'));
    const found = regressions(baseline, artifact);
    for (const entry of found) console.error(`stage-bench: regression ${JSON.stringify(entry)}`);
    if (found.length > 0) process.exit(1);
    console.log('stage-bench: no statistically meaningful regression against the baseline');
  }
}

const childIndex = process.argv.indexOf('--child');
if (childIndex !== -1) await child(process.argv[childIndex + 1]);
else await main();
