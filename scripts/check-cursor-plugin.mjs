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
 * marketplace (docs/cursor-plugin.md lists the sources and their dates): the
 * manifest's documented fields and shapes, a kebab-case name, relative paths
 * without `..`, a committed square logo, a README, skills with `name` and
 * `description` frontmatter, every `${VAR}` declared, plus this repository's
 * own rules: the package version, one Streamable HTTP server over HTTPS with no
 * headers and no static OAuth client (the client registers itself), and no
 * credential-shaped text anywhere in the folder.
 */

import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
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

/** Every top-level manifest field the plugin reference documents. */
const PLUGIN_FIELDS = new Set([
  'name',
  'displayName',
  'description',
  'version',
  'minClientVersions',
  'author',
  'publisher',
  'homepage',
  'repository',
  'license',
  'logo',
  'keywords',
  'category',
  'tags',
  'commands',
  'agents',
  'skills',
  'rules',
  'hooks',
  'variables',
  'mcpServers',
]);
const MARKETPLACE_FIELDS = new Set(['name', 'owner', 'metadata', 'plugins']);
const ENTRY_FIELDS = new Set(['name', 'source', 'description', 'minClientVersions']);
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
const SECRET_PATTERNS = [
  /ck_live_[A-Za-z0-9]/u,
  /ak_cli_[A-Za-z0-9]/u,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/u,
  /client_?secret/iu,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
];

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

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
  if (typeof value !== 'object' || value === null || Object.keys(value).length === 0) {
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
    if (!PLUGIN_FIELDS.has(key)) fail(`plugin.json has the undocumented field "${key}"`);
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
    typeof author !== 'object' ||
    author === null ||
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
  const servers = Object.entries(mcp.mcpServers ?? {});
  if (Object.keys(mcp).some((key) => key !== 'mcpServers')) {
    fail('mcp.json takes only mcpServers');
  }
  if (servers.length !== 1) fail('mcp.json must declare exactly one MCP server');
  for (const [name, server] of servers) {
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
  const root = join(dir, typeof plugin.skills === 'string' ? plugin.skills : 'skills');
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

function checkMarketplace(marketplacePath, dir, plugin, fail) {
  if (!existsSync(marketplacePath)) {
    fail('.cursor-plugin/marketplace.json is missing at the repository root');
    return;
  }
  if (lstatSync(marketplacePath).size > LIMITS.marketplaceBytes) {
    fail('.cursor-plugin/marketplace.json must stay under 10 MB');
  }
  const marketplace = readJson(marketplacePath);
  for (const key of Object.keys(marketplace)) {
    if (!MARKETPLACE_FIELDS.has(key)) fail(`marketplace.json has the undocumented field "${key}"`);
  }
  if (typeof marketplace.name !== 'string' || !NAME.test(marketplace.name)) {
    fail('marketplace.json name must be kebab-case');
  }
  if (
    typeof marketplace.owner?.name !== 'string' ||
    Object.keys(marketplace.owner).some((key) => key !== 'name' && key !== 'email')
  ) {
    fail('marketplace.json owner must be { name, email? }');
  }
  const entries = Array.isArray(marketplace.plugins) ? marketplace.plugins : [];
  if (entries.length !== 1) fail('marketplace.json must list exactly one plugin');
  const names = entries.map((entry) => entry.name);
  if (new Set(names).size !== names.length) fail('marketplace.json plugin names must be unique');
  for (const entry of entries) {
    for (const key of Object.keys(entry)) {
      if (!ENTRY_FIELDS.has(key))
        fail(`marketplace.json entry has the undocumented field "${key}"`);
    }
    if (entry.name !== plugin.name) {
      fail(`marketplace.json entry ${entry.name} must match plugin.json name ${plugin.name}`);
    }
    const expected = relative(repoRoot, dir).split(sep).join('/');
    if (!isRelativePath(entry.source) || entry.source.replace(/^\.\//u, '') !== expected) {
      fail(`marketplace.json entry source must be the relative path ${expected}`);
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
  const plugin = readJson(manifestPath);
  checkManifest(plugin, dir, version, fail);

  const mcpPath = join(dir, typeof plugin.mcpServers === 'string' ? plugin.mcpServers : 'mcp.json');
  if (!existsSync(mcpPath)) {
    fail('mcp.json is missing');
  } else {
    const mcpText = readFileSync(mcpPath, 'utf8');
    checkMcp(JSON.parse(mcpText), fail);
    const declared = Object.keys(plugin.variables?.properties ?? {});
    for (const name of placeholders(mcpText)) {
      if (!declared.includes(name)) fail(`mcp.json uses \${${name}} without declaring it`);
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
  const { version } = readJson(join(repoRoot, 'package.json'));
  const problems = checkPackage({ version });
  if (problems.length > 0) {
    for (const problem of problems) console.error(`FAIL  ${problem}`);
    console.error(`Cursor plugin package: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`Cursor plugin package: ok (${relative(repoRoot, PLUGIN_DIR)} ${version})`);
}
