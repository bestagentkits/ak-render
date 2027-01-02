#!/usr/bin/env node
// Splits the `chromium` browser specs into shards of about equal run time.
// Playwright's own --shard cuts by test count in file order, which leaves one
// CI shard running far longer than the rest. Every spec file lands in exactly
// one shard; a file with no recorded time gets a default weight.
//
// Usage: node scripts/browser-shard.mjs --shard 2/6
//          prints one file filter per line for `playwright test`
//        node scripts/browser-shard.mjs --record <results.json>...
//          rewrites the weights from Playwright JSON reports of every shard
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const SPECS = join(ROOT, 'tests', 'browser');
const WEIGHTS = join(SPECS, 'shard-weights.json');
export const DEFAULT_SECONDS = 20;
// What Playwright collects by default.
const TEST_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;

/** Spec files under tests/browser, as paths relative to it. */
export function specFiles(dir = SPECS) {
  return readdirSync(dir, { recursive: true })
    .map((name) => String(name).replaceAll('\\', '/'))
    .filter((name) => TEST_FILE.test(name))
    .sort();
}

/** Longest file first, each into the shard that is lightest so far. */
export function plan(files, weights, total) {
  const shards = Array.from({ length: total }, () => ({ seconds: 0, files: [] }));
  const weight = (file) => weights[file] ?? DEFAULT_SECONDS;
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
    const lightest = shards.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    lightest.files.push(file);
    lightest.seconds += weight(file);
  }
  return shards;
}

/** A filter that matches this file and no other (Playwright reads it as a regex). */
export function filterFor(file) {
  return `/tests/browser/${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
}

function record(reports) {
  const seconds = {};
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const last = test.results?.at(-1);
        if (test.projectName !== 'chromium' || !last) continue;
        const file = relative(SPECS, join(SPECS, spec.file)).replaceAll('\\', '/');
        seconds[file] = (seconds[file] ?? 0) + last.duration / 1000;
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const report of reports) {
    for (const suite of JSON.parse(readFileSync(report, 'utf8')).suites ?? []) walk(suite);
  }
  const rounded = Object.fromEntries(
    Object.keys(seconds)
      .sort()
      .map((file) => [file, Math.round(seconds[file])]),
  );
  writeFileSync(WEIGHTS, `${JSON.stringify(rounded, null, 2)}\n`);
  console.log(`recorded ${Object.keys(rounded).length} files`);
}

function main(args) {
  if (args[0] === '--record' && args.length > 1) return record(args.slice(1));
  const match = args[0] === '--shard' ? /^(\d+)\/(\d+)$/.exec(args[1] ?? '') : null;
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || index < 1 || index > total) {
    console.error('usage: browser-shard.mjs --shard <i>/<n> | --record <results.json>...');
    process.exit(2);
  }
  const weights = JSON.parse(readFileSync(WEIGHTS, 'utf8'));
  const shard = plan(specFiles(), weights, total)[index - 1];
  // An empty filter would run the whole suite.
  if (shard.files.length === 0) {
    console.error(`shard ${index}/${total} has no files`);
    process.exit(2);
  }
  console.error(
    `shard ${index}/${total}: ${shard.files.length} files, ~${shard.seconds}s of tests`,
  );
  console.log(shard.files.map(filterFor).join('\n'));
}

if (process.argv[1]?.endsWith('browser-shard.mjs')) main(process.argv.slice(2));
