/**
 * Write an output file whole or not at all, and never over an existing file
 * without consent. The bytes go to a new file beside the target, which is then
 * linked (no overwrite) or renamed (overwrite) into place.
 */
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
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
export type OutputProblem = 'exists' | 'not-a-file' | 'no-folder';

export function outputProblem(path: string, force: boolean): OutputProblem | undefined {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (!found)
    return statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory()
      ? undefined
      : 'no-folder';
  if (!found.isFile()) return 'not-a-file';
  return force ? undefined : 'exists';
}

export function writeOutput(
  path: string,
  bytes: Uint8Array,
  force: boolean,
): OutputProblem | undefined {
  const problem = outputProblem(path, force);
  if (problem) return problem;
  const staged = join(dirname(path), `.ak-render-${randomBytes(12).toString('hex')}.tmp`);
  const descriptor = openSync(staged, 'wx', 0o666);
  try {
    try {
      writeFileSync(descriptor, bytes);
    } finally {
      closeSync(descriptor);
    }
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
      // No hard links here: still refuses to overwrite, though not in one step.
      try {
        copyFileSync(staged, path, constants.COPYFILE_EXCL);
      } catch (copy) {
        if ((copy as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
        throw copy;
      }
    }
    return undefined;
  } finally {
    rmSync(staged, { force: true });
  }
}
