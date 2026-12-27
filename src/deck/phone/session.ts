/**
 * One in-memory presenter, one invitation and at most one phone. Only the
 * loopback side can invite, confirm, share notes or revoke. The phone gets
 * an explicit projection of the stage, never the source or the presenter.
 */
import { randomBytes, randomInt } from 'node:crypto';

export const INVITE_MS = 60_000;
export const PAIR_MS = 2 * 60 * 60_000;
const FRESH_MS = 3_000;
const COMMAND_MS = 1_500;

export const ticket = (): string => randomBytes(32).toString('base64url');
type Input = Record<string, unknown>;

interface Snapshot {
  revision: number;
  slide: number;
  count: number;
  step: number;
  steps: number;
  elapsed: string;
  remaining: string;
  running: boolean;
  notes?: string;
}

interface Move {
  op: 'next' | 'back' | 'timer' | 'jump';
  to?: number;
  revision: number;
  until: number;
}

interface Pair {
  id: string;
  phase: 'invited' | 'pending' | 'active';
  until: number;
  invite?: string;
  key?: string;
  code?: string;
  share: boolean;
  lastSeen?: number;
  snapshot?: Snapshot;
  permit?: { key: string; revision: number; until: number };
  move?: Move;
  dispatched?: boolean;
}

export class Refused extends Error {
  constructor(readonly status: number) {
    super('Phone request refused');
  }
}

function readSnapshot(body: Input, share: boolean): Snapshot {
  const { revision, slide, count, step, steps, elapsed, remaining, running, notes } = body;
  const integer = (n: unknown): n is number =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (
    !integer(revision) ||
    !integer(slide) ||
    !integer(count) ||
    slide === 0 ||
    slide > count ||
    !integer(step) ||
    !integer(steps) ||
    step > steps ||
    typeof elapsed !== 'string' ||
    typeof remaining !== 'string' ||
    typeof running !== 'boolean'
  )
    throw new Refused(400);
  return {
    revision,
    slide,
    count,
    step,
    steps,
    elapsed,
    remaining,
    running,
    ...(share && typeof notes === 'string' ? { notes } : {}),
  };
}

export class PhoneSession {
  private pair: Pair | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  private current(): Pair | undefined {
    if (this.pair && this.now() >= this.pair.until) this.pair = undefined;
    return this.pair;
  }

  /** Called on the private listener only. Approval is bound to the displayed request. */
  host(body: Input) {
    const now = this.now();
    let pair = this.current();
    if (body.op === 'invite' && !pair) {
      const invite = ticket();
      this.pair = { id: ticket(), phase: 'invited', until: now + INVITE_MS, share: false, invite };
      return { id: this.pair.id, phase: this.pair.phase, until: this.pair.until, invite };
    }
    if (!pair) return { phase: 'idle' };
    if (body.id !== pair.id) throw new Refused(409);
    if (body.op === 'revoke') {
      this.pair = undefined;
      return { phase: 'idle' };
    }
    if (body.op === 'approve') {
      if (pair.phase !== 'pending' || body.code !== pair.code) throw new Refused(409);
      pair = {
        id: pair.id,
        phase: 'active',
        until: now + PAIR_MS,
        key: pair.key as string,
        share: false,
      };
      this.pair = pair;
    } else if (body.op === 'share') {
      if (pair.phase !== 'active' || typeof body.share !== 'boolean') throw new Refused(409);
      pair.share = body.share;
    } else if (body.op !== 'sync') throw new Refused(400);

    const { phase, id, until, share } = pair;
    if (phase !== 'active') return { phase, id, until, code: pair.code };
    const snapshot = readSnapshot(body, share);
    if (pair.snapshot && snapshot.revision < pair.snapshot.revision) throw new Refused(409);
    pair.snapshot = snapshot;
    pair.lastSeen = now;
    // Deliver once. A later heartbeat acknowledges the result, even when
    // the presenter rejected it after a local move or at the end of the deck.
    const move = pair.move;
    delete pair.move;
    delete pair.dispatched;
    if (move && move.until > now && move.revision === snapshot.revision) {
      pair.dispatched = true;
      return { phase, id, until, share, move };
    }
    return { phase, id, until, share };
  }

  /** Spend the invitation immediately. The returned key can only wait for approval. */
  join(invite: string) {
    const pair = this.current();
    if (pair?.phase !== 'invited' || pair.invite !== invite) throw new Refused(403);
    delete pair.invite;
    pair.phase = 'pending';
    pair.key = ticket();
    pair.code = randomInt(1_000_000).toString().padStart(6, '0');
    return { phase: pair.phase, key: pair.key, code: pair.code, until: pair.until };
  }

  phone(key: string, body: Input) {
    const pair = this.current();
    if (!pair || !key || pair.key !== key) throw new Refused(403);
    const { phase, snapshot, until } = pair;
    const now = this.now();
    if (phase === 'pending' && body.op === 'sync') return { phase, code: pair.code, until };
    if (phase !== 'active' || !snapshot) throw new Refused(403);
    if (pair.lastSeen === undefined || now - pair.lastSeen >= FRESH_MS) {
      delete pair.permit;
      throw new Refused(503);
    }
    if (pair.move || pair.dispatched) {
      if (body.op === 'sync') return { phase: 'moving' };
      throw new Refused(409);
    }
    const { op, to } = body;
    if (op === 'sync') {
      // A command proves it was composed from the latest phone view. A
      // reconnect obtains a new permit and cannot play a queued tap back.
      pair.permit = { key: ticket(), revision: snapshot.revision, until: now + FRESH_MS };
      return { phase, snapshot, permit: pair.permit.key, until };
    }
    const { permit } = pair;
    if (
      !permit ||
      permit.key !== body.permit ||
      permit.until <= now ||
      permit.revision !== snapshot.revision
    ) {
      throw new Refused(409);
    }
    if (op !== 'next' && op !== 'back' && op !== 'timer' && op !== 'jump') throw new Refused(400);
    if (
      op === 'jump' &&
      (typeof to !== 'number' || !Number.isInteger(to) || to < 1 || to > snapshot.count)
    ) {
      throw new Refused(400);
    }
    delete pair.permit;
    pair.move = {
      op,
      ...(op === 'jump' ? { to: to as number } : {}),
      revision: snapshot.revision,
      until: Math.min(now + COMMAND_MS, until),
    };
    return { phase: 'moving' };
  }
}
