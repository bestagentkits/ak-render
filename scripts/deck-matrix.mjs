#!/usr/bin/env node
// Run the full deck matrix and write its artifact. Rows come only from what the
// browser specs recorded in this run, and from signed manual runs.
//
// Usage: node scripts/deck-matrix.mjs [--out <dir>] [--require <P1|P2|P3>] [--update-baseline]
// Exit 1 when a row fails or the required milestone is not ready, 2 for bad arguments.
// An automated row that is blocked, such as one that needs a missing LibreOffice,
// also exits 1; only the speed baseline may stay blocked.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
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
  GENERATED,
  METRICS,
  MILESTONES,
  measuredMetric,
  milestoneStatus,
  rowKey,
  SCHEMA,
  SCREENSHOT_DIR,
  strayRun,
  toMarkdown,
} from './deck-matrix-rules.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const SPECS = ['tests/browser/deck-matrix.spec.ts', 'tests/browser/deck-matrix-full.spec.ts'];
const BASELINE = 'docs/artifacts/deck-matrix.baseline.json';
/** Where the generated decks go unless --out names another directory. */
const DEFAULT_FILES = 'deck-matrix-out';

export const machineKind = () =>
  `${process.platform} ${process.arch}, ${cpus()[0]?.model ?? 'unknown CPU'}, ${cpus().length} CPUs`;

const MANUAL_DOC = 'docs/deck-manual-runs.md';

/** The signed runs: the `yaml deck-manual-runs` blocks of the manual-runs doc. */
export function signedRuns(markdown) {
  const blocks = markdown.matchAll(/^```yaml deck-manual-runs\r?\n([\s\S]*?)^```/gm);
  return [...blocks].flatMap((block, index) => {
    const where = `${MANUAL_DOC}, signed runs block ${index + 1}`;
    const advice = 'put the entries in place of the [] line, or leave the block empty';
    let value;
    try {
      value = parse(block[1]) ?? [];
    } catch (error) {
      throw new Error(`${where} is not valid YAML (${error.message.split('\n')[0]}); ${advice}`);
    }
    if (!Array.isArray(value)) throw new Error(`${where} is not a list of entries; ${advice}`);
    return value;
  });
}

const statOf = (path) => lstatSync(path, { throwIfNoEntry: false });

/** A path this script writes: absent, or an ordinary file. */
function ownFile(path) {
  const stat = statOf(path);
  if (stat && !stat.isFile()) {
    throw new Error(
      `${path} is a link or not a file, so it is left alone; remove it or change --out`,
    );
  }
  return stat !== undefined;
}

/**
 * Remove the decks an earlier run left, by their exact names. Nothing else in
 * the directory is touched, and nothing is removed when one target is refused.
 */
function removeGenerated(filesDir) {
  const stat = statOf(filesDir);
  if (!stat) return;
  if (!stat.isDirectory()) {
    throw new Error(`${filesDir} is a link or not a directory; remove it or change --out`);
  }
  const present = Object.values(GENERATED)
    .flat()
    .map((name) => join(filesDir, name))
    .filter(ownFile);
  for (const path of present) unlinkSync(path);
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

const gitIn =
  (root) =>
  (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();

/** The baseline as committed. One that is only in the working tree never counts. */
function committedBaseline(root) {
  const git = gitIn(root);
  let listed;
  try {
    listed = git('ls-tree', '--name-only', 'HEAD', '--', BASELINE);
  } catch {
    return undefined; // No repository or no commit.
  }
  // A damaged baseline must not read as "no baseline", so a parse error surfaces.
  return listed ? JSON.parse(git('show', `HEAD:./${BASELINE}`)) : undefined;
}

/** The commit a run measures, and the paths that differ from it. */
function commit(root) {
  const git = gitIn(root);
  try {
    // What this script writes is not a source change; an edited baseline is.
    // Ignored files are left out by git itself.
    const own = [
      ':!docs/artifacts/deck-matrix.json',
      ':!docs/artifacts/deck-matrix.md',
      `:!${DEFAULT_FILES}`,
    ];
    const status = git('status', '--porcelain', '--untracked-files=all', '--', '.', ...own);
    const changed = status.split('\n').filter(Boolean);
    const head = git('rev-parse', 'HEAD');
    return { id: `${head}${changed.length > 0 ? '-dirty' : ''}`, changed };
  } catch {
    return { id: 'unknown', changed: [] };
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
  const targets = [join(out, 'deck-matrix.json'), join(out, 'deck-matrix.md')];
  const doc = join(root, MANUAL_DOC);
  let runs;
  let baseline;
  try {
    // Everything that can stop the run is read before the suite starts.
    runs = existsSync(doc) ? signedRuns(readFileSync(doc, 'utf8')) : [];
    const stray = strayRun(runs);
    if (stray) throw new Error(`${MANUAL_DOC}: ${stray}`);
    for (const target of [...targets, baselinePath]) ownFile(target);
    baseline = committedBaseline(root);
    removeGenerated(filesDir);
  } catch (error) {
    log.error(`deck matrix: ${error.message}`);
    return 2;
  }
  const machine = machineKind();
  const rowsDir = mkdtempSync(join(tmpdir(), 'deck-matrix-'));
  try {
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
    const rows = buildRows(records, {
      runs,
      files,
      readImage: imageReader(root),
    });
    const measured = commit(root);
    const artifact = { schema: SCHEMA, commit: measured.id, machine, files, rows, metrics };
    mkdirSync(out, { recursive: true });
    writeFileSync(targets[0], `${JSON.stringify(artifact, null, 2)}\n`);
    writeFileSync(targets[1], toMarkdown(artifact));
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
    // A check that recorded nothing is not a pass. Only the baseline may wait.
    const unproven = rows
      .filter((row) => row.status === 'blocked' && row.id !== 'perf.baseline')
      .map(rowKey);
    if (unproven.length > 0) {
      log.error(`blocked rows: ${unproven.join(', ')}`);
      code = 1;
    }
    if (options.require && !status[options.require].ready) code = 1;
    if (options.require && measured.id === 'unknown') {
      log.error('--require needs a committed tree: no commit can be read here');
      code = 1;
    } else if (options.require && measured.changed.length > 0) {
      // Each line is git's short status: two state letters and the path.
      const paths = measured.changed.map((line) => `  ${line.trim()}`).join('\n');
      log.error(
        `--require needs a committed tree. Commit or remove these uncommitted paths, then run again:\n${paths}`,
      );
      code = 1;
    }
    if (options['update-baseline']) {
      const unmeasured = BASELINE_METRICS.filter((name) => !measuredMetric(name, metrics[name]));
      // A maintainer can replace a regressed baseline. Every other check
      // must have passed or still be waiting for manual sign-off.
      const incomplete = [...unproven, ...failed.filter((key) => key !== 'perf.baseline')];
      let why;
      if (suite.status !== 0) why = 'the suite failed';
      else if (incomplete.length > 0) why = `checks did not pass: ${incomplete.join(', ')}`;
      else if (unmeasured.length > 0) why = `not measured: ${unmeasured.join(', ')}`;
      if (why) {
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
