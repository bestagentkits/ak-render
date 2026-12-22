#!/usr/bin/env node
// Decide which CI lanes a change needs (its blast radius). Lint, typecheck and
// unit tests always run; this only gates the expensive lanes. It fails open: an
// unreadable diff, a push to a protected branch or any path not on a known-safe
// list runs every lane.
//
// Usage: node scripts/ci-scope.mjs [--base <ref>] [--files <path>...]
// Prints `lane=true|false` lines, and appends them to $GITHUB_OUTPUT when set.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

// Paths no browser, package or cross-platform check reads. docs/artifacts holds
// browser baselines, so it is not safe for the browser lane.
const DOCS = [/\.md$/, /^docs\/(?!artifacts\/)/, /^plans\//, /^LICENSE$/, /^llms\.txt$/];
const NON_CI_WORKFLOWS = [/^\.github\/(?!workflows\/ci\.yml$)/];
const CLOUD = [/^apps\/cloud\//];
// Spikes: neither the Chromium suite nor the packed tarball reads them. Unit
// tests import them, so they stay unsafe for the macOS and Windows unit runs.
const EXPERIMENTS = [/^experiments\//];

export const LANES = {
  // Chromium suite: imports src, fixtures and docs/artifacts baselines.
  browser: [...DOCS, ...NON_CI_WORKFLOWS, ...CLOUD, ...EXPERIMENTS, /^tests\/unit\//],
  // macOS and Windows unit runs: path and line-ending bugs live in src/scripts.
  crossPlatform: [...DOCS, ...NON_CI_WORKFLOWS, /^tests\/browser\//],
  // Pack, install and clean-install smoke.
  package: [...DOCS, ...NON_CI_WORKFLOWS, ...CLOUD, ...EXPERIMENTS, /^tests\//],
};

// Opt-in lanes run only when a changed path matches. `compilePerf` compares
// the compile path of base and head (informational, never blocking). Compile
// reaches most of src/ (blocks, theme, motion, diagram, icons, registry,
// assets and the root modules), so it runs for all of src/ except the parts
// compile never imports: the MCP and CLI front ends, the browser audit and
// export, and social cards. Plus the benchmark itself.
export const OPT_IN_LANES = {
  compilePerf: [
    /^src\/(?!(mcp|audit|export|social)\/|cli\.ts$|mcp-server\.ts$)/,
    /^benchmarks\/stage-profile\//,
  ],
  // The deck matrix: the deck model and outputs, its decks and its own code.
  deckMatrix: [
    /^src\/(deck\/|cli-deck)/,
    /^fixtures\/decks\//,
    /^scripts\/deck-matrix/,
    /^tests\/(unit|browser)\/deck-matrix/,
  ],
};

/** Opt-in lanes a change needs; an unknown diff (no files) runs them all. */
export function optInScope(files) {
  const out = {};
  for (const [lane, triggers] of Object.entries(OPT_IN_LANES)) {
    out[lane] = files.length === 0 || files.some((f) => triggers.some((re) => re.test(f)));
  }
  return out;
}

export function scope(files) {
  const out = {};
  for (const [lane, safe] of Object.entries(LANES)) {
    out[lane] = files.length === 0 || files.some((f) => !safe.some((re) => re.test(f)));
  }
  return out;
}

function changedFiles(base) {
  const diff = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' });
  return diff.split('\n').filter(Boolean);
}

function main() {
  const args = process.argv.slice(2);
  const all = () =>
    Object.fromEntries([...Object.keys(LANES), ...Object.keys(OPT_IN_LANES)].map((k) => [k, true]));
  const both = (files) => ({ ...scope(files), ...optInScope(files) });
  let result;
  let reason;
  const filesAt = args.indexOf('--files');
  const baseAt = args.indexOf('--base');
  if (filesAt >= 0) {
    result = both(args.slice(filesAt + 1));
    reason = 'explicit files';
  } else if (baseAt < 0 || !args[baseAt + 1]) {
    result = all();
    reason = 'no base ref (push): full run';
  } else {
    try {
      const files = changedFiles(args[baseAt + 1]);
      result = both(files);
      reason = `${files.length} changed files`;
    } catch (error) {
      result = all();
      reason = `diff failed, running everything: ${error.message.split('\n')[0]}`;
    }
  }
  const lines = Object.entries(result).map(([k, v]) => `${k}=${v}`);
  console.log(`ci-scope: ${reason}`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
}

if (process.argv[1]?.endsWith('ci-scope.mjs')) main();
