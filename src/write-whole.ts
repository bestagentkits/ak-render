/**
 * Writing an output file the way a plain write would, without readers ever
 * seeing half of it: a link's target is updated, an existing file keeps its
 * mode, and a pipe or device is written into, never replaced.
 */

import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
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
  /** An existing file or pipe is being written over. */
  replaces: boolean;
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

/** `suffix` names the staged file beside the target. */
export function stageOutput(out: string, suffix = `.${randomUUID()}.tmp`): StagedOutput {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  // Follows links, so /dev/stdout on a pipe is seen as the pipe.
  const found = statSync(out, { throwIfNoEntry: false });
  // A pipe or device cannot be renamed over, nor filled by position. A
  // directory is left to the rename, which refuses it.
  const direct = found !== undefined && !found.isFile() && !found.isDirectory();
  const target = direct ? out : linkTarget(out);
  const partial = direct
    ? join(tmpdir(), `ak-render-${randomUUID()}${suffix}`)
    : `${target}${suffix}`;
  return {
    partial,
    replaces: found !== undefined,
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
    // Private until the commit gives it the mode of the file it replaces.
    writeFileSync(staged.partial, bytes, { mode: staged.replaces ? 0o600 : 0o666 });
    staged.commit();
  } finally {
    staged.discard();
  }
}
