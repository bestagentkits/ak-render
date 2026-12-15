#!/usr/bin/env node
/**
 * Interleaved base-versus-head comparison of the compile path, for regression
 * detection. Both compilers load into this one process and alternate sample
 * by sample (A B B A …), so machine drift, other jobs and thermal changes land
 * on both arms alike; two benchmark runs taken at different times cannot
 * separate a slower compiler from a busier machine, this can.
 *
 * Each sample is one agent-loop pass of a fixture: [compose →] validate →
 * compile, from text. The slowdown is the change of the median, with the
 * seeded bootstrap interval of `medianReduction()` (benchmarks/agent-ab/stats.mjs).
 * A fixture is flagged only when the lower bound of that interval is above the
 * threshold (default 10%): the head is slower with 95% confidence by more than
 * the threshold.
 *
 * Usage:
 *   node benchmarks/stage-profile/compare.mjs --base <checkout or dist dir> [--head <same>]
 *     [--pairs 20] [--warmup 3] [--fixtures tiny,all-components,compose,stress]
 *     [--threshold 0.1] [--json <file>] [--summary <file>] [--fail-on-regression]
 *
 * Exits 0 unless `--fail-on-regression` is passed and a fixture is flagged.
 * `AK_STAGE_COMPARE_SLOW_HEAD=<fraction>` makes every head sample busy-wait that
 * fraction of its own time longer. It exists only to prove the check flags a
 * real slowdown; nothing in the compiler reads it.
 */

import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { medianReduction } from '../agent-ab/stats.mjs';
import { FIXTURES, fixtureFile, loadCompiler, REPO_ROOT } from './bench-support.mjs';

function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    console.error(`stage-compare: ${flag} needs a value`);
    process.exit(2);
  }
  return value;
}

const round = (value, digits = 3) =>
  value === undefined ? undefined : Math.round(value * 10 ** digits) / 10 ** digits;
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = (sorted.length - 1) / 2;
  return (sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2;
};

/** One timed agent-loop pass: [compose →] validate → compile. */
function pass(lib, id, text, slowdown = 0) {
  const started = performance.now();
  let spec = text;
  if (FIXTURES[id].compose) {
    const composed = lib.composeSpec(text);
    if (!composed.ok) throw new Error(`${id}: compose failed`);
    spec = composed.spec;
  }
  lib.validate(spec, { source: id });
  const { hash } = lib.compile(spec, { source: id });
  let elapsed = performance.now() - started;
  if (slowdown > 0) {
    const until = performance.now() + elapsed * slowdown;
    while (performance.now() < until) {
      // Busy-wait: a CPU-bound slowdown, like a real one.
    }
    elapsed = performance.now() - started;
  }
  return { ms: elapsed, hash };
}

/** Compare one fixture: warm both arms, then `pairs` interleaved pairs. */
function compareFixture(base, head, id, text, { pairs, warmup, threshold, slowHead }) {
  for (let run = 0; run < warmup; run += 1) {
    pass(base, id, text);
    pass(head, id, text, slowHead);
  }
  const before = [];
  const after = [];
  const hashes = { base: new Set(), head: new Set() };
  for (let pair = 0; pair < pairs; pair += 1) {
    // Alternate which arm goes first, so neither always runs on a warmer cache.
    const order = pair % 2 === 0 ? ['base', 'head'] : ['head', 'base'];
    for (const arm of order) {
      const sample = arm === 'base' ? pass(base, id, text) : pass(head, id, text, slowHead);
      (arm === 'base' ? before : after).push(sample.ms);
      hashes[arm].add(sample.hash);
    }
  }
  const reduction = medianReduction([before], [after]);
  // A reduction is 1 − head/base; a slowdown is its negation.
  const slowdown = -reduction.point;
  const ci95 = reduction.ci95 === undefined ? undefined : [-reduction.ci95[1], -reduction.ci95[0]];
  return {
    fixture: id,
    pairs,
    baseP50Ms: round(median(before)),
    headP50Ms: round(median(after)),
    slowdown: round(slowdown, 4),
    slowdownCi95: ci95?.map((value) => round(value, 4)),
    regression: ci95 !== undefined && ci95[0] > threshold,
    sameBytes:
      hashes.base.size === 1 &&
      hashes.head.size === 1 &&
      [...hashes.base][0] === [...hashes.head][0],
    raw: {
      baseMs: before.map((value) => round(value)),
      headMs: after.map((value) => round(value)),
    },
  };
}

/** A checkout root or its built `dist` directory, whichever was passed. */
function builtDir(path) {
  const dir = resolve(path);
  return existsSync(join(dir, 'index.js')) ? dir : join(dir, 'dist');
}

const percent = (value) => `${(value * 100).toFixed(1)}%`;

function summaryMarkdown(result) {
  const rows = result.fixtures.map(
    (entry) =>
      `| \`${entry.fixture}\` | ${entry.baseP50Ms} | ${entry.headP50Ms} | ${percent(entry.slowdown)} | ${entry.slowdownCi95?.map(percent).join(' … ') ?? '–'} | ${entry.regression ? '**slower**' : 'no'} | ${entry.sameBytes ? 'yes' : 'no'} |`,
  );
  return `### Compile path: base vs head (informational)

Interleaved in one process, ${result.pairs} pairs per fixture after ${result.warmup} warm-up passes.
A fixture is flagged only when the lower bound of the 95% interval of the slowdown is above ${percent(result.threshold)}.

| Fixture | Base p50 ms | Head p50 ms | Slowdown | 95% CI | Flagged | Same bytes |
|---|---|---|---|---|---|---|
${rows.join('\n')}
`;
}

async function main() {
  const baseDir = argValue('--base', undefined);
  if (baseDir === undefined) {
    console.error('stage-compare: --base <checkout or dist dir> is required');
    process.exit(2);
  }
  const options = {
    pairs: Number(argValue('--pairs', '20')),
    warmup: Number(argValue('--warmup', '3')),
    threshold: Number(argValue('--threshold', '0.1')),
    slowHead: Number(process.env.AK_STAGE_COMPARE_SLOW_HEAD ?? '0') || 0,
  };
  const ids = argValue('--fixtures', Object.keys(FIXTURES).join(',')).split(',');
  const base = await loadCompiler(builtDir(baseDir));
  const head = await loadCompiler(builtDir(argValue('--head', REPO_ROOT)));

  const scratch = mkdtempSync(join(tmpdir(), 'ak-stage-compare-'));
  const fixtures = [];
  try {
    for (const id of ids) {
      const text = readFileSync(fixtureFile(id, scratch), 'utf8');
      const entry = compareFixture(base, head, id, text, options);
      fixtures.push(entry);
      console.log(
        `stage-compare: ${id} base ${entry.baseP50Ms} ms, head ${entry.headP50Ms} ms, slowdown ${percent(entry.slowdown)} [${entry.slowdownCi95?.map(percent).join(', ') ?? '–'}]${entry.regression ? ' REGRESSION' : ''}`,
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const result = {
    schema: 'ak-render.stage-compare/v1',
    baseVersion: base.VERSION,
    headVersion: head.VERSION,
    ...options,
    fixtures,
  };
  const jsonOut = argValue('--json', undefined);
  if (jsonOut !== undefined) writeFileSync(jsonOut, `${JSON.stringify(result, null, 2)}\n`);
  const summary = argValue('--summary', undefined);
  if (summary !== undefined) appendFileSync(summary, summaryMarkdown(result));
  const flagged = fixtures.filter((entry) => entry.regression).map((entry) => entry.fixture);
  console.log(
    flagged.length === 0
      ? 'stage-compare: no fixture is slower beyond the threshold with 95% confidence'
      : `stage-compare: slower beyond the threshold: ${flagged.join(', ')}`,
  );
  if (flagged.length > 0 && process.argv.includes('--fail-on-regression')) process.exit(1);
}

await main();
