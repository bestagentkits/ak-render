#!/usr/bin/env node
// Run the full deck matrix and write its artifact. Rows come only from what the
// browser specs recorded in this run, and from signed manual runs.
//
// Usage: node scripts/deck-matrix.mjs [--out <dir>] [--require <P1|P2|P3>]
// Exit 1 when a row fails, or when the required milestone is not ready.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { FIXTURE_LANGS, fixtureUrl } from './deck-matrix-fixtures.mjs';
import {
  baselineRecord,
  buildRows,
  METRICS,
  milestoneStatus,
  rowKey,
  SCHEMA,
  toMarkdown,
} from './deck-matrix-rules.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const SPECS = ['tests/browser/deck-matrix.spec.ts', 'tests/browser/deck-matrix-full.spec.ts'];

/** Identifies the decks a manual run was signed against. */
export function fixtureHash() {
  const hash = createHash('sha256');
  for (const lang of FIXTURE_LANGS) hash.update(readFileSync(fixtureUrl(lang)));
  return `sha256:${hash.digest('hex')}`;
}

/** The signed runs: the `yaml deck-manual-runs` blocks of the manual-runs doc. */
export function signedRuns(markdown) {
  const blocks = markdown.matchAll(/^```yaml deck-manual-runs\n([\s\S]*?)^```/gm);
  return [...blocks].flatMap((block) => parse(block[1]) ?? []);
}

function commit() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    // The artifact this script rewrites is not a source change.
    const dirty = git('status', '--porcelain', '--', '.', ':!docs/artifacts/deck-matrix.*');
    return `${git('rev-parse', 'HEAD')}${dirty ? '-dirty' : ''}`;
  } catch {
    return 'unknown';
  }
}

function runSpecs(rowsDir) {
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  return spawnSync(
    process.execPath,
    [cli, 'test', ...SPECS, '--project=chromium', '--workers=1', '--retries=0', '--trace=off'],
    {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, DECK_MATRIX_FULL: '1', DECK_MATRIX_ROWS: rowsDir },
    },
  );
}

function readLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function readBaseline() {
  try {
    return JSON.parse(readFileSync(join(root, 'docs/artifacts/deck-matrix.json'), 'utf8')).metrics;
  } catch {
    return undefined;
  }
}

function main() {
  const args = process.argv.slice(2);
  const option = (name) => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : args[at + 1];
  };
  const out = resolve(root, option('--out') ?? 'docs/artifacts');
  const required = option('--require');
  const baseline = readBaseline();
  const rowsDir = mkdtempSync(join(tmpdir(), 'deck-matrix-'));
  try {
    const run = runSpecs(rowsDir);
    const records = readLines(join(rowsDir, 'rows.jsonl'));
    const metrics = Object.fromEntries(METRICS.map((name) => [name, null]));
    for (const { name, value } of readLines(join(rowsDir, 'metrics.jsonl'))) metrics[name] = value;
    records.push(baselineRecord(metrics, baseline));
    records.push(
      run.status === 0
        ? { id: 'suite.completed', status: 'pass', evidence: `playwright exit 0: ${SPECS}` }
        : {
            id: 'suite.completed',
            status: 'fail',
            reason: `playwright exit ${run.status ?? run.signal}`,
          },
    );
    const doc = join(root, 'docs/deck-manual-runs.md');
    const rows = buildRows(records, {
      runs: existsSync(doc) ? signedRuns(readFileSync(doc, 'utf8')) : [],
      fixtureHash: fixtureHash(),
      fileExists: (path) => existsSync(join(root, path)),
    });
    const artifact = { schema: SCHEMA, commit: commit(), rows, metrics };
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'deck-matrix.json'), `${JSON.stringify(artifact, null, 2)}\n`);
    writeFileSync(join(out, 'deck-matrix.md'), toMarkdown(artifact));
    const failed = rows.filter((row) => row.status === 'fail').map(rowKey);
    for (const [name, state] of Object.entries(milestoneStatus(rows))) {
      console.log(
        `${name}: ${state.ready ? 'ready' : 'not ready'} (${state.open.length} of ${state.rows} rows open)`,
      );
    }
    if (failed.length > 0) console.error(`failed rows: ${failed.join(', ')}`);
    if (failed.length > 0 || (required && !milestoneStatus(rows)[required]?.ready)) {
      process.exitCode = 1;
    }
  } finally {
    rmSync(rowsDir, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith('deck-matrix.mjs')) main();
