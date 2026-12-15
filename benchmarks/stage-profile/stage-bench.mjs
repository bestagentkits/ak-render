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
 *   browser  with `--browser`: the publication audit and the PNG and PDF
 *         export of the stress page, a few samples each in fresh processes
 *         under a hard timeout, with peak RSS of Node and of its Chromium
 *         (browser-bench.mjs); skipped, and recorded so, without a browser
 *
 * Not measured here: the authenticated cloud store/share path (a cloud smoke
 * with credentials) and the model's own time (`pnpm bench:agent`). Regression
 * checks between two compilers live in compare.mjs, which interleaves them in
 * one process; two runs of this script at different times are not comparable.
 *
 * Usage:
 *   node benchmarks/stage-profile/stage-bench.mjs [--samples 30] [--warmup 5]
 *     [--cold 20] [--out docs/artifacts/stage-profile.json] [--fixtures tiny,stress]
 *     [--browser] [--browser-samples 3] [--browser-timeout 120000]
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES, fixtureFile, loadCompiler, REPO_ROOT } from './bench-support.mjs';
import { browserChild, browserUnavailable, runBrowserStages } from './browser-bench.mjs';
import { aggregate, environment, writeArtifact } from './report.mjs';
import { STRESS_FIXTURE_ID } from './stress-fixture.mjs';

const SELF = fileURLToPath(import.meta.url);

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

/** Child mode: one browser sample, printed as JSON on stdout. */
async function browserChildMain(id, operation, timeoutMs) {
  const lib = await loadCompiler();
  const exportModule = await import(new URL('../../dist/export/page-export.js', import.meta.url));
  const scratch = mkdtempSync(join(tmpdir(), 'ak-stage-bench-'));
  try {
    const text = readFileSync(fixtureFile(id, scratch), 'utf8');
    const result = await browserChild(lib, exportModule, {
      id,
      operation,
      text,
      scratch,
      timeoutMs,
    });
    process.stdout.write(JSON.stringify(result));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The browser section of the artifact, or why it was skipped. */
async function browserSection(id, samples, timeoutMs) {
  const exportModule = await import(new URL('../../dist/export/page-export.js', import.meta.url));
  const reason = await browserUnavailable(exportModule);
  if (reason !== undefined) {
    console.log(`stage-bench: browser stages skipped: ${reason}`);
    return { skipped: reason };
  }
  return runBrowserStages({
    id,
    samples,
    timeoutMs,
    childArgs: (operation) => [
      SELF,
      '--browser-child',
      id,
      operation,
      '--browser-timeout',
      String(timeoutMs),
    ],
  });
}

async function main() {
  const samples = Number(argValue('--samples', '30'));
  const warmup = Number(argValue('--warmup', '5'));
  const coldRuns = Number(argValue('--cold', '20'));
  const browser = process.argv.includes('--browser');
  const browserSamples = Number(argValue('--browser-samples', '3'));
  const browserTimeout = Number(argValue('--browser-timeout', '120000'));
  const outJson = resolve(REPO_ROOT, argValue('--out', 'docs/artifacts/stage-profile.json'));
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
    ...(browser
      ? {
          browser: await browserSection(STRESS_FIXTURE_ID, browserSamples, browserTimeout),
        }
      : {}),
  };
  writeArtifact(outJson, artifact);
  console.log(`stage-bench: wrote ${outJson} and its .md`);
}

const childIndex = process.argv.indexOf('--child');
const browserChildIndex = process.argv.indexOf('--browser-child');
if (childIndex !== -1) await child(process.argv[childIndex + 1]);
else if (browserChildIndex !== -1) {
  await browserChildMain(
    process.argv[browserChildIndex + 1],
    process.argv[browserChildIndex + 2],
    Number(argValue('--browser-timeout', '120000')),
  );
} else await main();
