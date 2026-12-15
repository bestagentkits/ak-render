#!/usr/bin/env node

/**
 * Generate `src/mcp/skills/skills.generated.ts` from the canonical `skills/` tree.
 *
 * The MCP servers serve these skills over the Skills extension
 * (`io.modelcontextprotocol/skills`). `skills/<name>/` stays the one source:
 * the module embeds every file verbatim, with the SHA-256 digest and byte size
 * of its raw bytes and the parsed `SKILL.md` frontmatter, so the npm package
 * and the Worker serve the same bytes without reading package files at
 * runtime. The unit suite checks the module against the files on disk.
 *
 * Usage: node scripts/generate-skills-module.mjs [--check]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skillsDir = join(root, 'skills');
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

function readSkill(name) {
  const dir = join(skillsDir, name);
  if (!SKILL_NAME.test(name)) fail(dir, 'the directory name is not a valid skill name');
  const paths = listFiles(dir);
  if (!paths.includes('SKILL.md')) fail(dir, 'a skill needs a SKILL.md at its root');
  if (paths.length > MAX_FILES) fail(dir, `a skill may hold at most ${MAX_FILES} files`);

  let total = 0;
  const files = paths.map((path) => {
    const file = join(dir, path);
    const mimeType = MIME_TYPES[extname(path).toLowerCase()];
    if (mimeType === undefined)
      fail(file, 'only .md, .txt, .yaml, .yml and .json files are served');
    const bytes = readFileSync(file);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (text.startsWith('\uFEFF')) fail(file, 'remove the byte order mark');
    total += bytes.length;
    return {
      path,
      mimeType,
      digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
      size: bytes.length,
      text,
    };
  });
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

const skills = readdirSync(skillsDir)
  .filter((entry) => lstatSync(join(skillsDir, entry)).isDirectory())
  .sort()
  .map(readSkill);
if (skills.length === 0) throw new Error(`no skills found in ${skillsDir}`);

const entries = skills
  .map(
    (skill) => `  {
    name: ${JSON.stringify(skill.name)},
    frontmatter: ${JSON.stringify(skill.frontmatter)},
    files: [
${skill.files
  .map(
    (file) => `      {
        path: ${JSON.stringify(file.path)},
        mimeType: ${JSON.stringify(file.mimeType)},
        digest: ${JSON.stringify(file.digest)},
        size: ${file.size},
        text: ${templateLiteral(file.text)},
      },`,
  )
  .join('\n')}
    ],
  },`,
  )
  .join('\n');

const source = `/**
 * Generated by scripts/generate-skills-module.mjs from skills/. Do not edit.
 * Change a file under skills/, then run pnpm skills:generate.
 */

import type { BundledSkill } from './skill-types.js';

/** Every skill under skills/, sorted by name, with its files sorted by path. */
export const BUNDLED_SKILLS: readonly BundledSkill[] = [
${entries}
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
  console.log(`wrote ${relative(root, target)} (${skills.length} skills)`);
}
