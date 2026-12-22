/**
 * What stops a file in the folder from validating. Validation takes time in
 * proportion to the file, so it runs in worker threads (small files apart from
 * large ones, which then delay only each other), only the first problems are
 * kept with their total, and the answer is kept until the file changes.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Diagnostic } from '../../diagnostics.js';
import { prepareDocumentSpec } from '../../document/document-spec.js';

export interface Problems {
  /** The first errors; `total` counts them all. */
  list: Diagnostic[];
  total: number;
  /** The `meta.title` of a file that validates. */
  title?: string;
}

export interface ProblemCheck {
  /** Set once the file has been read. */
  done?: Problems;
  wait: Promise<Problems>;
}

export interface ProblemChecker {
  check(path: string): ProblemCheck;
  /** Whether the file as it is now has been checked and validates. */
  valid(path: string): boolean;
  /** Whether it has been checked and does not. */
  invalid(path: string): boolean;
  /** Changes whenever the file does; empty when there is no file. */
  stamp(path: string): string;
  /** The checks still running. */
  pending(): Promise<Problems>[];
  close(): Promise<void>;
}

const SHOWN = 20;
/** Above this the studio's server thread leaves parsing to a worker. */
export const LARGE_BYTES = 64 * 1024;
const NONE: Problems = { list: [], total: 0 };

/** Validate one file, on the calling thread. */
export function readProblems(file: string): Problems {
  try {
    const checked = prepareDocumentSpec(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
    if (checked.ok) {
      const title = (checked.spec as { meta?: { title?: unknown } }).meta?.title;
      return typeof title === 'string' ? { ...NONE, title } : NONE;
    }
    const errors = checked.diagnostics.filter((item) => item.severity === 'error');
    return { list: errors.slice(0, SHOWN), total: errors.length };
  } catch {
    // Gone or unreadable since it was listed; the store reports that itself.
    return NONE;
  }
}

/**
 * `worker` is the built worker script. Run from source, where there is none,
 * files are validated on the calling thread.
 */
export function createProblemChecker(
  root: string,
  worker = new URL('./docs-problems-worker.js', import.meta.url),
): ProblemChecker {
  interface Lane {
    thread: Worker;
    jobs: Map<number, (found: Problems | undefined) => void>;
  }
  const threaded = existsSync(worker);
  const lanes = new Map<string, Lane>();
  const known = new Map<string, ProblemCheck & { stamp: string }>();
  const running = new Set<Promise<Problems>>();
  let sequence = 0;

  const drop = (name: string, lane: Lane) => {
    if (lanes.get(name) === lane) lanes.delete(name);
    for (const settle of lane.jobs.values()) settle(undefined);
    lane.jobs.clear();
  };

  function lane(name: string): Lane {
    const existing = lanes.get(name);
    if (existing) return existing;
    const made: Lane = { thread: new Worker(worker), jobs: new Map() };
    made.thread.unref();
    made.thread.on('message', ({ job, found }: { job: number; found: Problems }) => {
      made.jobs.get(job)?.(found);
      made.jobs.delete(job);
    });
    made.thread.on('error', () => drop(name, made));
    made.thread.on('exit', () => drop(name, made));
    lanes.set(name, made);
    return made;
  }

  function stamp(path: string): string {
    try {
      const { mtimeMs, ctimeMs, size, ino } = statSync(join(root, path));
      return `${mtimeMs}:${ctimeMs}:${size}:${ino}`;
    } catch {
      return '';
    }
  }

  function check(path: string): ProblemCheck {
    const now = stamp(path);
    const cached = known.get(path);
    if (cached && cached.stamp === now) return cached;
    const file = join(root, path);
    if (!threaded || now === '') {
      const done = readProblems(file);
      const entry = { stamp: now, done, wait: Promise.resolve(done) };
      known.set(path, entry);
      return entry;
    }
    const to = lane(statSync(file).size > LARGE_BYTES ? 'large' : 'small');
    const job = ++sequence;
    const entry = { stamp: now } as ProblemCheck & { stamp: string };
    entry.wait = new Promise<Problems>((resolve) => {
      to.jobs.set(job, (found) => {
        running.delete(entry.wait);
        if (found) entry.done = found;
        // A worker that died says nothing about the file; ask again next time.
        else if (known.get(path) === entry) known.delete(path);
        resolve(found ?? NONE);
      });
    });
    running.add(entry.wait);
    known.set(path, entry);
    to.thread.postMessage({ job, file });
    return entry;
  }

  return {
    check,
    valid: (path) => {
      const found = known.get(path);
      return found?.done?.total === 0 && found.stamp === stamp(path);
    },
    invalid: (path) => {
      const found = known.get(path);
      return (found?.done?.total ?? 0) > 0 && found?.stamp === stamp(path);
    },
    stamp,
    pending: () => [...running],
    close: async () => {
      await Promise.all([...lanes.values()].map((one) => one.thread.terminate()));
    },
  };
}
