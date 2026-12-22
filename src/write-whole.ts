/**
 * Writing an output file the way a plain write would, without readers ever
 * seeing half of it: a link's target is updated, an existing file keeps its
 * mode, and a pipe or device is written into, never replaced. A write into one
 * may block for ever, so nothing listens for signals or stays staged while it
 * does. Elsewhere an interrupt, termination or hang-up signal removes the staged file. A hard kill leaves it
 * (`.ak-render-<random>`); it is not removed later, because nothing proves that
 * a file of that name is not another run's work in progress.
 */

import { randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  fstatSync,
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
import { constants as osConstants, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** Staged files of this process that a signal must not leave behind. */
const staging = new Set<string>();
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Remove what is staged, then let the signal do what it would have done. */
function interrupted(signal: NodeJS.Signals): void {
  for (const partial of staging) rmSync(partial, { force: true });
  staging.clear();
  stopListening();
  if (process.listenerCount(signal) > 0) return;
  try {
    process.kill(process.pid, signal);
  } catch {
    process.exit(128 + (osConstants.signals[signal] ?? 0)); // Windows cannot send SIGHUP.
  }
}

/**
 * This package's own signal listeners. Any other listener is the host
 * program's, which then decides what the signal does.
 */
export const ownSignalListeners = new Set<unknown>([interrupted]);

function stopListening(): void {
  for (const signal of SIGNALS) process.off(signal, interrupted);
}

function watch(partial: string): void {
  staging.add(partial);
  for (const signal of SIGNALS) {
    if (!process.listeners(signal).includes(interrupted)) process.on(signal, interrupted);
  }
}

/** Remove a staged file and give signals their default at once. */
function drop(partial: string): void {
  rmSync(partial, { force: true });
  staging.delete(partial);
  if (staging.size === 0) stopListening();
}

/** Whether `out` is a pipe or device: it cannot be renamed over, only written into. */
export function isPipeOrDevice(out: string): boolean {
  // Follows links, so /dev/stdout on a pipe is seen as the pipe.
  const found = statSync(out, { throwIfNoEntry: false });
  return found !== undefined && !found.isFile() && !found.isDirectory();
}

/**
 * A signal that arrived during a synchronous write is delivered on the next
 * turn of the event loop, so the listeners stay until then; removed at once,
 * it would be lost and the process would carry on.
 */
function release(partial: string): void {
  staging.delete(partial);
  setImmediate(() => {
    if (staging.size === 0) stopListening();
  });
}

/** Whether writing to `out` writes into this process's standard output. */
export function isStandardOutput(out: string): boolean {
  try {
    const found = statSync(out);
    const stdout = fstatSync(1);
    return found.dev === stdout.dev && found.ino === stdout.ino;
  } catch {
    return false; // No such file, or no standard output: not the same one.
  }
}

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
  const found = statSync(out, { throwIfNoEntry: false });
  // A pipe or device cannot be filled by position either. A directory is left
  // to the rename, which refuses it.
  const direct = isPipeOrDevice(out);
  const target = direct ? out : linkTarget(out);
  if (found?.isFile() === true) {
    // A rename would replace what a plain write may not touch. No write bit at
    // all is refused even for an administrator, who passes the access check.
    if ((found.mode & 0o222) === 0) throw new Error(`EACCES: ${out} is read-only`);
    accessSync(target, constants.W_OK);
  }
  const partial = join(direct ? tmpdir() : dirname(target), `.ak-render-${randomUUID()}${suffix}`);
  watch(partial);
  try {
    closeSync(openSync(partial, 'wx', found === undefined ? 0o666 : 0o600));
  } catch (error) {
    release(partial);
    throw error;
  }
  return {
    partial,
    commit() {
      const { size } = statSync(partial);
      if (direct) {
        const bytes = readFileSync(partial);
        drop(partial);
        writeFileSync(out, bytes);
      } else {
        if (found !== undefined) chmodSync(partial, found.mode & 0o7777);
        renameSync(partial, target);
      }
      return size;
    },
    discard: () => {
      rmSync(partial, { force: true });
      release(partial);
    },
  };
}

export function writeWhole(out: string, bytes: Uint8Array, suffix?: string): void {
  // The bytes are already here: nothing to stage, and nothing to leave behind.
  if (isPipeOrDevice(out)) {
    writeFileSync(out, bytes);
    return;
  }
  const staged = stageOutput(out, suffix);
  try {
    writeFileSync(staged.partial, bytes);
    staged.commit();
  } finally {
    staged.discard();
  }
}
