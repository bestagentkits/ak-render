/**
 * The file-system side of the missing-local-asset warning (Node only).
 *
 * `createLocalAssetCheck(baseDir)` answers whether a local image or media
 * reference names a regular file inside the spec's directory, the way a page
 * opened beside the spec resolves it. It never reads, copies or inlines the
 * file, so the compiled bytes do not depend on it.
 *
 * It is confined the way the model and point-cloud resolvers are: an absolute
 * path, a `..` segment (raw, with backslashes or percent-encoded) or a symlink
 * whose target leaves the root is `outside` without any file-system call past
 * the root, so the answer is the same whether or not that file exists and the
 * check cannot be used to probe the machine. Symlinks are followed one link at
 * a time, by `lstat` and `readlink` inside the root only, so a dangling link
 * out of the root is judged exactly like a live one.
 *
 * This module touches the file system, so it must never be imported by the
 * Worker or the browser runtime.
 */

import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { LocalAssetCheck, LocalAssetStatus } from '../spec/local-asset-references.js';
import { hasParentSegment, inside } from './model-assets.js';

/** More links than this in one reference is treated as a loop. */
const MAX_LINKS = 40;

/** True for text that names a path from a root rather than from the spec directory. */
function rooted(path: string): boolean {
  return isAbsolute(path) || /^[\\/]/u.test(path) || /^[a-zA-Z]:/u.test(path);
}

/** A check that resolves each reference inside `baseDir`, ignoring any query or fragment. */
export function createLocalAssetCheck(baseDir: string): LocalAssetCheck {
  const named = resolve(baseDir);
  let root: string | undefined;
  try {
    root = realpathSync(resolve(baseDir));
  } catch {
    // No directory: nothing inside it exists, and nothing outside is looked at.
  }
  return (reference) => {
    const bare = reference.trim().replace(/[?#].*$/su, '');
    let decoded = bare;
    try {
      decoded = decodeURIComponent(bare);
    } catch {
      // A malformed escape is judged as written.
    }
    if (rooted(bare) || rooted(decoded) || hasParentSegment(bare) || decoded.includes('\0')) {
      return 'outside';
    }
    if (root === undefined) return 'missing';
    return walk({ root, named }, decoded.replaceAll('\\', '/').split('/'));
  };
}

/**
 * The spec directory by its real path (`root`) and by the name it was given
 * (`named`), which differ when an ancestor is a link (macOS `/var` is
 * `/private/var`). An absolute link target may spell either.
 */
interface Roots {
  root: string;
  named: string;
}

/** The target's path relative to the spec directory, or undefined when it leaves it. */
function within({ root, named }: Roots, target: string): string | undefined {
  if (inside(root, target)) return relative(root, target);
  if (inside(named, target)) return relative(named, target);
  return undefined;
}

/**
 * Follow `segments` from the root one component at a time. Every path this
 * touches is inside the root: a link target that leaves it ends the walk as
 * `outside` before anything at the target is looked at.
 */
function walk(roots: Roots, segments: string[]): LocalAssetStatus {
  const { root } = roots;
  let current = root;
  let pending = segments.filter((segment) => segment !== '' && segment !== '.');
  let links = 0;
  while (pending.length > 0) {
    const [segment, ...rest] = pending as [string, ...string[]];
    pending = rest;
    const next = join(current, segment);
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(next);
    } catch {
      return 'missing';
    }
    if (!stats.isSymbolicLink()) {
      if (pending.length === 0) return stats.isFile() ? 'found' : 'missing';
      if (!stats.isDirectory()) return 'missing';
      current = next;
      continue;
    }
    links += 1;
    if (links > MAX_LINKS) return 'missing';
    let target: string;
    try {
      target = readlinkSync(next);
    } catch {
      return 'missing';
    }
    const landed = within(roots, resolve(current, target));
    if (landed === undefined) return 'outside';
    // Continue from the root along the link target, then the rest of the reference.
    current = root;
    pending = [...(landed === '' ? [] : landed.split(sep)), ...pending];
  }
  // The reference named the root itself, which is a directory.
  return 'missing';
}

export type ConfinedFile =
  | { status: 'found'; path: string }
  | { status: 'missing' }
  | { status: 'outside' };

/**
 * A file named beside `baseDir`, for a caller that reads it: the name is taken
 * as written, and the path returned is the real one, inside the real folder.
 */
export function confinedFile(baseDir: string, reference: string): ConfinedFile {
  if (rooted(reference) || hasParentSegment(reference) || reference.includes('\0')) {
    return { status: 'outside' };
  }
  let root: string;
  try {
    root = realpathSync(resolve(baseDir));
  } catch {
    return { status: 'missing' };
  }
  const segments = reference.replaceAll('\\', '/').split('/');
  const status = walk({ root, named: resolve(baseDir) }, segments);
  if (status !== 'found') return status === 'outside' ? { status } : { status: 'missing' };
  const path = realpathSync(join(root, ...segments));
  return inside(root, path) ? { status, path } : { status: 'outside' };
}
