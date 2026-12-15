import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { run } from '../../src/cli.js';
import { defaultStoreDir } from '../../src/publish/destination/destination-file-backend.js';

const workspace = mkdtempSync(join(tmpdir(), 'ak-render-cli-destination-'));
// The default store goes to the user's state folder: point it into the workspace.
const stateHome = join(workspace, 'state');
beforeAll(() => {
  vi.stubEnv('XDG_STATE_HOME', stateHome);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

const sha256 = (text: string) =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

async function cli(args: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await run(args, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

function specFile(title: string): string {
  const file = join(workspace, `${title}.yaml`);
  writeFileSync(
    file,
    `version: 1\nmeta:\n  title: ${title}\nblocks:\n  - type: hero\n    title: ${title}\n`,
  );
  return file;
}

describe('ak-render publish --destination and ak-render destination', () => {
  const dir = join(workspace, 'reports');
  const where = ['--destination', dir, '--path', 'ai/2026-10-19'];

  it('exports versions, follows the alias with index.html, rolls back and revokes', async () => {
    const first = await cli([
      'publish',
      specFile('one'),
      ...where,
      '--visibility',
      'public',
      '--base-url',
      'https://reports.example.test',
      '--json',
    ]);
    expect(first.code).toBe(0);
    const receipt = JSON.parse(first.stdout) as Record<string, string>;
    expect(receipt).toMatchObject({
      status: 'published',
      canonicalUrl: 'https://reports.example.test/ai/2026-10-19/',
      store: { provider: 'local', destination: 'local' },
    });
    const index = join(dir, 'ai/2026-10-19/index.html');
    expect(sha256(readFileSync(index, 'utf8'))).toBe(receipt.artifactHash);

    const second = await cli(['publish', specFile('two'), ...where, '--visibility', 'public']);
    expect(second.code).toBe(0);
    expect(second.stdout).toMatch(
      /^published: file:.*\/ai\/2026-10-19\/index\.html \(version [0-9a-f]{16}, /u,
    );

    const listed = await cli(['destination', 'versions', ...where]);
    expect(
      listed.stdout.split('\n').filter((line) => /^ {2}[* ] [0-9a-f]{16}/u.test(line)),
    ).toHaveLength(2);

    expect((await cli(['destination', 'rollback', ...where])).code).toBe(0);
    expect(sha256(readFileSync(index, 'utf8'))).toBe(receipt.artifactHash);

    expect((await cli(['destination', 'visibility', 'private', ...where])).code).toBe(0);
    expect(existsSync(index)).toBe(false);

    expect((await cli(['destination', 'revoke', ...where, '--json'])).code).toBe(0);
    const gone = await cli(['destination', 'versions', ...where, '--json']);
    expect(gone.code).toBe(1);
    expect(JSON.parse(gone.stdout)).toMatchObject({ ok: false, failure: { code: 'NOT_FOUND' } });
  });

  it('writes nothing a static host could serve for a private report', async () => {
    const served = join(workspace, 'private-site');
    const store = join(workspace, 'private-store');
    const at = ['--destination', served, '--store', store, '--path', 'ai'];
    const made = await cli([
      'publish',
      specFile('secret'),
      ...at,
      '--base-url',
      'https://reports.example.test',
      '--json',
    ]);
    expect(made.code).toBe(0);
    const receipt = JSON.parse(made.stdout) as { status: string; version: string };
    expect(receipt.status).toBe('saved-private');
    expect(existsSync(served)).toBe(false);
    expect(existsSync(join(store, 'ai/_alias.json'))).toBe(true);
    expect(existsSync(join(store, `ai/_v/${receipt.version}.html`))).toBe(true);
    expect((await cli(['destination', 'visibility', 'public', ...at])).code).toBe(0);
    expect(readdirSync(join(served, 'ai')).sort()).toEqual(['_v', 'index.html']);
    expect(readdirSync(join(served, 'ai/_v'))).toEqual([`${receipt.version}.html`]);
    expect((await cli(['destination', 'revoke', ...at])).code).toBe(0);
    expect(existsSync(join(served, 'ai'))).toBe(false);
  });

  it.each([
    ['ai/index.html', 'ai'],
    ['ai', 'ai/index.html'],
  ])('refuses %s and %s in either order without touching the other', async (first, second) => {
    const served = join(workspace, `order-${first.replace('/', '-')}`);
    const results = [];
    for (const path of [first, second]) {
      const ran = await cli([
        'publish',
        specFile('ordered'),
        '--destination',
        served,
        '--path',
        path,
        '--visibility',
        'public',
        '--json',
      ]);
      results.push({ path, code: ran.code, receipt: JSON.parse(ran.stdout) as unknown });
    }
    for (const { path, code, receipt } of results) {
      if (path === 'ai') {
        expect(code).toBe(0);
        expect(receipt).toMatchObject({ ok: true, status: 'published' });
      } else {
        expect(code).toBe(1);
        expect(receipt).toMatchObject({
          ok: false,
          failure: { code: 'BAD_REQUEST', message: expect.stringContaining('reserved') },
        });
      }
    }
    expect(statSync(join(served, 'ai/index.html')).isFile()).toBe(true);
  });

  it('refuses bad combinations and paths with a usage error or a receipt', async () => {
    const file = specFile('three');
    expect((await cli(['publish', file])).code).toBe(2);
    expect((await cli(['publish', file, '--out', join(workspace, 'x.html'), ...where])).code).toBe(
      2,
    );
    expect(
      (await cli(['publish', file, '--out', join(workspace, 'x.html'), '--visibility', 'public']))
        .code,
    ).toBe(2);
    expect((await cli(['publish', file, '--destination', dir])).code).toBe(2);
    const traversal = await cli([
      'publish',
      file,
      '--destination',
      dir,
      '--path',
      '../escape',
      '--json',
    ]);
    expect(traversal.code).toBe(1);
    expect(JSON.parse(traversal.stdout)).toMatchObject({
      ok: false,
      failure: { code: 'BAD_REQUEST' },
    });
    expect(existsSync(join(workspace, 'escape'))).toBe(false);
    expect((await cli(['destination', 'explode', ...where])).code).toBe(2);
    const nestedStore = await cli([
      'destination',
      'versions',
      ...where,
      '--store',
      join(dir, '.store'),
    ]);
    expect(nestedStore.code).toBe(2);
    expect(nestedStore.stderr).toContain('outside the served folder');
    expect(
      (await cli(['publish', file, '--out', join(workspace, 'y.html'), '--store', dir])).code,
    ).toBe(2);
  });

  it('keeps the default store out of the web root that holds the served folder', async () => {
    const site = join(workspace, 'web-root');
    const served = join(site, 'reports');
    const made = await cli([
      'publish',
      specFile('beside'),
      '--destination',
      served,
      '--path',
      'ai',
      '--json',
    ]);
    expect(made.code).toBe(0);
    const receipt = JSON.parse(made.stdout) as { status: string; version: string };
    expect(receipt.status).toBe('saved-private');
    // A host serving the parent web root finds nothing: no alias, no version.
    expect(existsSync(site)).toBe(false);
    const store = defaultStoreDir(served);
    expect(relative(stateHome, store).startsWith('..')).toBe(false);
    expect(existsSync(join(store, 'ai/_alias.json'))).toBe(true);
    expect(existsSync(join(store, `ai/_v/${receipt.version}.html`))).toBe(true);
  });

  it('refuses a --store that reaches into the served folder through a symlink, before writing', async () => {
    const served = join(workspace, 'linked-site');
    mkdirSync(join(served, 'hidden'), { recursive: true });
    const link = join(workspace, 'linked-store');
    // A junction on Windows needs no privilege; elsewhere the type is ignored.
    symlinkSync(join(served, 'hidden'), link, 'junction');
    for (const store of [link, join(link, 'deeper/not-yet')]) {
      const refused = await cli([
        'publish',
        specFile('linked'),
        '--destination',
        served,
        '--store',
        store,
        '--path',
        'ai',
      ]);
      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain('outside the served folder');
    }
    expect(readdirSync(join(served, 'hidden'))).toEqual([]);
    expect(readdirSync(served)).toEqual(['hidden']);
  });

  it('keys the default store by the real served folder, so a symlinked --destination shares it', async () => {
    const real = join(workspace, 'real-site');
    mkdirSync(real);
    const alias = join(workspace, 'alias-site');
    symlinkSync(real, alias, 'junction');
    expect(defaultStoreDir(alias)).toBe(defaultStoreDir(real));
    const made = await cli([
      'publish',
      specFile('aliased'),
      '--destination',
      alias,
      '--path',
      'ai',
      '--json',
    ]);
    expect(made.code).toBe(0);
    expect(readdirSync(real)).toEqual([]);
    const store = realpathSync.native(defaultStoreDir(real));
    expect(relative(realpathSync.native(real), store).startsWith('..')).toBe(true);
  });
});
