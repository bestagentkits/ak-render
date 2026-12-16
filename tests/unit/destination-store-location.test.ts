import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  canonicalPath,
  defaultStoreDir,
  storeDirProblem,
} from '../../src/publish/destination/destination-store-location.js';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ak-render-store-location-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const under = (outer: string, inner: string) => {
  const between = relative(outer, inner);
  return between === '' || !between.startsWith('..');
};

describe('default store location', () => {
  const served = join(root, 'site', 'reports');

  it('uses the per-user state folder of each platform', () => {
    const home = join(root, 'home');
    const at = (platform: NodeJS.Platform, env: Record<string, string> = {}) =>
      dirname(defaultStoreDir(served, { platform, env, home }));
    expect(at('linux')).toBe(join(home, '.local/state/ak-render/destinations'));
    expect(at('darwin')).toBe(join(home, 'Library/Application Support/ak-render/destinations'));
    expect(at('win32', { LOCALAPPDATA: join(root, 'local') })).toBe(
      join(root, 'local/ak-render/destinations'),
    );
    expect(at('win32')).toBe(join(home, 'AppData/Local/ak-render/destinations'));
    const xdg = join(root, 'xdg');
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      expect(at(platform, { XDG_STATE_HOME: xdg })).toBe(join(xdg, 'ak-render/destinations'));
    }
    // A relative XDG_STATE_HOME is invalid per the spec and ignored.
    expect(at('linux', { XDG_STATE_HOME: 'relative' })).toBe(
      join(home, '.local/state/ak-render/destinations'),
    );
  });

  it('is never beside or inside the served folder, so a host serving its parent finds nothing', () => {
    const env = { XDG_STATE_HOME: join(root, 'state') };
    const store = defaultStoreDir(served, { env });
    expect(under(dirname(served), store)).toBe(false);
    expect(storeDirProblem(served, store)).toBeUndefined();
    expect(defaultStoreDir(join(root, 'other'), { env })).not.toBe(store);
  });
});

describe('store overlap on real paths', () => {
  const served = join(root, 'served');
  mkdirSync(join(served, 'inner'), { recursive: true });
  const link = join(root, 'link-into-served');
  symlinkSync(join(served, 'inner'), link, 'junction');

  it('resolves symlinks, and the nearest existing ancestor of a path not made yet', () => {
    expect(canonicalPath(link)).toBe(join(served, 'inner'));
    expect(canonicalPath(join(link, 'a/b'))).toBe(join(served, 'inner/a/b'));
    expect(canonicalPath(join(root, 'nothing/here'))).toBe(join(root, 'nothing/here'));
  });

  it('refuses a store that reaches into the served folder through a symlink', () => {
    expect(storeDirProblem(served, link)).toContain('outside the served folder');
    expect(storeDirProblem(served, join(link, 'not-yet'))).toContain('outside the served folder');
    // The served folder named through the symlink, the store beside it in reality.
    expect(storeDirProblem(link, join(served, 'inner', 'store'))).toContain('outside');
    expect(storeDirProblem(served, join(root, 'elsewhere'))).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')(
    'follows a dangling symlink to where a later write would land',
    () => {
      const dangling = join(root, 'dangling');
      symlinkSync(join(served, 'later'), dangling);
      expect(canonicalPath(dangling)).toBe(join(served, 'later'));
      expect(storeDirProblem(served, dangling)).toContain('outside the served folder');
    },
  );
});
