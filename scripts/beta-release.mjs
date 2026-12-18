#!/usr/bin/env node
/**
 * Plan (and optionally apply) the beta release for the current `dev` commit.
 *
 *   node scripts/beta-release.mjs [--notes <file>] [--apply] [--github-output] [--registry]
 *
 * Prints the plan as JSON. `--notes` writes the release notes, `--apply` sets
 * the beta version in package.json and src/version.ts of this checkout only
 * (nothing is committed), and `--github-output` appends `version` and `tag` to
 * `$GITHUB_OUTPUT`. `--registry` also counts the versions already on npm, so a
 * beta that was published but never tagged is not numbered again. Needs the full history and every tag (`fetch-depth: 0`).
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { planBeta, releaseNotes } from './beta-release-lib.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? null : args[index + 1];
};

const git = (...argv) => execFileSync('git', argv, { encoding: 'utf8' });

const RS = '\x1e';
const US = '\x1f';
function commitsSince(ref) {
  const range = ref ? `${ref}..HEAD` : 'HEAD';
  return git('log', `--format=%H${US}%s${US}%b${RS}`, range)
    .split(RS)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, subject, body = ''] = entry.split(US);
      return { sha, subject, body };
    });
}

const isAncestor = (ref) => {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ref, 'HEAD'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
const tags = git('tag', '--list', 'v*').split('\n').filter(Boolean);
if (flag('--registry')) {
  const name = JSON.parse(readFileSync('package.json', 'utf8')).name;
  const published = JSON.parse(
    execFileSync('npm', ['view', name, 'versions', '--json'], { encoding: 'utf8' }),
  );
  for (const version of [published].flat()) tags.push(`v${version}`);
}
const stableProbe = planBeta({ packageVersion, tags, commits: [] }).stable;
const plan = planBeta({ packageVersion, tags, commits: commitsSince(stableProbe) });

// Notes cover what changed since the previous beta of this version when it is
// on this line of history, otherwise since the latest stable release.
const since = plan.previousBeta && isAncestor(plan.previousBeta) ? plan.previousBeta : plan.stable;
const notesPath = value('--notes');
if (notesPath) {
  writeFileSync(
    notesPath,
    releaseNotes({ version: plan.version, since, commits: commitsSince(since) }),
  );
}

if (flag('--apply')) {
  const pkg = readFileSync('package.json', 'utf8');
  writeFileSync('package.json', pkg.replace(/"version": "[^"]+"/, `"version": "${plan.version}"`));
  const source = readFileSync('src/version.ts', 'utf8');
  writeFileSync(
    'src/version.ts',
    source.replace(/VERSION = '[^']+'/, `VERSION = '${plan.version}'`),
  );
}

if (flag('--github-output') && process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `version=${plan.version}\ntag=${plan.tag}\n`);
}

console.log(JSON.stringify({ ...plan, notesSince: since }, null, 2));
