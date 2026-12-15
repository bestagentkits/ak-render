/**
 * Where a local destination keeps its private store, and the check that it
 * can never be served.
 *
 * The default store lives in the user's state directory, keyed by the served
 * folder's real path, so it is never beside or inside a web root:
 *
 *   $XDG_STATE_HOME/ak-render/destinations/<hash>          when XDG_STATE_HOME is set
 *   %LOCALAPPDATA%\ak-render\destinations\<hash>           on Windows
 *   ~/Library/Application Support/ak-render/destinations/<hash>   on macOS
 *   ~/.local/state/ak-render/destinations/<hash>           elsewhere
 *
 * Overlap is decided on real paths, so a symlink or junction cannot smuggle
 * the store into the served folder. A path that does not exist yet resolves
 * through its nearest existing ancestor.
 */

import { createHash } from 'node:crypto';
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** What decides the default store location; the running process by default. */
export interface StoreLocationEnvironment {
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  home?: string;
}

/** Symlinks followed before a path is refused as a loop, like the kernel's ELOOP. */
const MAX_LINKS = 40;

/**
 * The real path of `path`: symlinks resolved, and for a path that does not
 * exist yet, its nearest existing ancestor resolved with the rest appended.
 */
export function canonicalPath(path: string): string {
  let current = resolve(path);
  const rest: string[] = [];
  for (let links = 0; ; ) {
    try {
      return join(realpathSync.native(current), ...[...rest].reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
    // A dangling symlink still decides where a later write lands: follow it.
    let link: string | undefined;
    try {
      if (lstatSync(current).isSymbolicLink()) link = readlinkSync(current);
    } catch {
      link = undefined;
    }
    if (link !== undefined) {
      links += 1;
      if (links > MAX_LINKS) throw new Error(`too many symbolic links resolving ${path}`);
      current = resolve(dirname(current), link);
      continue;
    }
    const parent = dirname(current);
    if (parent === current) return join(current, ...[...rest].reverse());
    rest.push(basename(current));
    current = parent;
  }
}

function stateHome(environment: StoreLocationEnvironment): string {
  const env = environment.env ?? process.env;
  const platform = environment.platform ?? process.platform;
  const home = environment.home ?? homedir();
  const xdg = env.XDG_STATE_HOME;
  if (xdg !== undefined && isAbsolute(xdg)) return xdg;
  if (platform === 'win32') return env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support');
  return join(home, '.local', 'state');
}

/**
 * The private store a served folder keeps its aliases, versions and
 * idempotency records in unless `--store` names another: a per-user state
 * folder keyed by the served folder's real path, outside any web root.
 */
export function defaultStoreDir(dir: string, environment: StoreLocationEnvironment = {}): string {
  const key = createHash('sha256').update(canonicalPath(dir), 'utf8').digest('hex').slice(0, 32);
  return join(stateHome(environment), 'ak-render', 'destinations', key);
}

const within = (outer: string, inner: string) => {
  const between = relative(outer, inner);
  return between === '' || (!between.startsWith('..') && !isAbsolute(between));
};

/** Why `storeDir` cannot hold the store for `dir`, or undefined when it can. */
export function storeDirProblem(dir: string, storeDir: string): string | undefined {
  const served = canonicalPath(dir);
  const store = canonicalPath(storeDir);
  return within(served, store) || within(store, served)
    ? 'the store folder must be outside the served folder (and not contain it), even through a symlink, or a static host would serve private reports'
    : undefined;
}
