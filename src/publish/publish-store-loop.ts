/**
 * Store, read back, compare: the only way `publish` learns that a page is
 * really there. A write that throws, a read that times out, a missing object
 * or bytes whose SHA-256 differs all count as one failed attempt, and the
 * loop stops at the attempt cap or the call's deadline, whichever comes first.
 */

import { sha256Hex } from '../hash.js';
import type { PublishFailureInit } from './publish-failure.js';
import type { PublishArtifact, PublishStore, StoredPublication } from './publish-types.js';

export class PhaseTimeout extends Error {
  override readonly name = 'PhaseTimeout';
}

/**
 * A typed failure a store raises from `put`, such as a readback mismatch or a
 * lost alias promotion, instead of the generic STORAGE_UNAVAILABLE. A `final`
 * one is not retried: trying again cannot change the answer.
 */
export class StoreRefusal extends Error {
  override readonly name = 'StoreRefusal';
  constructor(
    readonly phase: 'store' | 'verify',
    readonly init: PublishFailureInit,
    readonly final = false,
  ) {
    super(init.message);
  }
}

/** Race `work` against a ceiling. The work is not cancelled, only no longer awaited. */
export async function withCeiling<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ceiling = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PhaseTimeout()), Math.max(ms, 0));
  });
  try {
    return await Promise.race([work, ceiling]);
  } finally {
    clearTimeout(timer);
  }
}

export async function artifactHashOf(html: string): Promise<string> {
  return `sha256:${await sha256Hex(html)}`;
}

/** Readback of one stored page: does it hold exactly `expected`? */
export async function verifyStored(
  store: PublishStore,
  stored: StoredPublication,
  expected: string,
  ceilingMs: number,
): Promise<PublishFailureInit | undefined> {
  let read: string | undefined;
  try {
    read = await withCeiling(store.read(stored), ceilingMs);
  } catch (error) {
    return error instanceof PhaseTimeout
      ? { code: 'TIMEOUT', message: 'reading the stored page back took too long' }
      : { code: 'VERIFY_FAILED', message: 'the stored page could not be read back' };
  }
  if (read === undefined) {
    return { code: 'VERIFY_FAILED', message: 'the stored page was not found on readback' };
  }
  if ((await artifactHashOf(read)) !== expected) {
    return { code: 'VERIFY_FAILED', message: 'the stored bytes do not match the compiled page' };
  }
  return undefined;
}

export interface StoreLoopLimits {
  attempts: number;
  storeMs: number;
  verifyMs: number;
  /** Milliseconds left in the whole call, read before each attempt. */
  remaining: () => number;
}

export type StoreLoopOutcome =
  | { ok: true; stored: StoredPublication; attempts: number }
  | { ok: false; phase: 'store' | 'verify'; failure: PublishFailureInit; attempts: number };

export async function storeAndVerify(
  store: PublishStore,
  artifact: PublishArtifact,
  limits: StoreLoopLimits,
): Promise<StoreLoopOutcome> {
  let last: { phase: 'store' | 'verify'; failure: PublishFailureInit } = {
    phase: 'store',
    failure: { code: 'TIMEOUT', message: 'no time was left to store the page' },
  };
  let attempts = 0;
  while (attempts < limits.attempts && limits.remaining() > 0) {
    attempts += 1;
    let stored: StoredPublication;
    try {
      stored = await withCeiling(store.put(artifact), Math.min(limits.storeMs, limits.remaining()));
    } catch (error) {
      if (error instanceof StoreRefusal) {
        last = { phase: error.phase, failure: error.init };
        if (error.final) break;
        continue;
      }
      last = {
        phase: 'store',
        failure:
          error instanceof PhaseTimeout
            ? { code: 'TIMEOUT', message: 'storing the page took too long; no URL was issued' }
            : {
                code: 'STORAGE_UNAVAILABLE',
                message: 'the page compiled but could not be stored; no URL was issued',
              },
      };
      continue;
    }
    const mismatch = await verifyStored(
      store,
      stored,
      artifact.artifactHash,
      Math.min(limits.verifyMs, Math.max(limits.remaining(), 1)),
    );
    if (mismatch === undefined) return { ok: true, stored, attempts };
    last = { phase: 'verify', failure: mismatch };
  }
  return { ok: false, ...last, attempts };
}
