#!/usr/bin/env node
/**
 * Generate the MCP capability manifest from the tool registries.
 *
 *   node scripts/capability-manifest.mjs           write schema/mcp-capabilities.json
 *   node scripts/capability-manifest.mjs --check   fail when the committed file is stale
 *
 * The manifest is generated, never hand-edited. Its two surfaces come from the
 * arrays the servers answer `tools/list` from: `LOCAL_TOOLS` (stdio) and the
 * Worker's `REMOTE_TOOLS` (hosted `/mcp`), its flagged `remoteDocuments`
 * variant, plus the skills each serves and the MCP App view stdio ships behind
 * its flag, hashed by the same
 * `surfaceCapabilities` the Worker runs for `GET /v1/version`. Its clients come
 * from the shipped plugin manifests and `packaging/client-tool-policy.json`,
 * which names the surface each client reaches and any tool it hides on
 * purpose. `scripts/release-readiness.mjs` compares it with a live deploy.
 *
 * The Worker sources are TypeScript outside `dist/`, so they are bundled with
 * the pinned esbuild into `node_modules/.cache/` (dependencies stay external)
 * and imported from there; nothing needs `pnpm build` first.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { reviewedToolNames } from './build-chatgpt-plugin.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
export const MANIFEST_PATH = join(repoRoot, 'schema/mcp-capabilities.json');
const POLICY_PATH = join(repoRoot, 'packaging/client-tool-policy.json');
const PACKAGE_PIN = '@bestagentkits/render@';

const ENTRY = `
export { LOCAL_TOOLS } from './src/mcp/mcp-local-tools.ts';
export { REMOTE_DOCUMENT_TOOLS, REMOTE_TOOLS } from './apps/cloud/src/remote-mcp-endpoint.ts';
export { CAPABILITY_MANIFEST_VERSION, surfaceCapabilities } from './src/mcp/capability-manifest.ts';
export { SUPPORTED_VERSIONS } from './src/mcp/mcp-protocol.ts';
export { REMOTE_SKILLS, SERVED_SKILLS } from './src/mcp/skills/skill-methods.ts';
export { VIEW_CAPABILITY } from './src/mcp/apps/mcp-app-view.ts';
export { PACKAGE_NAME, VERSION } from './src/version.ts';
`;

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** The registries, bundled from source and imported. */
async function loadSources() {
  const bundled = await build({
    stdin: {
      contents: ENTRY,
      resolveDir: repoRoot,
      sourcefile: 'capability-entry.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    packages: 'external',
    write: false,
    logLevel: 'silent',
  });
  const code = bundled.outputFiles[0].text;
  const dir = join(repoRoot, 'node_modules/.cache/ak-render-capabilities');
  mkdirSync(dir, { recursive: true });
  const file = join(
    dir,
    `entry-${createHash('sha256').update(code).digest('hex').slice(0, 16)}.mjs`,
  );
  if (!existsSync(file)) writeFileSync(file, code, 'utf8');
  return import(pathToFileURL(file).href);
}

function serverOf(manifestPath) {
  const servers = readJson(join(repoRoot, manifestPath)).mcpServers ?? {};
  const server = servers['ak-render'];
  if (server === undefined) throw new Error(`${manifestPath} declares no "ak-render" MCP server`);
  return server;
}

/** One client: the surface it reaches, the tools it exposes and where it comes from. */
function clientEntry(id, policy, surfaces, sourceVersion) {
  const surface = surfaces[policy.surface];
  if (surface === undefined) throw new Error(`client ${id}: unknown surface "${policy.surface}"`);
  const names = surface.tools.map((tool) => tool.name);
  const hidden = policy.hidden ?? [];
  for (const entry of hidden) {
    if (!names.includes(entry.tool))
      throw new Error(`client ${id} hides unknown tool ${entry.tool}`);
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      throw new Error(`client ${id} hides ${entry.tool} without a reason`);
    }
  }
  const hiddenNames = new Set(hidden.map((entry) => entry.tool));
  const tools = names.filter((name) => !hiddenNames.has(name));
  const server = serverOf(policy.manifest);
  const entry = { manifest: policy.manifest, surface: policy.surface };
  if (policy.surface === 'remote') {
    if (typeof server.url !== 'string') throw new Error(`client ${id}: remote server has no url`);
    entry.endpoint = server.url;
    const reviewed = existsSync(join(repoRoot, dirname(policy.manifest), 'plugin.json'))
      ? reviewedToolNames({ dir: join(repoRoot, dirname(policy.manifest)) })
      : [];
    const unavailable = reviewed.filter((name) => !tools.includes(name));
    if (unavailable.length > 0) {
      throw new Error(`client ${id}: review cases name tools it does not expose: ${unavailable}`);
    }
    if (reviewed.length > 0) entry.reviewedTools = [...reviewed].sort();
  } else {
    const pin = (server.args ?? []).find((arg) => arg.startsWith(PACKAGE_PIN));
    if (pin === undefined) throw new Error(`client ${id}: no ${PACKAGE_PIN}<version> pin`);
    entry.package = pin;
    entry.pinMatchesSource = pin === `${PACKAGE_PIN}${sourceVersion}`;
  }
  return { ...entry, hidden, tools };
}

/** The whole manifest, deterministic for a given source tree. */
export async function buildCapabilityManifest() {
  const sources = await loadSources();
  const surfaces = {
    stdio: await sources.surfaceCapabilities(
      sources.LOCAL_TOOLS,
      sources.SUPPORTED_VERSIONS,
      sources.SERVED_SKILLS,
      // The stdio server ships the experimental MCP App view behind its flag.
      [sources.VIEW_CAPABILITY],
    ),
    remote: await sources.surfaceCapabilities(
      sources.REMOTE_TOOLS,
      sources.SUPPORTED_VERSIONS,
      sources.REMOTE_SKILLS,
    ),
    // The hosted surface where DOCUMENTS_ENABLED=1: no client
    // policy names it, and production serves `remote`.
    remoteDocuments: await sources.surfaceCapabilities(
      [...sources.REMOTE_TOOLS, ...sources.REMOTE_DOCUMENT_TOOLS],
      sources.SUPPORTED_VERSIONS,
      sources.REMOTE_SKILLS,
    ),
  };
  const policy = readJson(POLICY_PATH).clients;
  const clients = Object.fromEntries(
    Object.keys(policy)
      .sort()
      .map((id) => [id, clientEntry(id, policy[id], surfaces, sources.VERSION)]),
  );
  return {
    manifestVersion: sources.CAPABILITY_MANIFEST_VERSION,
    package: { name: sources.PACKAGE_NAME, version: sources.VERSION },
    surfaces,
    clients,
  };
}

export const formatManifest = (manifest) => `${JSON.stringify(manifest, null, 2)}\n`;

async function main() {
  const generated = formatManifest(await buildCapabilityManifest());
  const shown = relative(repoRoot, MANIFEST_PATH);
  if (process.argv.includes('--check')) {
    if (!existsSync(MANIFEST_PATH) || readFileSync(MANIFEST_PATH, 'utf8') !== generated) {
      console.error(`capability-manifest: ${shown} is stale; run "pnpm capabilities:generate"`);
      process.exit(1);
    }
    console.log(`capability-manifest: ${shown} is up to date`);
    return;
  }
  writeFileSync(MANIFEST_PATH, generated, 'utf8');
  console.log(`capability-manifest: wrote ${shown}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
