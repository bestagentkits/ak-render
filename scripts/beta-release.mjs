#!/usr/bin/env node
/**
 * Plan (and optionally apply) the beta release for the current `dev` commit.
 *
 *   node scripts/beta-release.mjs [--notes <file>] [--apply] [--github-output] [--registry]
 *
 * Prints the plan as JSON. `--notes` writes the release notes, `--apply` sets
 * the beta version in package.json and src/version.ts of this checkout only
 * (nothing is committed), and `--github-output` appends `version` and `tag` to
 * `$GITHUB_OUTPUT` (with `reused=true` when HEAD already has a beta).
 * `--registry` also counts the versions already on npm, and reuses a recent beta
 * whose `gitHead` on npm is HEAD. Needs the full history and every tag (`fetch-depth: 0`).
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
  // Merge commits (main back-merges) carry no conventional type and only add noise.
  return git('log', '--no-merges', `--format=%H${US}%s${US}%b${RS}`, range)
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

const { name, version: packageVersion } = JSON.parse(readFileSync('package.json', 'utf8'));
const head = git('rev-parse', 'HEAD').trim();
const tags = git('tag', '--list', 'v*').split('\n').filter(Boolean);
const npmView = (spec, field) => {
  const out = execFileSync('npm', ['view', spec, field, '--json'], { encoding: 'utf8' }).trim();
  return out === '' ? undefined : JSON.parse(out);
};

// A beta already cut from this commit is reused rather than numbered again, so
// re-running the job (after a failed tag or release step, or after a successful
// run) finishes that beta instead of publishing a second one.
const betaNumber = (version) => Number(version.split('-beta.')[1]);
const highestBeta = (versions) =>
  versions.reduce((a, b) => (a === undefined || betaNumber(b) > betaNumber(a) ? b : a), undefined);

let existing = highestBeta(
  git('tag', '--points-at', 'HEAD', '--list', 'v*-beta.*')
    .split('\n')
    .filter(Boolean)
    .map((tag) => tag.replace(/^v/, ''))
    .filter((version) => Number.isInteger(betaNumber(version))),
);
if (flag('--registry')) {
  const published = [npmView(name, 'versions') ?? []].flat();
  for (const version of published) tags.push(`v${version}`);
  if (!existing) {
    // A beta that reached npm but never got its tag: match it by the commit npm
    // recorded. Only the most recent betas are checked, newest first.
    const betas = published
      .filter((version) => /-beta\.\d+$/.test(version))
      .slice(-10)
      .reverse();
    for (const version of betas) {
      if (npmView(`${name}@${version}`, 'gitHead') === head) {
        existing = version;
        break;
      }
    }
  }
}

const stableProbe = planBeta({ packageVersion, tags, commits: [] }).stable;
const plan = existing
  ? reusePlan(existing, stableProbe)
  : planBeta({ packageVersion, tags, commits: commitsSince(stableProbe) });

function reusePlan(version, stable) {
  const [target, number] = version.split('-beta.');
  const previous = Number(number) - 1;
  return {
    version,
    tag: `v${version}`,
    target,
    number: Number(number),
    previousBeta: previous > 0 ? `v${target}-beta.${previous}` : null,
    stable,
    reused: true,
  };
}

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
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `version=${plan.version}\ntag=${plan.tag}\nreused=${plan.reused === true}\n`,
  );
}

console.log(JSON.stringify({ ...plan, notesSince: since }, null, 2));
