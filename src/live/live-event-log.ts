/**
 * A bounded, ordered event buffer.
 *
 * Events get consecutive sequence numbers starting at 1. The buffer keeps the
 * newest `capacity` events; a reader asks for everything after the last
 * sequence it applied and gets either the missing events, in order, or
 * `reset` when some of them were already evicted, in which case it loads the
 * latest snapshot and continues from `latestSeq`.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import type { LiveEvent } from './live-contract.js';

export type ReplayResult =
  | { kind: 'events'; events: LiveEvent[] }
  /** Events after the cursor were evicted, or the cursor is from the future. */
  | { kind: 'reset'; latestSeq: number };

export class LiveEventLog {
  private readonly events: LiveEvent[] = [];
  private seq = 0;

  constructor(
    private readonly capacity: number,
    /** Resume numbering after a restart that lost the buffer itself. */
    startSeq = 0,
  ) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error('capacity must be >= 1');
    this.seq = startSeq;
  }

  get latestSeq(): number {
    return this.seq;
  }

  /** Oldest sequence still replayable, or latestSeq + 1 when empty. */
  get oldestSeq(): number {
    return this.events[0]?.seq ?? this.seq + 1;
  }

  append(event: Omit<LiveEvent, 'seq'>): LiveEvent {
    this.seq += 1;
    const stored: LiveEvent = { seq: this.seq, ...event };
    this.events.push(stored);
    if (this.events.length > this.capacity) this.events.shift();
    return stored;
  }

  /** Everything after `cursor` (0 = from the start). */
  since(cursor: number): ReplayResult {
    if (!Number.isInteger(cursor) || cursor < 0 || cursor > this.seq) {
      return { kind: 'reset', latestSeq: this.seq };
    }
    if (cursor === this.seq) return { kind: 'events', events: [] };
    if (cursor + 1 < this.oldestSeq) return { kind: 'reset', latestSeq: this.seq };
    return { kind: 'events', events: this.events.filter((event) => event.seq > cursor) };
  }
}

/**
 * The cursor an EventSource reconnect sends in `Last-Event-ID`, or a `cursor`
 * query parameter. Anything that is not a plain non-negative integer reads as
 * "no cursor" (0): the reader then replays from the start or resets.
 */
export function parseCursor(value: string | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const trimmed = value.trim();
  if (!/^(?:0|[1-9][0-9]{0,15})$/u.test(trimmed)) return 0;
  return Number(trimmed);
}
