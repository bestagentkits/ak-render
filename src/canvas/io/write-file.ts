/**
 * Write an output file whole or not at all, and never over an existing file
 * without consent. The bytes go to a new file beside the target, which is then
 * linked (no overwrite) or renamed (overwrite) into place.
 */
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  linkSync,
  lstatSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * `exists`: it is there and `force` was not given. `not-a-file`: a link, folder
 * or device. `no-folder`: there is no folder to write it in.
 */
export type OutputProblem = 'is-input' | 'exists' | 'not-a-file' | 'no-folder';

/** Whether both names lead to one file, through links of either kind. */
export function sameFile(a: string, b: string): boolean {
  const [x, y] = [a, b].map((path) => statSync(path, { throwIfNoEntry: false, bigint: true }));
  return x !== undefined && y !== undefined && x.dev === y.dev && x.ino === y.ino;
}

export function outputProblem(
  path: string,
  force: boolean,
  input?: string,
): OutputProblem | undefined {
  // The input is never written over, whatever was consented to.
  if (input !== undefined && sameFile(path, input)) return 'is-input';
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (!found)
    return statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory()
      ? undefined
      : 'no-folder';
  if (!found.isFile()) return 'not-a-file';
  return force ? undefined : 'exists';
}

const stagingName = (path: string) =>
  join(dirname(path), `.ak-render-${randomBytes(12).toString('hex')}.tmp`);

/** Throws when a file cannot be made beside the target. Nothing is left behind. */
export function probeFolder(path: string): void {
  const probe = stagingName(path);
  closeSync(openSync(probe, 'wx', 0o666));
  rmSync(probe, { force: true });
}

/**
 * Move a finished file that is beside the target into place, under the same
 * rules as `writeOutput`. The staged name may be left behind; remove it after.
 */
export function placeStaged(
  staged: string,
  path: string,
  force: boolean,
): OutputProblem | undefined {
  if (force) {
    const found = lstatSync(path, { throwIfNoEntry: false });
    if (found) chmodSync(staged, found.mode & 0o7777);
    renameSync(staged, path);
    return undefined;
  }
  try {
    linkSync(staged, path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EEXIST') return 'exists';
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'ENOSYS') throw error;
    // No hard links here. An empty file claims the name, and the whole staged
    // file is then renamed over it, so a part of the output is never there.
    try {
      closeSync(openSync(path, 'wx', 0o666));
    } catch (claim) {
      if ((claim as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
      throw claim;
    }
    try {
      renameSync(staged, path);
    } catch (moved) {
      rmSync(path, { force: true });
      throw moved;
    }
  }
  return undefined;
}

export function writeOutput(
  path: string,
  bytes: Uint8Array,
  force: boolean,
  input?: string,
): OutputProblem | undefined {
  const problem = outputProblem(path, force, input);
  if (problem) return problem;
  const staged = stagingName(path);
  const descriptor = openSync(staged, 'wx', 0o666);
  try {
    try {
      writeFileSync(descriptor, bytes);
    } finally {
      closeSync(descriptor);
    }
    return placeStaged(staged, path, force);
  } finally {
    rmSync(staged, { force: true });
  }
}
