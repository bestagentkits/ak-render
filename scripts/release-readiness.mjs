#!/usr/bin/env node
/**
 * Release readiness: does a deployed Worker serve the tool contract this
 * source would ship, and do the shipped plugin manifests agree with it?
 *
 *   pnpm release:readiness                                  production, this commit
 *   pnpm release:readiness --no-documents                   intentionally disabled deployment
 *   pnpm release:readiness --base-url https://… --expect-build <sha>
 *   pnpm release:readiness --fixture live.json --source-sha <sha>   offline
 *   … --json                                                the report as JSON
 *
 * It regenerates the capability manifest from source (failing when the
 * committed `schema/mcp-capabilities.json` is stale), then reads
 * `GET /v1/version` and `GET /v1/capabilities` from the endpoint. Read-only:
 * it sends GET requests without credentials, so it needs no secret and changes
 * nothing. When the live build is not in this clone, it asks the public GitHub
 * compare API (also an unauthenticated GET) whether the build is an ancestor
 * of the source, so a build from another branch reads as diverged rather than
 * lagging. `--fixture` replaces both reads with a JSON file
 * `{ "version": {…}, "capabilities": {…} | null }` and stays offline.
 *
 * Exit 0 when every difference is explained (findings `info` or `allowed`),
 * 1 on unexplained drift, 2 on a usage error. See apps/cloud/README.md.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { buildCapabilityManifest, formatManifest, MANIFEST_PATH } from './capability-manifest.mjs';
import { compareReadiness, formatReport } from './release-readiness-lib.mjs';

const DEFAULT_BASE_URL = 'https://render.agentkit.best';
const TIMEOUT_MS = 15_000;

function usage(message) {
  console.error(`release-readiness: ${message}`);
  process.exit(2);
}

let options;
try {
  ({ values: options } = parseArgs({
    options: {
      'base-url': { type: 'string', default: DEFAULT_BASE_URL },
      'expect-build': { type: 'string', default: '' },
      'source-sha': { type: 'string' },
      'no-documents': { type: 'boolean', default: false },
      fixture: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  }));
} catch (error) {
  usage(error.message);
}

const baseUrl = options['base-url'].replace(/\/+$/u, '');
try {
  const url = new URL(baseUrl);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error();
} catch {
  usage(`--base-url must be an https URL, got ${baseUrl}`);
}

function git(args) {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
}

const sourceSha =
  options['source-sha'] || process.env.GITHUB_SHA || git(['rev-parse', 'HEAD']) || 'unknown';

/** GET one JSON document; `undefined` with the reason on any failure. */
async function getJson(path, origin = baseUrl) {
  try {
    const response = await fetch(`${origin}${path}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return { error: `HTTP ${response.status}` };
    return { body: await response.json() };
  } catch (error) {
    return { error: error.message };
  }
}

async function liveAnswers() {
  if (options.fixture !== undefined) {
    const fixture = JSON.parse(readFileSync(options.fixture, 'utf8'));
    return { version: fixture.version, capabilities: fixture.capabilities ?? undefined };
  }
  const [version, capabilities] = await Promise.all([
    getJson('/v1/version'),
    getJson('/v1/capabilities'),
  ]);
  return { version: version.body, capabilities: capabilities.body, error: version.error };
}

const GITHUB_REPOSITORY = process.env.GITHUB_REPOSITORY || 'bestagentkits/ak-render';

/**
 * Is `build` an ancestor of `source`, and by how many commits does it lag?
 * Local git answers when both commits are in this clone; a shallow checkout
 * (the deploy workflow's) falls back to the public GitHub compare API, a GET
 * without credentials. A fixture run stays offline. Unknown leaves both out.
 */
async function buildAncestry(build, source) {
  if (typeof build !== 'string' || !/^[0-9a-f]{7,40}$/iu.test(build)) return {};
  if (!/^[0-9a-f]{7,40}$/iu.test(source)) return {};
  const known = (sha) => git(['cat-file', '-e', `${sha}^{commit}`]) !== undefined;
  if (known(build) && known(source)) {
    const isAncestor = (() => {
      try {
        execFileSync('git', ['merge-base', '--is-ancestor', build, source], { stdio: 'ignore' });
        return true;
      } catch (error) {
        return error.status === 1 ? false : undefined;
      }
    })();
    if (isAncestor !== true) return isAncestor === false ? { ancestor: false } : {};
    const counted = git(['rev-list', '--count', `${build}..${source}`]);
    return { ancestor: true, ...(counted === undefined ? {} : { behind: Number(counted) }) };
  }
  if (options.fixture !== undefined) return {};
  const compared = await getJson(
    `/repos/${GITHUB_REPOSITORY}/compare/${build}...${source}`,
    'https://api.github.com',
  );
  const status = compared.body?.status;
  if (status === 'ahead' || status === 'identical') {
    return { ancestor: true, behind: compared.body.ahead_by };
  }
  if (status === 'behind' || status === 'diverged') return { ancestor: false };
  return {};
}

const manifest = await buildCapabilityManifest();
const live = await liveAnswers();

const report = compareReadiness({
  manifest,
  sourceSha,
  documents: !options['no-documents'],
  expectBuild: options['expect-build'],
  baseUrl,
  live,
  ...(sourceSha === 'unknown' ? {} : await buildAncestry(live.version?.build, sourceSha)),
});

let committed = '';
try {
  committed = readFileSync(MANIFEST_PATH, 'utf8');
} catch {}
if (committed !== formatManifest(manifest)) {
  report.findings.unshift({
    level: 'error',
    code: 'manifest-stale',
    message: 'schema/mcp-capabilities.json differs from source; run "pnpm capabilities:generate"',
  });
  report.ok = false;
}

process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
process.exit(report.ok ? 0 : 1);
