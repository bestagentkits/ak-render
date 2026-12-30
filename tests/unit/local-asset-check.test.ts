import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createLocalAssetCheck } from '../../src/assets/local-asset-check.js';
import { run } from '../../src/cli.js';
import { LOCAL_TOOLS } from '../../src/mcp/mcp-local-tools.js';
import { VALIDATE_TOOL } from '../../src/mcp/mcp-tool-definitions.js';
import { handleMcpMessage, type McpContext } from '../../src/mcp-server.js';
import { compile } from '../../src/render/render.js';
import { isLocalAssetReference } from '../../src/spec/local-asset-references.js';
import { validate } from '../../src/spec/validate.js';

const workspace = mkdtempSync(join(tmpdir(), 'ak-render-local-assets-'));
mkdirSync(join(workspace, 'assets', 'folder'), { recursive: true });
writeFileSync(
  join(workspace, 'assets', 'present.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg"/>',
);
writeFileSync(
  join(workspace, 'assets', 'with space.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg"/>',
);

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

/** A page whose first block is an image at `src`, followed by a video with a poster. */
function spec(src: string, poster = 'assets/present.svg'): string {
  return `version: 1
meta:
  title: Local assets
blocks:
  - type: image
    src: ${JSON.stringify(src)}
    alt: Cover
  - type: video
    title: Walkthrough
    src: assets/present.svg
    poster: ${JSON.stringify(poster)}
`;
}

const check = createLocalAssetCheck(workspace);

function missing<T extends { message: string }>(warnings: readonly T[]): T[] {
  return warnings.filter((warning) => warning.message.includes('does not exist relative'));
}

describe('missing local asset warning', () => {
  it('reports a missing local image at its JSON path with a fix', () => {
    const result = compile(spec('assets/gone.svg'), { localAssetCheck: check });
    const [warning, ...rest] = missing(result.warnings);
    expect(rest).toEqual([]);
    expect(warning).toMatchObject({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: '$.blocks[0].src',
      details: { reference: 'assets/gone.svg' },
    });
    expect(warning?.message).toContain('"assets/gone.svg"');
    expect(warning?.details?.fix).toMatch(/relative to the spec/u);
    expect(warning?.nodeId).toBeTypeOf('string');
  });

  it('reports a missing media poster at its own path', () => {
    const result = compile(spec('assets/present.svg', 'assets/no-poster.webp'), {
      localAssetCheck: check,
    });
    expect(missing(result.warnings).map((warning) => warning.path)).toEqual(['$.blocks[1].poster']);
  });

  it('stays silent when every local file exists', () => {
    const result = compile(spec('assets/present.svg'), { localAssetCheck: check });
    expect(missing(result.warnings)).toEqual([]);
  });

  it('never changes the compiled bytes', () => {
    const text = spec('assets/gone.svg');
    expect(compile(text, { localAssetCheck: check }).html).toBe(compile(text).html);
  });

  it('checks nothing without a check, as the hosted renderer compiles', () => {
    expect(missing(compile(spec('assets/gone.svg')).warnings)).toEqual([]);
  });

  it('leaves data URIs, fragments and remote URLs alone', () => {
    for (const reference of ['data:image/svg+xml,%3Csvg%2F%3E', '#cover', '//cdn.example/x.png']) {
      expect(isLocalAssetReference(reference), reference).toBe(false);
    }
    expect(isLocalAssetReference('https://example.com/x.png')).toBe(false);
    expect(isLocalAssetReference('assets/x.png')).toBe(true);
    const result = compile(spec('https://example.com/x.png'), { localAssetCheck: check });
    expect(missing(result.warnings)).toEqual([]);
  });

  it('is reported by validate, which still passes', () => {
    const result = validate(spec('assets/gone.svg'), { localAssetCheck: check });
    expect(result.ok).toBe(true);
    expect(missing(result.diagnostics).map((warning) => warning.path)).toEqual(['$.blocks[0].src']);
    expect(missing(validate(spec('assets/gone.svg')).diagnostics)).toEqual([]);
  });
});

describe('createLocalAssetCheck', () => {
  it('resolves against the spec directory, ignoring a query or fragment', () => {
    expect(check('assets/present.svg')).toBe('found');
    expect(check('./assets/present.svg?v=2#top')).toBe('found');
    expect(check('assets/with%20space.svg')).toBe('found');
    expect(check('assets/gone.svg')).toBe('missing');
  });

  it('does not count a directory as a file', () => {
    expect(check('assets/folder')).toBe('missing');
  });
});

/**
 * An absolute path as a page would write it. A Windows drive path (`C:\\x`)
 * reads as a URL scheme and is never checked, so the drive is dropped there:
 * `/Users/x` still names the file on the current drive.
 */
function rootedPath(path: string): string {
  return process.platform === 'win32' ? path.slice(2).replaceAll('\\', '/') : path;
}

describe('confinement to the spec directory', () => {
  // outer/ holds a secret beside the spec directory outer/site/.
  const outer = mkdtempSync(join(tmpdir(), 'ak-render-local-assets-outer-'));
  const site = join(outer, 'site');
  mkdirSync(join(site, 'assets', 'nested'), { recursive: true });
  writeFileSync(join(outer, 'secret.txt'), 'secret');
  writeFileSync(join(site, 'assets', 'present.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  // File symlinks need a privilege on Windows, so the link cases run elsewhere.
  const links = process.platform !== 'win32';
  if (links) {
    symlinkSync(join(outer, 'secret.txt'), join(site, 'live-out.svg'));
    symlinkSync(join(outer, 'no-such-file.txt'), join(site, 'dangling-out.svg'));
    symlinkSync(outer, join(site, 'out-dir'));
    symlinkSync(join(site, 'assets', 'present.svg'), join(site, 'inner-link.svg'));
    symlinkSync('../present.svg', join(site, 'assets', 'nested', 'relative-link.svg'));
    symlinkSync('assets', join(site, 'assets-link'));
  }
  // The same tree without the secret, so one reference can be compared on both.
  const bare = mkdtempSync(join(tmpdir(), 'ak-render-local-assets-bare-'));
  mkdirSync(join(bare, 'site'));
  const siteCheck = createLocalAssetCheck(site);
  const bareCheck = createLocalAssetCheck(join(bare, 'site'));

  afterAll(() => {
    rmSync(outer, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  });

  /** The missing-asset diagnostics for an image at `src`, compiled against `root`. */
  function diagnostics(root: string, src: string) {
    const localAssetCheck = createLocalAssetCheck(root);
    const compiled = compile(spec(src), { localAssetCheck });
    const validated = validate(spec(src), { localAssetCheck });
    const pick = (list: readonly { path?: string; message: string }[]) =>
      list.filter((entry) => entry.path === '$.blocks[0].src');
    return { compiled: pick(compiled.warnings), validated: pick(validated.diagnostics) };
  }

  /** The same diagnostic with the reference text replaced, to compare two references. */
  function shape(found: ReturnType<typeof diagnostics>, reference: string) {
    return JSON.parse(
      JSON.stringify(found).replaceAll(JSON.stringify(reference).slice(1, -1), '<ref>'),
    );
  }

  const secretRelative = '../secret.txt';
  const absoluteSecret = rootedPath(join(outer, 'secret.txt'));
  const absoluteMissing = rootedPath(join(outer, 'no-such-file.txt'));

  it('never reports an outside file as found, whether or not it exists', () => {
    for (const reference of [
      absoluteSecret,
      absoluteMissing,
      '/etc/passwd',
      '/etc/ak-render-no-such-file',
      secretRelative,
      '../no-such-file.txt',
      '%2e%2e/secret.txt',
      '%2E%2E%2Fsecret.txt',
      '..\\secret.txt',
      'assets/../../secret.txt',
      'file.svg\0',
      ...(links
        ? ['live-out.svg', 'dangling-out.svg', 'out-dir/secret.txt', 'out-dir/no-such-file.txt']
        : []),
    ]) {
      expect(siteCheck(reference), reference).toBe('outside');
    }
  });

  it('gives an identical diagnostic for an existing and a missing file outside the root', () => {
    // Same reference, secret present (site) or absent (bare): byte-identical diagnostics.
    for (const reference of [secretRelative, '%2e%2e/secret.txt', '../../secret.txt']) {
      const withSecret = diagnostics(site, reference);
      expect(withSecret.compiled).toHaveLength(1);
      expect(withSecret.validated).toHaveLength(1);
      expect(diagnostics(join(bare, 'site'), reference), reference).toEqual(withSecret);
    }
    // Two absolute references, one that exists and one that does not, differ only by name.
    expect(shape(diagnostics(site, absoluteSecret), absoluteSecret)).toEqual(
      shape(diagnostics(site, absoluteMissing), absoluteMissing),
    );
    expect(shape(diagnostics(site, '/etc/passwd'), '/etc/passwd')).toEqual(
      shape(diagnostics(site, '/etc/ak-render-no-such-file'), '/etc/ak-render-no-such-file'),
    );
    // A live and a dangling link out of the root: the same diagnostic apart from the name.
    if (links)
      expect(shape(diagnostics(site, 'live-out.svg'), 'live-out.svg')).toEqual(
        shape(diagnostics(site, 'dangling-out.svg'), 'dangling-out.svg'),
      );
    const [warning] = diagnostics(site, absoluteSecret).compiled as {
      message: string;
      details?: Record<string, unknown>;
    }[];
    expect(warning?.message).toContain('points outside the spec directory');
    expect(warning?.details?.fix).toMatch(/inside|into the spec directory/u);
  });

  it.skipIf(!links)('still finds a link whose target stays inside the root', () => {
    expect(siteCheck('inner-link.svg')).toBe('found');
    expect(siteCheck('assets/nested/relative-link.svg')).toBe('found');
    expect(siteCheck('assets-link/present.svg')).toBe('found');
    expect(siteCheck('assets-link/gone.svg')).toBe('missing');
  });

  it.skipIf(!links)('accepts an absolute link target spelled through a linked ancestor', () => {
    // As on macOS, where the temp directory /var/… is really /private/var/….
    const alias = join(outer, 'alias');
    symlinkSync(site, alias);
    symlinkSync(join(alias, 'assets', 'present.svg'), join(site, 'via-alias.svg'));
    const aliasCheck = createLocalAssetCheck(alias);
    expect(aliasCheck('via-alias.svg')).toBe('found');
    expect(aliasCheck('live-out.svg')).toBe('outside');
  });

  it('does not find a file the spec directory lacks', () => {
    expect(bareCheck('assets/present.svg')).toBe('missing');
  });

  it('checks nothing in a spec directory that does not exist', () => {
    const gone = createLocalAssetCheck(join(outer, 'not-a-directory'));
    expect(gone('assets/present.svg')).toBe('missing');
    expect(gone('../secret.txt')).toBe('outside');
  });
});

describe('the CLI', () => {
  function capture() {
    let stdout = '';
    let stderr = '';
    return {
      io: {
        stdout: (text: string) => {
          stdout += text;
        },
        stderr: (text: string) => {
          stderr += text;
        },
      },
      out: () => stdout,
      err: () => stderr,
    };
  }

  const file = join(workspace, 'page.yaml');
  writeFileSync(file, spec('assets/gone.svg'));

  it('warns on compile with the path, against the spec directory', async () => {
    const { io, err } = capture();
    expect(await run(['compile', file, '--out', join(workspace, 'page.html')], io)).toBe(0);
    expect(err()).toContain('warning: $.blocks[0].src: local src "assets/gone.svg" does not exist');
  });

  it('lists the warning in validate --json', async () => {
    const { io, out } = capture();
    expect(await run(['validate', file, '--json'], io)).toBe(0);
    const result = JSON.parse(out()) as { diagnostics: { path: string; message: string }[] };
    expect(missing(result.diagnostics).map((warning) => warning.path)).toEqual(['$.blocks[0].src']);
  });
});

describe('the fixture corpus', () => {
  const pagesDir = fileURLToPath(new URL('../../fixtures/pages', import.meta.url));
  const pagesCheck = createLocalAssetCheck(pagesDir);
  const pages = readdirSync(pagesDir).filter((name) => /\.(ya?ml|json)$/u.test(name));

  it.each(pages)('%s references only local assets that exist beside it', (name) => {
    const result = validate(readFileSync(join(pagesDir, name), 'utf8'), {
      localAssetCheck: pagesCheck,
    });
    expect(missing(result.diagnostics)).toEqual([]);
  });
});

describe('the MCP servers', () => {
  const mcp = mkdtempSync(join(tmpdir(), 'ak-render-local-assets-mcp-'));
  const cwd = join(mcp, 'cwd');
  mkdirSync(join(cwd, 'assets'), { recursive: true });
  writeFileSync(join(cwd, 'assets', 'present.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(mcp, 'secret.txt'), 'secret');
  const context: McpContext = { cwd, home: cwd };

  afterAll(() => {
    rmSync(mcp, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>) {
    const response = await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      context,
    );
    const result = response?.result as { content: { text: string }[]; isError?: boolean };
    return JSON.parse(result.content[0]?.text ?? '{}') as {
      warnings?: { path?: string; message: string; details?: Record<string, unknown> }[];
      diagnostics?: { path?: string; message: string; details?: Record<string, unknown> }[];
    };
  }

  /** The `render` warnings for an image at `src`, minus the reference text. */
  async function renderWarnings(src: string) {
    const reply = await call('render', { spec: spec(src), out: 'page.html' });
    const own = (reply.warnings ?? []).filter((warning) => warning.message.includes('local src'));
    return JSON.parse(JSON.stringify(own).replaceAll(JSON.stringify(src).slice(1, -1), '<ref>'));
  }

  it('render gives the same warning for an absolute path that exists and one that does not', async () => {
    const present = await renderWarnings(rootedPath(join(mcp, 'secret.txt')));
    expect(present).toHaveLength(1);
    expect(JSON.stringify(present)).toContain('points outside the spec directory');
    expect(await renderWarnings(rootedPath(join(mcp, 'no-such-file.txt')))).toEqual(present);
    expect(await renderWarnings('/etc/passwd')).toEqual(present);
    expect(await renderWarnings('../secret.txt')).toEqual(present);
    expect(await renderWarnings('%2e%2e/secret.txt')).toEqual(present);
  });

  it('local validate warns at the JSON path of a missing file under its working directory', async () => {
    const reply = await call('validate', { spec: spec('assets/gone.svg') });
    expect(missing(reply.diagnostics ?? []).map((warning) => warning.path)).toEqual([
      '$.blocks[0].src',
    ]);
    const clean = await call('validate', { spec: spec('assets/present.svg') });
    expect(missing(clean.diagnostics ?? [])).toEqual([]);
  });

  it('hosted validate checks nothing', () => {
    const result = VALIDATE_TOOL.run({ spec: spec('assets/gone.svg') }, undefined);
    const reply = JSON.parse(result.content[0]?.text ?? '{}') as {
      diagnostics: { message: string }[];
    };
    expect(missing(reply.diagnostics)).toEqual([]);
    // Only the local server reads spec files and validates decks, so only it takes those inputs.
    const local = LOCAL_TOOLS.find((tool) => tool.name === 'validate')?.inputSchema;
    const { allowOverflow, file, ...shared } = (local?.properties ?? {}) as Record<string, unknown>;
    expect(allowOverflow).toMatchObject({ type: 'boolean' });
    expect(file).toMatchObject({ type: 'string' });
    // `file` can stand in for `spec`, so only the hosted tool requires `spec`.
    expect({ ...local, properties: shared, required: ['spec'] }).toEqual(VALIDATE_TOOL.inputSchema);
  });
});
