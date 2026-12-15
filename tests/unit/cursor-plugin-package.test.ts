import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { REMOTE_TOOLS } from '../../apps/cloud/src/remote-mcp-endpoint.js';
// @ts-expect-error -- plain ESM build script without type declarations
import * as cursorPackage from '../../scripts/check-cursor-plugin.mjs';
import { LOCAL_TOOLS } from '../../src/mcp/mcp-local-tools.js';
import { VERSION } from '../../src/version.js';

const { checkPackage, MARKETPLACE_PATH, PLUGIN_DIR, REMOTE_ENDPOINT } = cursorPackage;
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const temps: string[] = [];

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary manifest JSON.
type Json = any;

const readJson = (path: string): Json => JSON.parse(readFileSync(path, 'utf8'));

/**
 * A writable copy of the plugin folder and the marketplace file, placed where
 * the marketplace entry's `source` still resolves, so a test may break either.
 */
function packageCopy(
  edit: (plugin: Json, mcp: Json, marketplace: Json, dir: string) => void = () => {},
): { dir: string; marketplacePath: string } {
  const root = mkdtempSync(join(tmpdir(), 'ak-render-cursor-'));
  temps.push(root);
  const dir = join(root, 'plugin');
  cpSync(PLUGIN_DIR, dir, { recursive: true });
  const marketplacePath = join(root, 'marketplace.json');
  const plugin = readJson(join(dir, '.cursor-plugin/plugin.json'));
  const mcp = readJson(join(dir, 'mcp.json'));
  const marketplace = readJson(MARKETPLACE_PATH);
  edit(plugin, mcp, marketplace, dir);
  writeFileSync(join(dir, '.cursor-plugin/plugin.json'), JSON.stringify(plugin));
  writeFileSync(join(dir, 'mcp.json'), JSON.stringify(mcp));
  writeFileSync(marketplacePath, JSON.stringify(marketplace));
  return { dir, marketplacePath };
}

/** Problems other than the marketplace source, which a temp copy cannot match. */
function problemsOf(copy: { dir: string; marketplacePath: string }, version = VERSION): string[] {
  return (checkPackage({ ...copy, version }) as string[]).filter(
    (problem) => !problem.includes('entry source must be'),
  );
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Cursor and Grok Bot plugin package', () => {
  it('passes the plugin reference, the review checklist and the repository rules', () => {
    expect(checkPackage({ version: VERSION })).toEqual([]);
  });

  it('points at the hosted endpoint the ChatGPT package uses, with no headers or client', () => {
    const mcp = readJson(join(PLUGIN_DIR, 'mcp.json'));
    expect(mcp).toEqual({ mcpServers: { 'ak-render': { type: 'http', url: REMOTE_ENDPOINT } } });
    const chatgpt = readJson(join(REPO_ROOT, 'packaging/chatgpt/mcp.json'));
    expect(chatgpt.mcpServers['ak-render'].url).toBe(REMOTE_ENDPOINT);
  });

  it('lists in its README exactly the tools the hosted server serves', () => {
    const readme = readFileSync(join(PLUGIN_DIR, 'README.md'), 'utf8');
    const row = readme.split('\n').find((line) => line.startsWith('| Remote MCP server'));
    const listed = [...(row ?? '').matchAll(/`([a-z-]+)`/gu)]
      .map((match) => match[1])
      .filter((name) => name !== 'ak-render');
    expect(listed).toEqual(REMOTE_TOOLS.map((tool) => tool.name));
  });

  it('keeps its skill to remote tools and away from local-only steps', () => {
    const skill = readFileSync(join(PLUGIN_DIR, 'skills/ak-render/SKILL.md'), 'utf8');
    const remote = new Set(REMOTE_TOOLS.map((tool) => tool.name));
    const known = new Set([...LOCAL_TOOLS, ...REMOTE_TOOLS].map((tool) => tool.name));
    const named = [...skill.matchAll(/`([a-z-]+)`/gu)]
      .map((match) => match[1] as string)
      .filter((name) => known.has(name));
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter((name) => !remote.has(name))).toEqual([]);
    expect(skill).not.toMatch(/npx|--out|file:\/\//u);
  });

  it('ships the repository logo as its listing logo', () => {
    expect(readFileSync(join(PLUGIN_DIR, 'assets/logo.png'))).toEqual(
      readFileSync(join(REPO_ROOT, 'assets/logo.png')),
    );
  });

  it('leaves the local stdio manifests for Claude, Codex and desktop installs untouched', () => {
    const local = readJson(join(REPO_ROOT, 'mcp.json'));
    expect(local.mcpServers['ak-render'].command).toBe('npx');
    const claude = readJson(join(REPO_ROOT, 'plugins/ak-render/.claude-plugin/plugin.json'));
    expect(claude.mcpServers['ak-render'].command).toBe('npx');
  });

  it('reports a version that is not the package version', () => {
    expect(problemsOf(packageCopy(), '9.9.9')).toEqual([
      `plugin.json version ${VERSION} is not the package version 9.9.9`,
    ]);
  });

  it.each([
    [
      'a static header',
      (_p: Json, mcp: Json) => {
        mcp.mcpServers['ak-render'].headers = { Authorization: `Bearer \${AK_TOKEN}` };
      },
      'must not send headers',
    ],
    [
      'a pinned OAuth client',
      (_p: Json, mcp: Json) => {
        mcp.mcpServers['ak-render'].auth = { CLIENT_ID: 'fixed' };
      },
      'must not pin an OAuth client',
    ],
    [
      'a local command',
      (_p: Json, mcp: Json) => {
        mcp.mcpServers['ak-render'] = { command: 'npx', args: ['-y', '@bestagentkits/render'] };
      },
      'must not run a local command',
    ],
    [
      'a plain HTTP endpoint',
      (_p: Json, mcp: Json) => {
        mcp.mcpServers['ak-render'].url = 'http://render.agentkit.best/mcp';
      },
      'HTTPS url',
    ],
    [
      'an undeclared placeholder',
      (_p: Json, mcp: Json) => {
        mcp.mcpServers['ak-render'].url = `https://\${HOST}/mcp`;
      },
      'without declaring it',
    ],
    [
      'an uppercase name',
      (plugin: Json) => {
        plugin.name = 'AK-Render';
      },
      'kebab-case',
    ],
    [
      'an undocumented field',
      (plugin: Json) => {
        plugin.icon = 'assets/logo.png';
      },
      'undocumented field "icon"',
    ],
    [
      'a path outside the folder',
      (plugin: Json) => {
        plugin.logo = '../../assets/logo.png';
      },
      'must be relative',
    ],
    [
      'a missing logo',
      (plugin: Json) => {
        delete plugin.logo;
      },
      'logo is required',
    ],
    [
      'declared variables',
      (plugin: Json) => {
        plugin.variables = { type: 'object', properties: { TOKEN: { type: 'string' } } };
      },
      'declares variables',
    ],
    [
      'a marketplace entry with another name',
      (_p: Json, _m: Json, marketplace: Json) => {
        marketplace.plugins[0].name = 'ak-render-remote';
      },
      'must match plugin.json name',
    ],
    [
      'credential-shaped text',
      (_p: Json, _m: Json, _mk: Json, dir: string) => {
        writeFileSync(join(dir, 'NOTES.md'), 'token ck_live_abcdef123456\n');
      },
      'credential-shaped text',
    ],
  ])('rejects %s', (_label, edit, message) => {
    const problems = problemsOf(packageCopy(edit));
    expect(
      problems.some((problem) => problem.includes(message)),
      problems.join('\n'),
    ).toBe(true);
  });
});
