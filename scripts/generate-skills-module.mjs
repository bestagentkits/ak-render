#!/usr/bin/env node

/**
 * Generate `src/mcp/skills/skills.generated.ts` from `skills/` and `mcp-skills/`.
 *
 * The MCP servers serve skills over the Skills extension
 * (`io.modelcontextprotocol/skills`). A client reading a skill from a server
 * has that server's tools, not necessarily a shell, so where
 * `mcp-skills/<name>/` exists the served `SKILL.md` is its template with the
 * surface's section (`local.md` or `remote.md`) in place of `{{surface}}`.
 * Every other file comes verbatim from `skills/<name>/`, which `npx skills add`
 * installs, so reference files have one source. The module embeds each file
 * with the SHA-256 digest and byte size of its bytes and the parsed `SKILL.md`
 * frontmatter, so the npm package and the Worker read no package files at
 * runtime. The unit suite checks the module against the files on disk.
 *
 * Usage: node scripts/generate-skills-module.mjs [--check]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skillsDir = join(root, 'skills');
const mcpSkillsDir = join(root, 'mcp-skills');
const SURFACES = ['local', 'remote'];
const PLACEHOLDER = '{{surface}}';
const target = join(root, 'src/mcp/skills/skills.generated.ts');
const require = createRequire(import.meta.url);

/** Agent Skills naming rule: lowercase letters, digits and single hyphens, at most 64. */
const SKILL_NAME = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,62}[a-z0-9]?$/u;
/** Limits the Skills extension fixes per skill. */
const MAX_FILES = 512;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
/** Only text files are served; their MIME type comes from the extension. */
const MIME_TYPES = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.json': 'application/json',
};
const FRONTMATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/u;

function fail(path, message) {
  throw new Error(`${relative(root, path)}: ${message}`);
}

/** Every regular file below `dir`, sorted, as `/`-separated relative paths. */
function listFiles(dir, base = dir) {
  const files = [];
  for (const entry of readdirSync(dir).sort()) {
    const path = join(dir, entry);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) fail(path, 'symbolic links are not served');
    if (stat.isDirectory()) files.push(...listFiles(path, base));
    else if (stat.isFile()) files.push(relative(base, path).split(sep).join('/'));
  }
  return files;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function readText(file) {
  const text = utf8.decode(readFileSync(file));
  if (text.startsWith('\uFEFF')) fail(file, 'remove the byte order mark');
  return text;
}

function fileEntry(path, mimeType, text) {
  const bytes = Buffer.from(text, 'utf8');
  return {
    path,
    mimeType,
    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    size: bytes.length,
    text,
  };
}

/** The served `SKILL.md` of one surface, or undefined to serve the installed one. */
function surfaceSkill(name, surface) {
  const dir = join(mcpSkillsDir, name);
  const template = join(dir, 'SKILL.md');
  if (!existsSync(template)) return undefined;
  const [head, tail, ...more] = readText(template).split(PLACEHOLDER);
  if (tail === undefined || more.length > 0) fail(template, `needs exactly one ${PLACEHOLDER}`);
  return fileEntry(
    'SKILL.md',
    MIME_TYPES['.md'],
    `${head}${readText(join(dir, `${surface}.md`)).trimEnd()}${tail}`,
  );
}

function readSkill(name, surface) {
  const dir = join(skillsDir, name);
  if (!SKILL_NAME.test(name)) fail(dir, 'the directory name is not a valid skill name');
  const paths = listFiles(dir);
  if (!paths.includes('SKILL.md')) fail(dir, 'a skill needs a SKILL.md at its root');
  if (paths.length > MAX_FILES) fail(dir, `a skill may hold at most ${MAX_FILES} files`);

  const served = surfaceSkill(name, surface);
  const files = paths.map((path) => {
    const file = join(dir, path);
    const mimeType = MIME_TYPES[extname(path).toLowerCase()];
    if (mimeType === undefined)
      fail(file, 'only .md, .txt, .yaml, .yml and .json files are served');
    return path === 'SKILL.md' && served !== undefined
      ? served
      : fileEntry(path, mimeType, readText(file));
  });
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_TOTAL_BYTES) fail(dir, `a skill may hold at most ${MAX_TOTAL_BYTES} bytes`);

  const skillFile = files.find((file) => file.path === 'SKILL.md');
  const header = FRONTMATTER.exec(skillFile.text)?.[1];
  if (header === undefined) fail(join(dir, 'SKILL.md'), 'SKILL.md must open with YAML frontmatter');
  const frontmatter = parse(header);
  if (frontmatter === null || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) {
    fail(join(dir, 'SKILL.md'), 'the frontmatter must be a mapping');
  }
  if (frontmatter.name !== name) {
    fail(join(dir, 'SKILL.md'), `frontmatter name must equal the directory name "${name}"`);
  }
  if (typeof frontmatter.description !== 'string' || frontmatter.description.trim() === '') {
    fail(join(dir, 'SKILL.md'), 'frontmatter needs a description');
  }
  return { name, frontmatter, files };
}

/** A template literal holding `value` verbatim. */
function templateLiteral(value) {
  return `\`${value.replace(/\\/gu, '\\\\').replace(/`/gu, '\\`').replace(/\$\{/gu, '\\${')}\``;
}

const names = readdirSync(skillsDir)
  .filter((entry) => lstatSync(join(skillsDir, entry)).isDirectory())
  .sort();
if (names.length === 0) throw new Error(`no skills found in ${skillsDir}`);

/** Each distinct file once, as a constant both surfaces refer to. */
const constants = new Map();
function constantOf(file) {
  const key = `${file.path}\0${file.digest}`;
  let entry = constants.get(key);
  if (entry === undefined) {
    entry = {
      name: `file${constants.size}`,
      source: `{
  path: ${JSON.stringify(file.path)},
  mimeType: ${JSON.stringify(file.mimeType)},
  digest: ${JSON.stringify(file.digest)},
  size: ${file.size},
  text: ${templateLiteral(file.text)},
}`,
    };
    constants.set(key, entry);
  }
  return entry.name;
}

const bundles = SURFACES.map((surface) =>
  names
    .map((name) => readSkill(name, surface))
    .map(
      (skill) => `  {
    name: ${JSON.stringify(skill.name)},
    frontmatter: ${JSON.stringify(skill.frontmatter)},
    files: [${skill.files.map(constantOf).join(', ')}],
  },`,
    )
    .join('\n'),
);
const [local, remote] = bundles;

const source = `/**
 * Generated by scripts/generate-skills-module.mjs from skills/ and mcp-skills/.
 * Do not edit. Change a source file, then run pnpm skills:generate.
 */

import type { BundledSkill } from './skill-types.js';

${[...constants.values()].map((entry) => `const ${entry.name} = ${entry.source};`).join('\n\n')}

/** The skills the local stdio server serves, sorted by name, files sorted by path. */
export const BUNDLED_SKILLS: readonly BundledSkill[] = [
${local}
];

/** The same skills as the hosted server serves them. */
export const BUNDLED_REMOTE_SKILLS: readonly BundledSkill[] = [
${remote}
];
`;

// Format with the repository's own formatter so the committed module passes lint.
const output = execFileSync(
  process.execPath,
  [require.resolve('@biomejs/biome/bin/biome'), 'format', `--stdin-file-path=${target}`],
  { cwd: root, input: source, encoding: 'utf8' },
);

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    // A missing module is reported as stale below.
  }
  if (current !== output) {
    console.error('served skills are stale: run pnpm skills:generate');
    process.exit(1);
  }
  console.log('served skills are up to date');
} else {
  writeFileSync(target, output, 'utf8');
  console.log(`wrote ${relative(root, target)} (${names.length} skills)`);
}
