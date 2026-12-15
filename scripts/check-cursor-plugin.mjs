#!/usr/bin/env node
/**
 * The Cursor Marketplace package, which the same listing also offers to Grok
 * Bot: a plugin folder whose `mcp.json` points at the hosted remote MCP server,
 * so a user needs no Node or npm.
 *
 *   node scripts/check-cursor-plugin.mjs   check the folder and the marketplace entry
 *
 * The marketplace installs from a public Git repository: it reads the root
 * `.cursor-plugin/marketplace.json`, follows the entry's `source` to
 * `plugins/ak-render-cursor/`, and reads `.cursor-plugin/plugin.json` there.
 * Nothing is zipped or uploaded, so this script only checks.
 *
 * The rules are the published plugin reference and the review checklist of the
 * marketplace, plus the fields real listings in cursor/plugins use
 * (docs/cursor-plugin.md lists the sources and their dates; each field list
 * below names its source): known fields and shapes only, `metadata.pluginRoot`
 * applied to the entry's `source`, a kebab-case name, relative paths
 * without `..`, a committed square logo, a README, skills with `name` and
 * `description` frontmatter, every `${VAR}` declared, plus this repository's
 * own rules: the package version, one Streamable HTTP server over HTTPS with no
 * headers and no static OAuth client (the client registers itself), and no
 * credential-shaped text anywhere in the folder. Malformed input (invalid JSON,
 * a non-object where an object belongs) is reported as a problem, never thrown.
 */

import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pngSize } from './build-chatgpt-plugin.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
export const PLUGIN_DIR = join(repoRoot, 'plugins/ak-render-cursor');
export const MARKETPLACE_PATH = join(repoRoot, '.cursor-plugin/marketplace.json');
export const REMOTE_ENDPOINT = 'https://render.agentkit.best/mcp';

// Kebab-case with periods, starting and ending alphanumeric (the reference's rule).
const NAME = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u;
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/u;

/**
 * Top-level `.cursor-plugin/plugin.json` fields. REFERENCE_PLUGIN_FIELDS are
 * the ones the plugin reference lists
 * (https://docs.grok.com/build/agents-window/reference/plugins);
 * OBSERVED_PLUGIN_FIELDS are not in the reference but every hosted-service
 * listing in https://github.com/cursor/plugins (`third_party/*`) uses them, so
 * the marketplace accepts them.
 */
const REFERENCE_PLUGIN_FIELDS = [
  'name',
  'description',
  'version',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'logo',
  'rules',
  'agents',
  'skills',
  'commands',
  'hooks',
  'mcpServers',
  'variables',
];
const OBSERVED_PLUGIN_FIELDS = ['displayName', 'category', 'tags', 'minClientVersions'];
const PLUGIN_FIELDS = new Set([...REFERENCE_PLUGIN_FIELDS, ...OBSERVED_PLUGIN_FIELDS]);
// marketplace.json top level and `metadata`, as the reference lists them.
const MARKETPLACE_FIELDS = new Set(['name', 'owner', 'metadata', 'plugins']);
const METADATA_FIELDS = new Set(['description', 'version', 'pluginRoot']);
/**
 * Marketplace entry fields: the reference's list, plus `minClientVersions`,
 * which entries of the cursor/plugins `.cursor-plugin/marketplace.json` carry
 * (keys such as `cursor` and `grokbot`) though the reference does not list it.
 */
const ENTRY_FIELDS = new Set([
  'name',
  'source',
  'description',
  'version',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'logo',
  'category',
  'tags',
  'skills',
  'rules',
  'agents',
  'commands',
  'hooks',
  'mcpServers',
  'variables',
  'minClientVersions',
]);
const PATH_FIELDS = ['commands', 'agents', 'skills', 'rules', 'hooks', 'mcpServers', 'logo'];

const LIMITS = {
  marketplaceBytes: 10 * 1024 * 1024,
  fileBytes: 256 * 1024,
  logoBytes: 1024 * 1024,
  logoMin: 128,
  logoMax: 2048,
  files: 64,
};
const ALLOWED_FILES = /(?:\.md|\.json|\.png|\.svg|^LICENSE)$/u;
// Credential shapes that must never ship in a public package.
export const SECRET_PATTERNS = [
  /ck_live_[A-Za-z0-9]/u,
  /ak_cli_[A-Za-z0-9]/u,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/u,
  /client_?secret/iu,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  // GitHub tokens: classic and OAuth/app/refresh prefixes, fine-grained PATs.
  /\bgh[pousr]_[A-Za-z0-9]{20,}/u,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/u,
  // OpenAI-style and other `sk-` / `sk-proj-` secret keys.
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/u,
  // AWS access key ids.
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/u,
  // A JWT: base64url JSON header and payload, then a signature.
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/u,
  // Slack tokens.
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/u,
];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Parsed JSON, or undefined after reporting why the file cannot be read as an object. */
function readJson(path, shown, fail) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(`${shown} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!isObject(value)) {
    fail(`${shown} must hold a JSON object`);
    return;
  }
  return value;
}

function isHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

/** A package-relative path: no scheme, not absolute, no `..` segment. */
function isRelativePath(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  if (/^[a-z][a-z0-9+.-]*:/iu.test(value) || value.startsWith('/') || value.startsWith('\\')) {
    return false;
  }
  return !value.split(/[\\/]/u).includes('..');
}

const isStringArray = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

function checkMinClientVersions(value, where, fail) {
  if (value === undefined) return;
  if (!isObject(value) || Object.keys(value).length === 0) {
    fail(`${where}.minClientVersions must be a non-empty object`);
    return;
  }
  for (const [client, requirement] of Object.entries(value)) {
    if (requirement !== 'never' && !(typeof requirement === 'string' && SEMVER.test(requirement))) {
      fail(`${where}.minClientVersions.${client} must be a semantic version or "never"`);
    }
  }
}

/** Front matter keys of a Markdown file, or undefined when it has none. */
export function frontMatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(text);
  if (match === null) return;
  const fields = {};
  for (const line of match[1].split('\n')) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/u.exec(line);
    if (pair !== null) fields[pair[1]] = pair[2].trim();
  }
  return fields;
}

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return lstatSync(path).isDirectory() ? walk(path) : [path];
  });

/** Every `${NAME}` placeholder in a string, without the `env:` prefix. */
const placeholders = (text) =>
  [...text.matchAll(/\$\{(?:env:)?([^}]+)\}/gu)].map((match) => match[1]);

function checkManifest(plugin, dir, version, fail) {
  for (const key of Object.keys(plugin)) {
    if (!PLUGIN_FIELDS.has(key)) fail(`plugin.json has the unknown field "${key}"`);
  }
  if (typeof plugin.name !== 'string' || !NAME.test(plugin.name)) {
    fail('plugin.json name must be lowercase kebab-case (letters, numbers, hyphens, periods)');
  }
  for (const key of ['displayName', 'description']) {
    if (typeof plugin[key] !== 'string' || plugin[key].trim() === '') {
      fail(`plugin.json ${key} is required for the listing`);
    }
  }
  if (typeof plugin.version !== 'string' || !SEMVER.test(plugin.version)) {
    fail('plugin.json version must be a semantic version');
  } else if (version !== undefined && plugin.version !== version) {
    fail(`plugin.json version ${plugin.version} is not the package version ${version}`);
  }
  const author = plugin.author;
  if (
    !isObject(author) ||
    typeof author.name !== 'string' ||
    author.name.trim() === '' ||
    Object.keys(author).some((key) => key !== 'name' && key !== 'email')
  ) {
    fail('plugin.json author must be { name, email? }');
  }
  for (const key of ['homepage', 'repository']) {
    if (plugin[key] !== undefined && !isHttpsUrl(plugin[key])) {
      fail(`plugin.json ${key} must be an HTTPS URL`);
    }
  }
  if (typeof plugin.license !== 'string' || plugin.license.trim() === '') {
    fail('plugin.json license is required');
  }
  for (const key of ['keywords', 'tags']) {
    if (plugin[key] !== undefined && !isStringArray(plugin[key])) {
      fail(`plugin.json ${key} must be an array of strings`);
    }
  }
  checkMinClientVersions(plugin.minClientVersions, 'plugin.json', fail);
  if (plugin.variables !== undefined) {
    fail(
      'plugin.json declares variables; the hosted server needs none, so a value would be a secret',
    );
  }
  for (const key of ['hooks', 'commands', 'agents', 'rules']) {
    if (plugin[key] !== undefined) fail(`plugin.json ${key} is not part of this package`);
  }
  for (const key of PATH_FIELDS) {
    const value = plugin[key];
    if (value === undefined || (key === 'hooks' && typeof value === 'object')) continue;
    for (const path of Array.isArray(value) ? value : [value]) {
      if (typeof path !== 'string') continue;
      if (!isRelativePath(path)) fail(`plugin.json ${key} path ${path} must be relative`);
      else if (!existsSync(join(dir, path))) fail(`plugin.json ${key} path ${path} does not exist`);
    }
  }
  if (typeof plugin.logo !== 'string') {
    fail('plugin.json logo is required: a committed square image referenced by relative path');
  } else if (isRelativePath(plugin.logo) && existsSync(join(dir, plugin.logo))) {
    const bytes = readFileSync(join(dir, plugin.logo));
    const size = pngSize(bytes);
    if (
      size === undefined ||
      size.width !== size.height ||
      size.width < LIMITS.logoMin ||
      size.width > LIMITS.logoMax ||
      bytes.length > LIMITS.logoBytes
    ) {
      fail(
        `${plugin.logo} must be a square PNG of ${LIMITS.logoMin}–${LIMITS.logoMax} px under 1 MiB`,
      );
    }
  }
}

function checkMcp(mcp, fail) {
  if (Object.keys(mcp).some((key) => key !== 'mcpServers')) {
    fail('mcp.json takes only mcpServers');
  }
  if (!isObject(mcp.mcpServers)) {
    fail('mcp.json mcpServers must be an object of named servers');
    return;
  }
  const servers = Object.entries(mcp.mcpServers);
  if (servers.length !== 1) fail('mcp.json must declare exactly one MCP server');
  for (const [name, server] of servers) {
    if (!isObject(server)) {
      fail(`mcp.json server ${name} must be an object`);
      continue;
    }
    if (server.type !== 'http' || !isHttpsUrl(server.url)) {
      fail(`mcp.json server ${name} must be type "http" with an HTTPS url`);
    }
    if (server.command !== undefined || server.args !== undefined) {
      fail(`mcp.json server ${name} must not run a local command; the package is remote only`);
    }
    if (server.headers !== undefined) {
      fail(`mcp.json server ${name} must not send headers; sign-in goes through OAuth`);
    }
    if (server.auth !== undefined) {
      fail(
        `mcp.json server ${name} must not pin an OAuth client; the host registers its own (DCR or CIMD)`,
      );
    }
    const extra = Object.keys(server).filter((key) => key !== 'type' && key !== 'url');
    if (extra.length > 0) fail(`mcp.json server ${name} has unexpected fields: ${extra}`);
  }
}

function checkSkills(dir, plugin, fail) {
  const root = join(dir, isRelativePath(plugin.skills) ? plugin.skills : 'skills');
  if (!existsSync(root)) {
    fail('the package ships no skills/ folder');
    return;
  }
  const folders = readdirSync(root).filter((name) => lstatSync(join(root, name)).isDirectory());
  if (folders.length === 0) fail('skills/ holds no skill');
  for (const folder of folders) {
    const path = join(root, folder, 'SKILL.md');
    if (!existsSync(path)) {
      fail(`skills/${folder} has no SKILL.md`);
      continue;
    }
    const fields = frontMatter(readFileSync(path, 'utf8'));
    if (fields?.name !== folder) fail(`skills/${folder}/SKILL.md name must be "${folder}"`);
    if (typeof fields?.description !== 'string' || fields.description === '') {
      fail(`skills/${folder}/SKILL.md needs a description`);
    }
  }
}

function checkFiles(dir, fail) {
  const files = walk(dir);
  if (files.length > LIMITS.files) fail(`the package has ${files.length} files; keep it small`);
  for (const path of files) {
    const shown = relative(dir, path).split(sep).join('/');
    const stat = lstatSync(path);
    if (!stat.isFile()) {
      fail(`${shown} must be a regular file`);
      continue;
    }
    const name = shown.split('/').at(-1);
    if (!ALLOWED_FILES.test(name) || name.startsWith('.')) {
      fail(`${shown} is not a Markdown, JSON, PNG, SVG or LICENSE file`);
    }
    if (/\.(?:md|json|svg)$|^LICENSE$/u.test(name)) {
      if (stat.size > LIMITS.fileBytes) fail(`${shown} is larger than 256 KiB`);
      const text = readFileSync(path, 'utf8');
      if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) {
        fail(`${shown} contains credential-shaped text`);
      }
    }
  }
  if (!existsSync(join(dir, 'README.md'))) fail('README.md documenting usage is required');
  const license = join(dir, 'LICENSE');
  if (!existsSync(license)) {
    fail('LICENSE is required');
  } else if (!readFileSync(license).equals(readFileSync(join(repoRoot, 'LICENSE')))) {
    fail('LICENSE must be the repository license, byte for byte');
  }
}

/** The string path of an entry's `source`: a path, or an object with `path`. */
const sourcePath = (source) => (isObject(source) ? source.path : source);

function checkMarketplace(marketplacePath, dir, plugin, fail) {
  if (!existsSync(marketplacePath)) {
    fail('.cursor-plugin/marketplace.json is missing at the repository root');
    return;
  }
  if (lstatSync(marketplacePath).size > LIMITS.marketplaceBytes) {
    fail('.cursor-plugin/marketplace.json must stay under 10 MB');
  }
  const marketplace = readJson(marketplacePath, 'marketplace.json', fail);
  if (marketplace === undefined) return;
  for (const key of Object.keys(marketplace)) {
    if (!MARKETPLACE_FIELDS.has(key)) fail(`marketplace.json has the unknown field "${key}"`);
  }
  if (typeof marketplace.name !== 'string' || !NAME.test(marketplace.name)) {
    fail('marketplace.json name must be kebab-case');
  }
  const owner = marketplace.owner;
  if (
    !isObject(owner) ||
    typeof owner.name !== 'string' ||
    Object.keys(owner).some((key) => key !== 'name' && key !== 'email')
  ) {
    fail('marketplace.json owner must be { name, email? }');
  }
  let pluginRoot = '';
  const metadata = marketplace.metadata;
  if (metadata !== undefined) {
    if (!isObject(metadata)) {
      fail('marketplace.json metadata must be an object');
    } else {
      for (const key of Object.keys(metadata)) {
        if (!METADATA_FIELDS.has(key)) {
          fail(`marketplace.json metadata has the unknown field "${key}"`);
        }
      }
      if (metadata.pluginRoot !== undefined) {
        if (isRelativePath(metadata.pluginRoot)) pluginRoot = metadata.pluginRoot;
        else fail('marketplace.json metadata.pluginRoot must be a relative path without ..');
      }
    }
  }
  if (!Array.isArray(marketplace.plugins)) {
    fail('marketplace.json plugins must be an array');
    return;
  }
  const entries = marketplace.plugins;
  if (entries.length !== 1) fail('marketplace.json must list exactly one plugin');
  const names = entries.map((entry) => (isObject(entry) ? entry.name : undefined));
  if (new Set(names).size !== names.length) fail('marketplace.json plugin names must be unique');
  // Sources resolve against the repository holding .cursor-plugin/marketplace.json,
  // under metadata.pluginRoot when it is set (the reference's "prefix path for
  // all plugin sources").
  const marketplaceRoot = resolve(dirname(marketplacePath), '..');
  const expected = relative(marketplaceRoot, dir).split(sep).join('/');
  for (const entry of entries) {
    if (!isObject(entry)) {
      fail('marketplace.json plugin entries must be objects');
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!ENTRY_FIELDS.has(key)) {
        fail(`marketplace.json entry has the unknown field "${key}"`);
      }
    }
    if (entry.name !== plugin.name) {
      fail(`marketplace.json entry ${entry.name} must match plugin.json name ${plugin.name}`);
    }
    const source = sourcePath(entry.source);
    if (!isRelativePath(source) || resolve(marketplaceRoot, pluginRoot, source) !== resolve(dir)) {
      fail(
        `marketplace.json entry source must resolve to ${expected}` +
          (pluginRoot === '' ? '' : ` under metadata.pluginRoot ${pluginRoot}`),
      );
    }
    checkMinClientVersions(entry.minClientVersions, 'marketplace.json entry', fail);
  }
}

/** Every problem with the package; an empty list means it is ready to submit. */
export function checkPackage({
  dir = PLUGIN_DIR,
  marketplacePath = MARKETPLACE_PATH,
  version,
} = {}) {
  const problems = [];
  const fail = (message) => problems.push(message);
  const manifestPath = join(dir, '.cursor-plugin/plugin.json');
  if (!existsSync(manifestPath)) return ['.cursor-plugin/plugin.json is missing'];
  const plugin = readJson(manifestPath, 'plugin.json', fail);
  if (plugin === undefined) return problems;
  checkManifest(plugin, dir, version, fail);

  const mcpFile = typeof plugin.mcpServers === 'string' ? plugin.mcpServers : 'mcp.json';
  const mcpPath = join(dir, mcpFile);
  if (!isRelativePath(mcpFile)) {
    // checkManifest already reported the path.
  } else if (!existsSync(mcpPath)) {
    fail('mcp.json is missing');
  } else {
    const mcp = readJson(mcpPath, 'mcp.json', fail);
    if (mcp !== undefined) {
      checkMcp(mcp, fail);
      const declared = isObject(plugin.variables?.properties)
        ? Object.keys(plugin.variables.properties)
        : [];
      for (const name of placeholders(readFileSync(mcpPath, 'utf8'))) {
        if (!declared.includes(name)) fail(`mcp.json uses \${${name}} without declaring it`);
      }
    }
  }
  checkSkills(dir, plugin, fail);
  checkFiles(dir, fail);
  checkMarketplace(marketplacePath, dir, plugin, fail);
  // A manifest at the repository root would make the marketplace treat the
  // whole repository as the plugin.
  if (existsSync(join(repoRoot, '.cursor-plugin/plugin.json'))) {
    fail('the repository root must not hold .cursor-plugin/plugin.json');
  }
  return problems;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { version } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const problems = checkPackage({ version });
  if (problems.length > 0) {
    for (const problem of problems) console.error(`FAIL  ${problem}`);
    console.error(`Cursor plugin package: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`Cursor plugin package: ok (${relative(repoRoot, PLUGIN_DIR)} ${version})`);
}
