import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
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
  it('labels a private receipt URL as not served yet, and a public one plainly', async () => {
    const served = join(workspace, 'receipt-site');
    const at = ['--destination', served, '--path', 'ai'];
    const hidden = await cli(['publish', specFile('quiet'), ...at]);
    expect(hidden.code).toBe(0);
    expect(hidden.stdout).toMatch(
      /^saved-private: file:.*\/ai\/index\.html \(not served until made public\) \(version /u,
    );
    expect(existsSync(join(served, 'ai/index.html'))).toBe(false);
    const shown = await cli(['publish', specFile('loud'), ...at, '--visibility', 'public']);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toMatch(/^published: file:.*\/ai\/index\.html \(version /u);
    expect(shown.stdout).not.toContain('not served');
  });
});

/** Every file under `root` with its bytes, by relative path. */
function snapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else files[relative(root, path)] = readFileSync(path, 'base64');
    }
  };
  walk(root);
  return files;
}

function aliasesUnder(root: string): string[] {
  if (!existsSync(root)) return [];
  return Object.keys(snapshot(root)).filter((path) => path.endsWith('_alias.json'));
}

describe('a served folder belongs to the store that wrote it', () => {
  const served = join(workspace, 'srv');
  const at = ['--destination', served, '--path', 'ai', '--visibility', 'public'];
  const homeA = join(workspace, 'xdg-a');
  const homeB = join(workspace, 'xdg-b');
  afterAll(() => {
    vi.stubEnv('XDG_STATE_HOME', stateHome);
  });

  it('refuses another default store before writing, and accepts the original with --store', async () => {
    vi.stubEnv('XDG_STATE_HOME', homeA);
    const storeA = defaultStoreDir(served);
    expect((await cli(['publish', specFile('first'), ...at])).code).toBe(0);
    expect((await cli(['publish', specFile('second'), ...at])).code).toBe(0);
    expect(readdirSync(join(served, 'ai/_v'))).toHaveLength(2);
    const before = snapshot(served);

    // Another environment: the default store is a different, empty folder.
    vi.stubEnv('XDG_STATE_HOME', homeB);
    const other = await cli(['publish', specFile('third'), ...at]);
    expect(other.code).not.toBe(0);
    expect(other.stdout).toContain('STORE_MISMATCH');
    expect(other.stdout).toContain('--store');
    const json = await cli(['publish', specFile('third'), ...at, '--json']);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: false,
      failure: { code: 'STORE_MISMATCH', retryable: false },
    });
    for (const action of [['visibility', 'private'], ['rollback'], ['revoke']]) {
      const ran = await cli(['destination', ...action, '--destination', served, '--path', 'ai']);
      expect(ran.code).not.toBe(0);
    }
    expect(snapshot(served)).toEqual(before);
    expect(aliasesUnder(homeB)).toEqual([]);

    // The same command naming the store that published the folder succeeds.
    const named = await cli(['publish', specFile('third'), ...at, '--store', storeA]);
    expect(named.code).toBe(0);
    for (const name of Object.keys(before).filter((path) => path.startsWith('ai/_v/'))) {
      expect(snapshot(served)[name]).toBe(before[name]);
    }
    expect(readdirSync(join(served, 'ai/_v'))).toHaveLength(3);
  });

  it('refuses a store that meets pages it did not write, and frees other paths', async () => {
    vi.stubEnv('XDG_STATE_HOME', homeA);
    const handmade = join(workspace, 'handmade');
    mkdirSync(join(handmade, 'ai'), { recursive: true });
    writeFileSync(join(handmade, 'ai/index.html'), '<p>mine</p>\n');
    const where = ['--destination', handmade, '--path', 'ai', '--visibility', 'public', '--json'];
    const refused = await cli(['publish', specFile('over'), ...where]);
    expect(JSON.parse(refused.stdout)).toMatchObject({
      ok: false,
      failure: { code: 'STORE_MISMATCH' },
    });
    expect(readdirSync(handmade)).toEqual(['ai']);
    expect(readFileSync(join(handmade, 'ai/index.html'), 'utf8')).toBe('<p>mine</p>\n');
    // Another path of the same folder is free; nothing marks the folder itself.
    const free = await cli([
      'publish',
      specFile('beside'),
      ...where.slice(0, 2),
      '--path',
      'news',
      '--visibility',
      'public',
    ]);
    expect(free.code).toBe(0);
    expect(readdirSync(handmade).sort()).toEqual(['ai', 'news']);
  });

  it("keeps a copied folder safe: another store never deletes the first store's permalinks", async () => {
    const copied = join(workspace, 'copied');
    const on = (path: string) => [
      '--destination',
      copied,
      '--path',
      path,
      '--visibility',
      'public',
    ];
    vi.stubEnv('XDG_STATE_HOME', join(workspace, 'copy-a'));
    expect((await cli(['publish', specFile('c-one'), ...on('ai')])).code).toBe(0);
    expect((await cli(['publish', specFile('c-two'), ...on('ai')])).code).toBe(0);
    // Copy without dotfiles, as `cp -r srv/* srv2/` and many deploy steps do.
    const fresh = `${copied}-new`;
    for (const name of readdirSync(copied))
      cpSync(join(copied, name), join(fresh, name), { recursive: true });
    rmSync(copied, { recursive: true });
    renameSync(fresh, copied);
    const permalinks = snapshot(join(copied, 'ai'));
    expect(Object.keys(permalinks).filter((name) => name.startsWith('_v'))).toHaveLength(2);

    vi.stubEnv('XDG_STATE_HOME', join(workspace, 'copy-b'));
    // A new path writes only its own files.
    expect((await cli(['publish', specFile('c-three'), ...on('news')])).code).toBe(0);
    const taken = await cli(['publish', specFile('c-four'), ...on('ai'), '--json']);
    expect(JSON.parse(taken.stdout)).toMatchObject({
      ok: false,
      failure: { code: 'STORE_MISMATCH', retryable: false },
    });
    expect(snapshot(join(copied, 'ai'))).toEqual(permalinks);
    expect(
      aliasesUnder(join(workspace, 'copy-b')).filter((name) => name.startsWith('ai')),
    ).toHaveLength(0);

    // The first store still owns its pages and keeps every permalink.
    vi.stubEnv('XDG_STATE_HOME', join(workspace, 'copy-a'));
    expect((await cli(['publish', specFile('c-one'), ...on('ai')])).code).toBe(0);
    const after = snapshot(join(copied, 'ai'));
    for (const name of Object.keys(permalinks).filter((path) => path.startsWith('_v')))
      expect(after[name]).toBe(permalinks[name]);
  });

  it('never deletes or overwrites a hand-written page in a folder the store already writes', async () => {
    vi.stubEnv('XDG_STATE_HOME', homeA);
    const mixed = join(workspace, 'mixed');
    const base = ['--destination', mixed];
    expect(
      (await cli(['publish', specFile('m-one'), ...base, '--path', 'ai', '--visibility', 'public']))
        .code,
    ).toBe(0);
    mkdirSync(join(mixed, 'about'), { recursive: true });
    writeFileSync(join(mixed, 'about/index.html'), '<h1>mine</h1>\n');
    mkdirSync(join(mixed, 'team'), { recursive: true });
    writeFileSync(join(mixed, 'team/index.html'), '<h1>team</h1>\n');
    const before = snapshot(mixed);
    const asPrivate = await cli([
      'publish',
      specFile('m-two'),
      ...base,
      '--path',
      'about',
      '--json',
    ]);
    expect(JSON.parse(asPrivate.stdout)).toMatchObject({
      ok: false,
      failure: { code: 'STORE_MISMATCH' },
    });
    const asPublic = await cli([
      'publish',
      specFile('m-two'),
      ...base,
      '--path',
      'team',
      '--visibility',
      'public',
      '--json',
    ]);
    expect(JSON.parse(asPublic.stdout)).toMatchObject({
      ok: false,
      failure: { code: 'STORE_MISMATCH' },
    });
    expect(snapshot(mixed)).toEqual(before);
    const store = defaultStoreDir(mixed);
    expect(existsSync(join(store, 'about/_alias.json'))).toBe(false);
    expect(existsSync(join(store, 'team/_alias.json'))).toBe(false);
  });

  it('makes its own path private past a file it did not write, and leaves that file alone', async () => {
    vi.stubEnv('XDG_STATE_HOME', homeA);
    const folder = join(workspace, 'srv2');
    const on = ['--destination', folder, '--path', 'ai'];
    expect((await cli(['publish', specFile('p-one'), ...on, '--visibility', 'public'])).code).toBe(
      0,
    );
    const stray = join(folder, 'ai/_v/0123456789abcdef.html');
    writeFileSync(stray, '<h1>x</h1>\n');
    const hidden = await cli(['destination', 'visibility', 'private', ...on, '--json']);
    expect(hidden.code).toBe(0);
    expect(JSON.parse(hidden.stdout)).toMatchObject({ ok: true, visibility: 'private' });
    expect(readdirSync(join(folder, 'ai'))).toEqual(['_v']);
    expect(readdirSync(join(folder, 'ai/_v'))).toEqual(['0123456789abcdef.html']);
    expect(readFileSync(stray, 'utf8')).toBe('<h1>x</h1>\n');
    // Going public again still refuses to serve beside a file it did not write.
    const shown = await cli(['destination', 'visibility', 'public', ...on, '--json']);
    expect(JSON.parse(shown.stdout)).toMatchObject({
      ok: false,
      failure: { code: 'STORE_MISMATCH' },
    });
    expect(readFileSync(stray, 'utf8')).toBe('<h1>x</h1>\n');
  });

  it('lets exactly one of two racing stores write a path, and never mixes their pages', async () => {
    for (let round = 0; round < 4; round += 1) {
      const raced = join(workspace, `raced-${round}`);
      const stores = ['a', 'b'].map((name) => join(workspace, `raced-${round}-${name}`));
      const results = await Promise.all(
        stores.map((store, index) =>
          cli([
            'publish',
            specFile(`race-${index}`),
            '--destination',
            raced,
            '--path',
            'ai',
            '--visibility',
            'public',
            '--store',
            store,
            '--json',
          ]),
        ),
      );
      const receipts = results.map(
        (result) =>
          JSON.parse(result.stdout) as {
            ok: boolean;
            artifactHash?: string;
            failure?: { code: string };
          },
      );
      const winners = receipts.filter((receipt) => receipt.ok);
      expect(winners.length).toBeLessThanOrEqual(1);
      for (const receipt of receipts.filter((item) => !item.ok))
        expect(receipt.failure?.code).toBe('STORE_MISMATCH');
      const files = Object.keys(snapshot(raced));
      if (winners[0] === undefined) expect(files).toEqual([]);
      else {
        expect(files).toHaveLength(2);
        expect(sha256(readFileSync(join(raced, 'ai/index.html'), 'utf8'))).toBe(
          winners[0].artifactHash,
        );
      }
    }
  });
});
