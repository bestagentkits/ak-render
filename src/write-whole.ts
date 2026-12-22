/**
 * Writing an output file the way a plain write would, without readers ever
 * seeing half of it: a link's target is updated, an existing file keeps its
 * mode, and a pipe or device is written into, never replaced.
 */

import { randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export interface StagedOutput {
  /** Fill this file, then commit. */
  partial: string;
  /** Put the staged bytes at the output and return their count. */
  commit: () => number;
  /** Remove the staged file; safe after a commit. */
  discard: () => void;
}

/** The file a chain of links ends at, which need not exist yet. */
function linkTarget(path: string): string {
  let at = path;
  for (let hops = 0; hops < 40; hops += 1) {
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() !== true) return at;
    at = resolve(dirname(at), readlinkSync(at));
  }
  throw new Error(`too many symbolic links at ${path}`);
}

/**
 * The staged file gets a random name ending in `suffix` and is created anew,
 * so writers never share it and no link left in its place is followed.
 */
export function stageOutput(out: string, suffix = '.tmp'): StagedOutput {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  // Follows links, so /dev/stdout on a pipe is seen as the pipe.
  const found = statSync(out, { throwIfNoEntry: false });
  // A pipe or device cannot be renamed over, nor filled by position. A
  // directory is left to the rename, which refuses it.
  const direct = found !== undefined && !found.isFile() && !found.isDirectory();
  const target = direct ? out : linkTarget(out);
  if (found?.isFile() === true) {
    // A rename would replace what a plain write may not touch. No write bit at
    // all is refused even for an administrator, who passes the access check.
    if ((found.mode & 0o222) === 0) throw new Error(`EACCES: ${out} is read-only`);
    accessSync(target, constants.W_OK);
  }
  const partial = join(direct ? tmpdir() : dirname(target), `.ak-render-${randomUUID()}${suffix}`);
  closeSync(openSync(partial, 'wx', found === undefined ? 0o666 : 0o600));
  return {
    partial,
    commit() {
      const { size } = statSync(partial);
      if (direct) {
        writeFileSync(out, readFileSync(partial));
      } else {
        if (found !== undefined) chmodSync(partial, found.mode & 0o7777);
        renameSync(partial, target);
      }
      return size;
    },
    discard: () => rmSync(partial, { force: true }),
  };
}

export function writeWhole(out: string, bytes: Uint8Array, suffix?: string): void {
  const staged = stageOutput(out, suffix);
  try {
    writeFileSync(staged.partial, bytes);
    staged.commit();
  } finally {
    staged.discard();
  }
}
