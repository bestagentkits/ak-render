#!/usr/bin/env node
// Run the full deck matrix and write its artifact. Rows come only from what the
// browser specs recorded in this run, and from signed manual runs.
//
// Usage: node scripts/deck-matrix.mjs [--out <dir>] [--require <P1|P2|P3>] [--update-baseline]
// Exit 1 when a row fails or the required milestone is not ready, 2 for bad arguments.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parse } from 'yaml';
import {
  BASELINE_METRICS,
  baselineRecord,
  buildRows,
  METRICS,
  MILESTONES,
  milestoneStatus,
  rowKey,
  SCHEMA,
  SCREENSHOT_DIR,
  toMarkdown,
} from './deck-matrix-rules.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const SPECS = ['tests/browser/deck-matrix.spec.ts', 'tests/browser/deck-matrix-full.spec.ts'];
const BASELINE = 'docs/artifacts/deck-matrix.baseline.json';
/** Where the generated decks go unless --out names another directory. */
const DEFAULT_FILES = 'deck-matrix-out';

export const machineKind = () =>
  `${process.platform} ${process.arch}, ${cpus()[0]?.model ?? 'unknown CPU'}, ${cpus().length} CPUs`;

/** The signed runs: the `yaml deck-manual-runs` blocks of the manual-runs doc. */
export function signedRuns(markdown) {
  const blocks = markdown.matchAll(/^```yaml deck-manual-runs\r?\n([\s\S]*?)^```/gm);
  return [...blocks].flatMap((block) => parse(block[1]) ?? []);
}

export function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      out: { type: 'string' },
      require: { type: 'string' },
      'update-baseline': { type: 'boolean' },
    },
  });
  if (values.require !== undefined && !MILESTONES.includes(values.require)) {
    throw new Error(`--require must be one of ${MILESTONES.join(', ')}`);
  }
  if (values.out === '') throw new Error('--out needs a directory');
  return values;
}

function commit(root) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    // What this script writes is not a source change.
    const own = [':!docs/artifacts/deck-matrix.*', `:!${DEFAULT_FILES}`];
    const dirty = git('status', '--porcelain', '--', '.', ...own);
    return `${git('rev-parse', 'HEAD')}${dirty ? '-dirty' : ''}`;
  } catch {
    return 'unknown';
  }
}

function runSpecs({ rowsDir, filesDir }) {
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  return spawnSync(
    process.execPath,
    [
      cli,
      'test',
      ...SPECS,
      '--project=chromium',
      '--workers=1',
      '--retries=0',
      '--trace=off',
      '--forbid-only',
    ],
    {
      cwd: repository,
      stdio: 'inherit',
      env: {
        ...process.env,
        DECK_MATRIX_FULL: '1',
        DECK_MATRIX_ROWS: rowsDir,
        DECK_MATRIX_FILES: filesDir,
      },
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

/** The first bytes of a screenshot, only when it really lies in the screenshot folder. */
const imageReader = (root) => (path) => {
  try {
    const real = realpathSync(join(root, path));
    const inside = relative(realpathSync(join(root, SCREENSHOT_DIR)), real);
    if (inside === '..' || inside.startsWith(`..${sep}`)) return undefined;
    return readFileSync(real).subarray(0, 16);
  } catch {
    return undefined;
  }
};

/** Returns the exit code. `run` is the browser suite; tests replace it. */
export function main(argv, { root = repository, run = runSpecs, log = console } = {}) {
  let options;
  try {
    options = parseOptions(argv);
  } catch (error) {
    log.error(`deck matrix: ${error.message}`);
    return 2;
  }
  const out = resolve(root, options.out ?? 'docs/artifacts');
  const filesDir = resolve(root, options.out ?? DEFAULT_FILES, 'files');
  const baselinePath = join(root, BASELINE);
  // A damaged baseline must not read as "no baseline", so a parse error surfaces.
  const baseline = existsSync(baselinePath)
    ? JSON.parse(readFileSync(baselinePath, 'utf8'))
    : undefined;
  const machine = machineKind();
  const rowsDir = mkdtempSync(join(tmpdir(), 'deck-matrix-'));
  try {
    rmSync(filesDir, { recursive: true, force: true });
    const suite = run({ rowsDir, filesDir });
    const records = readLines(join(rowsDir, 'rows.jsonl'));
    const metrics = Object.fromEntries(METRICS.map((name) => [name, null]));
    for (const { name, value } of readLines(join(rowsDir, 'metrics.jsonl'))) metrics[name] = value;
    const files = Object.fromEntries(
      readLines(join(rowsDir, 'files.jsonl')).map(({ name, sha256 }) => [name, `sha256:${sha256}`]),
    );
    const comparison = baselineRecord(metrics, baseline, machine);
    records.push(comparison);
    records.push(
      suite.status === 0
        ? { id: 'suite.completed', status: 'pass', evidence: `playwright exit 0: ${SPECS}` }
        : {
            id: 'suite.completed',
            status: 'fail',
            reason: `playwright exit ${suite.status ?? suite.signal}`,
          },
    );
    const doc = join(root, 'docs/deck-manual-runs.md');
    const rows = buildRows(records, {
      runs: existsSync(doc) ? signedRuns(readFileSync(doc, 'utf8')) : [],
      files,
      readImage: imageReader(root),
    });
    const artifact = { schema: SCHEMA, commit: commit(root), machine, files, rows, metrics };
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'deck-matrix.json'), `${JSON.stringify(artifact, null, 2)}\n`);
    writeFileSync(join(out, 'deck-matrix.md'), toMarkdown(artifact));
    const status = milestoneStatus(rows);
    log.log(`perf.baseline: ${comparison.evidence ?? comparison.reason}`);
    for (const [name, state] of Object.entries(status)) {
      log.log(
        `${name}: ${state.ready ? 'ready' : 'not ready'} (${state.open.length} of ${state.rows} rows open)`,
      );
    }
    const failed = rows.filter((row) => row.status === 'fail').map(rowKey);
    if (failed.length > 0) log.error(`failed rows: ${failed.join(', ')}`);
    let code = failed.length > 0 ? 1 : 0;
    if (options.require && !status[options.require].ready) code = 1;
    if (options['update-baseline']) {
      const unmeasured = BASELINE_METRICS.filter((name) => !(metrics[name] > 0));
      if (suite.status !== 0 || unmeasured.length > 0) {
        const why =
          suite.status !== 0 ? 'the suite failed' : `not measured: ${unmeasured.join(', ')}`;
        log.error(`baseline not updated: ${why}`);
        code = 1;
      } else {
        mkdirSync(join(root, 'docs/artifacts'), { recursive: true });
        writeFileSync(baselinePath, `${JSON.stringify({ machine, metrics }, null, 2)}\n`);
        log.log(`baseline written to ${BASELINE}; commit it to make it count`);
      }
    }
    return code;
  } finally {
    rmSync(rowsDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
