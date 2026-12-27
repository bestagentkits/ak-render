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
  writeSync,
} from 'node:fs';
import { constants as osConstants, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isatty } from 'node:tty';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** What to do at a signal; `hosted` says the host program listens for it too. */
export type SignalSubscriber = (signal: NodeJS.Signals, hosted: boolean) => void;

const subscribers = new Set<SignalSubscriber>();

/** The package's one listener for each signal, however many wait on it. */
function dispatch(signal: NodeJS.Signals): void {
  // Asked now, first in line: a host's `once` listener is gone once it has run.
  const hosted = process.listeners(signal).some((listener) => listener !== dispatch);
  for (const subscriber of [...subscribers]) subscriber(signal, hosted);
}

/** Hear SIGINT, SIGTERM and SIGHUP until the returned function is called. */
export function subscribeSignals(subscriber: SignalSubscriber): () => void {
  subscribers.add(subscriber);
  for (const signal of SIGNALS) {
    if (!process.listeners(signal).includes(dispatch)) process.prependListener(signal, dispatch);
  }
  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size === 0) for (const signal of SIGNALS) process.off(signal, dispatch);
  };
}

/**
 * Let a received signal end the process, unless it is the host program's to
 * handle or something here still listens for it and will end it later. Returns
 * whether the signal was sent.
 */
export function endBySignal(signal: NodeJS.Signals, hosted: boolean): boolean {
  if (hosted || process.listenerCount(signal) > 0) return false;
  try {
    process.kill(process.pid, signal);
  } catch {
    process.exit(128 + (osConstants.signals[signal] ?? 0)); // Windows cannot send SIGHUP.
  }
  return true;
}

/** Staged files of this process that a signal must not leave behind. */
const staging = new Set<string>();
let unsubscribe: (() => void) | undefined;

/** Remove every staged file at once, for a process about to be ended. */
export function removeStaged(): void {
  for (const partial of staging) rmSync(partial, { force: true });
}

/**
 * Remove what is staged, then let the signal do what it would have done. The
 * names stay known until released, so one written again can be removed again.
 */
function interrupted(signal: NodeJS.Signals, hosted: boolean): void {
  removeStaged();
  stopListening();
  endBySignal(signal, hosted);
}

function stopListening(): void {
  unsubscribe?.();
  unsubscribe = undefined;
}

function watch(partial: string): void {
  staging.add(partial);
  unsubscribe ??= subscribeSignals(interrupted);
}

/** Remove a staged file and give signals their default at once. */
function drop(partial: string): void {
  rmSync(partial, { force: true });
  staging.delete(partial);
  if (staging.size === 0) stopListening();
}

/**
 * The descriptor `out` names, as /dev/stdout, /dev/fd/N and links to them do.
 * Read from the names along the way: on macOS what `stat` says of such a name
 * does not match what the descriptor itself says, and nothing can be renamed
 * over it.
 */
function descriptorNamed(out: string): number | undefined {
  // The CLI also uses this spelling for PDF --out - on Windows.
  if (out === '/dev/stdout') return 1;
  let at = resolve(out);
  try {
    for (let hops = 0; hops < 40; hops += 1) {
      if (at === '/dev/stdout') return 1;
      if (at === '/dev/stderr') return 2;
      const named = /^\/(?:dev|proc\/(?:self|thread-self))\/fd\/(\d+)$/u.exec(at);
      if (named) return Number(named[1]);
      if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() !== true) break;
      at = resolve(dirname(at), readlinkSync(at));
    }
  } catch {
    // Unreadable on the way: not a name for a descriptor.
  }
  return undefined;
}

/** Longest pause before asking a full pipe again. */
const RETRY_MS = 50;

/**
 * Write every byte to an open descriptor. It may be non-blocking (macOS shares
 * a pipe's flags with whoever writes it, Node with a child's socket), so a full
 * one answers EAGAIN after taking a part: wait, asleep, and go on.
 */
function writeDescriptor(descriptor: number, bytes: Uint8Array): void {
  const asleep = new Int32Array(new SharedArrayBuffer(4));
  let pause = 1;
  for (let at = 0; at < bytes.length; ) {
    try {
      at += writeSync(descriptor, bytes, at, bytes.length - at);
      pause = 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
      Atomics.wait(asleep, 0, 0, pause);
      pause = Math.min(pause * 2, RETRY_MS);
    }
  }
}

/**
 * `writeFileSync` for a name the caller chose. A name for an open descriptor is
 * written through the descriptor: opening it again would truncate what a shell
 * appends to or shares, and a socket cannot be opened at all.
 */
export function writeNamed(out: string, data: string | Uint8Array): void {
  const descriptor = descriptorNamed(out);
  if (descriptor === undefined) writeFileSync(out, data);
  else writeDescriptor(descriptor, typeof data === 'string' ? Buffer.from(data) : data);
}

/**
 * Whether `out` is standard output and standard error goes to the same file or
 * pipe, so that anything said on either would end up inside what was written.
 */
export function takesStandardError(out: string): boolean {
  return isStandardOutput(out) && standardStreamsMerged();
}

/** The shell joined both streams to one pipe or file, e.g. with 2>&1. */
export function standardStreamsMerged(): boolean {
  try {
    if (isatty(2)) return false;
    const [stdout, stderr] = [fstatSync(1), fstatSync(2)];
    return stdout.dev === stderr.dev && stdout.ino === stderr.ino;
  } catch {
    return false;
  }
}

/**
 * Whether `out` is a pipe, a device or a name for an open descriptor: it cannot
 * be renamed over, only written into.
 */
export function isPipeOrDevice(out: string): boolean {
  if (descriptorNamed(out) !== undefined) return true;
  // Follows links, so a link to a pipe is seen as the pipe.
  const found = statSync(out, { throwIfNoEntry: false });
  return found !== undefined && !found.isFile() && !found.isDirectory();
}

/**
 * A signal that arrived during a synchronous write is delivered when the event
 * loop next polls, so the listeners stay until then; removed at once, it would
 * be lost and the process would carry on. That takes two turns: a write made
 * from a poll callback reaches the first immediate before polling again.
 */
function release(partial: string): void {
  staging.delete(partial);
  setImmediate(() =>
    setImmediate(() => {
      if (staging.size === 0) stopListening();
    }),
  );
}

/** Whether writing to `out` writes into this process's standard output. */
export function isStandardOutput(out: string): boolean {
  try {
    const named = descriptorNamed(out);
    if (named === 1) return true;
    const found = named === undefined ? statSync(out) : fstatSync(named);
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
  // An open descriptor's file needs no permission of its own to be written.
  if (!direct && found?.isFile() === true) {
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
        writeNamed(out, bytes);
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
    writeNamed(out, bytes);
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
