import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

interface Copy {
  dir: string;
  marketplacePath: string;
}

/**
 * A writable copy of the plugin folder and the marketplace file, laid out as
 * in the repository (`.cursor-plugin/marketplace.json` at the root, the plugin
 * under `plugins/ak-render-cursor`), so the entry's `source` still resolves
 * and a test may break either.
 */
function packageCopy(
  edit: (plugin: Json, mcp: Json, marketplace: Json, dir: string) => void = () => {},
): Copy {
  const root = mkdtempSync(join(tmpdir(), 'ak-render-cursor-'));
  temps.push(root);
  const dir = join(root, 'plugins/ak-render-cursor');
  cpSync(PLUGIN_DIR, dir, { recursive: true });
  mkdirSync(join(root, '.cursor-plugin'));
  const marketplacePath = join(root, '.cursor-plugin/marketplace.json');
  const plugin = readJson(join(dir, '.cursor-plugin/plugin.json'));
  const mcp = readJson(join(dir, 'mcp.json'));
  const marketplace = readJson(MARKETPLACE_PATH);
  edit(plugin, mcp, marketplace, dir);
  writeFileSync(join(dir, '.cursor-plugin/plugin.json'), JSON.stringify(plugin));
  writeFileSync(join(dir, 'mcp.json'), JSON.stringify(mcp));
  writeFileSync(marketplacePath, JSON.stringify(marketplace));
  return { dir, marketplacePath };
}

const problemsOf = (copy: Copy, version = VERSION): string[] =>
  checkPackage({ ...copy, version }) as string[];

/** Credential-shaped samples, assembled at run time so no scanner sees one in the source. */
const fake = (...parts: string[]): string => parts.join('');
const CREDENTIAL_SAMPLES: [string, string][] = [
  ['a GitHub classic token', fake('gh', 'p_', 'X'.repeat(36))],
  ['a GitHub OAuth token', fake('gh', 'o_', 'X'.repeat(36))],
  ['a GitHub fine-grained token', fake('github', '_pat_', 'X'.repeat(30))],
  ['an sk- key', fake('s', 'k-', 'X'.repeat(32))],
  ['an sk-proj- key', fake('s', 'k-proj-', 'X'.repeat(32))],
  ['an AWS access key id', fake('AK', 'IA', 'X'.repeat(16))],
  ['a JWT', fake('ey', 'J', 'x'.repeat(12), '.', 'ey', 'J', 'y'.repeat(12), '.', 'z'.repeat(12))],
  ['a Slack token', fake('xo', 'xb-', '0'.repeat(12), '-', 'X'.repeat(12))],
];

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

  it('tells users to revoke the grant under Connected apps, not only to disconnect', () => {
    const readme = readFileSync(join(PLUGIN_DIR, 'README.md'), 'utf8');
    expect(readme).toContain('Connected apps');
    expect(readme).toMatch(/disconnect/iu);
  });

  it('accepts a copy laid out like the repository', () => {
    expect(problemsOf(packageCopy())).toEqual([]);
  });

  it('accepts the marketplace entry fields the plugin reference lists', () => {
    const copy = packageCopy((_p, _m, marketplace) => {
      marketplace.metadata.version = '1.0.0';
      Object.assign(marketplace.plugins[0], {
        version: VERSION,
        license: 'MIT',
        keywords: ['html'],
        category: 'integrations',
        tags: ['html'],
        homepage: 'https://render.agentkit.best',
      });
    });
    expect(problemsOf(copy)).toEqual([]);
  });

  it('resolves the entry source under metadata.pluginRoot', () => {
    const under = packageCopy((_p, _m, marketplace) => {
      marketplace.metadata.pluginRoot = 'plugins';
      marketplace.plugins[0].source = 'ak-render-cursor';
    });
    expect(problemsOf(under)).toEqual([]);
    const asObject = packageCopy((_p, _m, marketplace) => {
      marketplace.metadata.pluginRoot = './plugins';
      marketplace.plugins[0].source = { path: './ak-render-cursor' };
    });
    expect(problemsOf(asObject)).toEqual([]);
    const doubled = packageCopy((_p, _m, marketplace) => {
      marketplace.metadata.pluginRoot = 'plugins';
    });
    expect(problemsOf(doubled)).toEqual([
      'marketplace.json entry source must resolve to plugins/ak-render-cursor under metadata.pluginRoot plugins',
    ]);
    const escaping = packageCopy((_p, _m, marketplace) => {
      marketplace.metadata.pluginRoot = '../elsewhere';
    });
    expect(problemsOf(escaping)).toContain(
      'marketplace.json metadata.pluginRoot must be a relative path without ..',
    );
  });

  it.each([
    ['.cursor-plugin/plugin.json', '{"name": ', 'plugin.json is not valid JSON'],
    ['mcp.json', '{"name": ', 'mcp.json is not valid JSON'],
    ['.cursor-plugin/plugin.json', '[]', 'plugin.json must hold a JSON object'],
    ['mcp.json', 'null', 'mcp.json must hold a JSON object'],
  ])('reports a malformed %s (%s) instead of throwing', (file, text, message) => {
    const copy = packageCopy();
    writeFileSync(join(copy.dir, file), text);
    const problems = problemsOf(copy);
    expect(
      problems.some((problem) => problem.startsWith(message)),
      problems.join('\n'),
    ).toBe(true);
  });

  it('reports malformed marketplace JSON instead of throwing', () => {
    const copy = packageCopy();
    writeFileSync(copy.marketplacePath, '[1, 2');
    const problems = problemsOf(copy);
    expect(
      problems.some((problem) => problem.startsWith('marketplace.json is not valid JSON')),
      problems.join('\n'),
    ).toBe(true);
  });

  it.each([
    [
      'a null server',
      (_p: Json, mcp: Json) => {
        mcp.mcpServers = { a: null };
      },
      'mcp.json server a must be an object',
    ],
    [
      'a non-object mcpServers',
      (_p: Json, mcp: Json) => {
        mcp.mcpServers = ['https://render.agentkit.best/mcp'];
      },
      'mcp.json mcpServers must be an object of named servers',
    ],
    [
      'a null owner',
      (_p: Json, _m: Json, marketplace: Json) => {
        marketplace.owner = null;
      },
      'marketplace.json owner must be { name, email? }',
    ],
    [
      'a null marketplace entry',
      (_p: Json, _m: Json, marketplace: Json) => {
        marketplace.plugins = [null];
      },
      'marketplace.json plugin entries must be objects',
    ],
    [
      'plugins that are not an array',
      (_p: Json, _m: Json, marketplace: Json) => {
        marketplace.plugins = { 'ak-render': {} };
      },
      'marketplace.json plugins must be an array',
    ],
    [
      'a null author',
      (plugin: Json) => {
        plugin.author = null;
      },
      'plugin.json author must be { name, email? }',
    ],
    [
      'a string metadata',
      (_p: Json, _m: Json, marketplace: Json) => {
        marketplace.metadata = 'AK Render';
      },
      'marketplace.json metadata must be an object',
    ],
  ])('reports %s as a problem instead of throwing', (_label, edit, message) => {
    let problems: string[] = [];
    expect(() => {
      problems = problemsOf(packageCopy(edit));
    }).not.toThrow();
    expect(problems, problems.join('\n')).toContain(message);
  });

  it.each(CREDENTIAL_SAMPLES)('rejects %s anywhere in the package', (_label, sample) => {
    const copy = packageCopy((_p, _m, _mk, dir) => {
      writeFileSync(join(dir, 'NOTES.md'), `example ${sample}\n`);
    });
    expect(problemsOf(copy)).toEqual(['NOTES.md contains credential-shaped text']);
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
      'unknown field "icon"',
    ],
    [
      'a field no source shows',
      (plugin: Json) => {
        plugin.publisher = 'bestagentkits';
      },
      'unknown field "publisher"',
    ],
    [
      'an unknown metadata field',
      (_p: Json, _m: Json, marketplace: Json) => {
        marketplace.metadata.icon = 'logo.png';
      },
      'metadata has the unknown field "icon"',
    ],
    [
      'an unknown entry field',
      (_p: Json, _m: Json, marketplace: Json) => {
        marketplace.plugins[0].displayName = 'AK Render';
      },
      'entry has the unknown field "displayName"',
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
