import { describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import type { LiveEvent } from '../../src/live/live-contract.js';
import { LiveEventLog, parseCursor } from '../../src/live/live-event-log.js';
import { LiveSession, withMotionOff } from '../../src/live/live-session.js';

const T0 = new Date('2026-12-15T10:00:00.000Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

const HERO = { type: 'hero', id: 'intro', title: 'Quarterly review', description: 'Built live.' };
const CALLOUT = {
  type: 'callout',
  id: 'note',
  tone: 'info',
  title: 'Heads up',
  text: 'Numbers are draft.',
};
const TEXT = { type: 'text', id: 'body', text: 'The quarter closed above plan.' };

function start(extra: Partial<Parameters<typeof LiveSession.start>[0]> = {}) {
  return LiveSession.start({
    id: 'session-aaaaaaaaaaaa',
    owner: 'alice',
    now: T0,
    theme: 'swiss-clean',
    ...extra,
  });
}

function add(session: LiveSession, block: unknown, key: string, now = at(1)) {
  return session.update(
    {
      sessionId: session.id,
      baseRevision: session.revision,
      ops: [{ op: 'add', path: '/blocks/-', value: block }],
      idempotencyKey: key,
    },
    now,
  );
}

describe('LiveSession', () => {
  it('starts at revision 0 with ordered start events and no page yet', () => {
    const session = start();
    expect(session.revision).toBe(0);
    expect(session.page('final')).toBeUndefined();
    const replay = session.events.since(0);
    expect(replay.kind).toBe('events');
    expect(replay.kind === 'events' && replay.events.map((e) => [e.seq, e.type])).toEqual([
      [1, 'session.started'],
      [2, 'layout.planned'],
    ]);
  });

  it('commits three blocks in order and finishes with exactly compile(spec)', () => {
    const session = start();
    const seen: LiveEvent[] = [];
    session.subscribe((event) => {
      if (event.type !== 'closed') seen.push(event);
    });
    for (const [index, block] of [HERO, CALLOUT, TEXT].entries()) {
      const outcome = add(session, block, `k${index}`);
      expect(outcome).toMatchObject({ ok: true, revision: index + 1, changed: true });
    }
    const committed = seen.filter((e) => e.type === 'block.committed');
    expect(committed.map((e) => [e.key, e.revision, e.index])).toEqual([
      ['intro', 1, 0],
      ['note', 2, 1],
      ['body', 3, 2],
    ]);
    const seqs = seen.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    // No event carries content.
    expect(JSON.stringify(seen)).not.toContain('Quarterly review');

    const snapshot = session.snapshot({ includeSpec: true });
    if ('ok' in snapshot) throw new Error('snapshot refused');
    const page = session.finalize(at(2));
    if ('ok' in page) throw new Error('finalize refused');
    expect(page.hash).toBe(compile(snapshot.spec).hash);
    expect(page.html).toBe(compile(snapshot.spec).html);
    session.complete(at(2), page.hash);
    expect(session.status).toBe('completed');
  });

  it('refuses a stale baseRevision and leaves the spec alone', () => {
    const session = start();
    add(session, HERO, 'a');
    const stale = session.update(
      {
        sessionId: session.id,
        baseRevision: 0,
        ops: [{ op: 'add', path: '/blocks/-', value: TEXT }],
        idempotencyKey: 'b',
      },
      at(2),
    );
    expect(stale).toMatchObject({ ok: false, code: 'LIVE_CONFLICT', revision: 1 });
    expect(session.revision).toBe(1);
  });

  it('rejects an invalid patch atomically with diagnostics', () => {
    const session = start();
    add(session, HERO, 'a');
    const before = session.events.latestSeq;
    const rejected = session.update(
      {
        sessionId: session.id,
        baseRevision: 1,
        ops: [
          { op: 'add', path: '/blocks/-', value: TEXT },
          { op: 'add', path: '/blocks/-', value: { type: 'no-such-block' } },
        ],
        idempotencyKey: 'bad',
      },
      at(2),
    );
    expect(rejected).toMatchObject({ ok: false, code: 'LIVE_REJECTED', revision: 1 });
    expect((rejected as { diagnostics: unknown[] }).diagnostics.length).toBeGreaterThan(0);
    expect(session.revision).toBe(1);
    expect(session.events.latestSeq).toBe(before);
    // A missing patch target is refused too, before validation.
    const missing = session.update(
      {
        sessionId: session.id,
        baseRevision: 1,
        ops: [{ op: 'remove', path: '/blocks/@ghost' }],
        idempotencyKey: 'ghost',
      },
      at(2),
    );
    expect(missing).toMatchObject({ ok: false, code: 'LIVE_REJECTED' });
  });

  it('replays a duplicate update by key and refuses the key for different ops', () => {
    const session = start();
    const first = add(session, HERO, 'same');
    const again = session.update(
      {
        sessionId: session.id,
        baseRevision: 0,
        ops: [{ op: 'add', path: '/blocks/-', value: HERO }],
        idempotencyKey: 'same',
      },
      at(3),
    );
    expect(again).toEqual({ ...first, replayed: true });
    expect(session.revision).toBe(1);
    const reused = session.update(
      {
        sessionId: session.id,
        baseRevision: 1,
        ops: [{ op: 'add', path: '/blocks/-', value: TEXT }],
        idempotencyKey: 'same',
      },
      at(3),
    );
    expect(reused).toMatchObject({ ok: false, code: 'LIVE_CONFLICT' });
  });

  it('emits replaced and removed events with block ids', () => {
    const session = start();
    add(session, HERO, 'a');
    add(session, TEXT, 'b');
    session.update(
      {
        sessionId: session.id,
        baseRevision: 2,
        ops: [
          { op: 'replace', path: '/blocks/@body/text', value: 'Revised.' },
          { op: 'remove', path: '/blocks/@intro' },
        ],
        idempotencyKey: 'c',
      },
      at(2),
    );
    const replay = session.events.since(0);
    const types =
      replay.kind === 'events'
        ? replay.events.slice(-3).map((e) => `${e.type}:${e.key ?? ''}`)
        : [];
    expect(types).toEqual(['layout.planned:', 'block.removed:intro', 'block.replaced:body']);
  });

  it('reports a no-op update without a new revision', () => {
    const session = start();
    add(session, HERO, 'a');
    const noop = session.update(
      {
        sessionId: session.id,
        baseRevision: 1,
        ops: [{ op: 'test', path: '/blocks/0/id', value: 'intro' }],
        idempotencyKey: 't',
      },
      at(2),
    );
    expect(noop).toMatchObject({ ok: true, changed: false, revision: 1 });
  });

  it('emits media status reports after the commit', () => {
    const session = start();
    const outcome = session.update(
      {
        sessionId: session.id,
        baseRevision: 0,
        ops: [
          {
            op: 'add',
            path: '/blocks/-',
            value: { type: 'image', id: 'shot', src: 'assets/a.png', alt: 'A' },
          },
        ],
        idempotencyKey: 'm',
        media: [{ key: 'shot', state: 'pending' }],
      },
      at(1),
    );
    expect(outcome).toMatchObject({ ok: true });
    const replay = session.events.since(0);
    expect(replay.kind === 'events' && replay.events.at(-1)).toMatchObject({
      type: 'media.status',
      key: 'shot',
      media: 'pending',
    });
    const bad = session.update(
      {
        sessionId: session.id,
        baseRevision: 1,
        ops: [],
        idempotencyKey: 'n',
        media: [{ key: 'x', state: 'loaded' } as never],
      },
      at(1),
    );
    expect(bad).toMatchObject({ ok: false, code: 'LIVE_BAD_REQUEST' });
  });

  it('cancels: terminal, revokes viewers, refuses updates and finish', () => {
    const session = start();
    add(session, HERO, 'a');
    const closed: string[] = [];
    session.subscribe((event) => closed.push(event.type));
    const epoch = session.viewerEpoch;
    expect(session.cancel(at(2))).toBeUndefined();
    expect(session.status).toBe('cancelled');
    expect(session.viewerEpoch).toBe(epoch + 1);
    expect(closed).toEqual(['session.cancelled', 'closed']);
    expect(add(session, TEXT, 'b')).toMatchObject({ ok: false, code: 'LIVE_CLOSED' });
    expect(session.finalize(at(3))).toMatchObject({ ok: false, code: 'LIVE_CLOSED' });
    expect(session.cancel(at(3))).toMatchObject({ code: 'LIVE_CLOSED' });
  });

  it('disables live publication but still finishes an ordinary page', () => {
    const session = start();
    add(session, HERO, 'a');
    expect(session.disable(at(2))).toBeUndefined();
    expect(session.status).toBe('disabled');
    expect(session.viewable()).toBe(false);
    expect(add(session, TEXT, 'b')).toMatchObject({ ok: false, code: 'LIVE_CLOSED' });
    const page = session.finalize(at(3));
    expect('html' in page).toBe(true);
  });

  it('expires after its ttl', () => {
    const session = start({ ttlSeconds: 60 });
    expect(add(session, HERO, 'a', at(61))).toMatchObject({ ok: false, code: 'LIVE_CLOSED' });
    expect(session.status).toBe('expired');
  });

  it('refuses finish before the first commit', () => {
    expect(start().finalize(at(1))).toMatchObject({ ok: false, code: 'LIVE_REJECTED' });
  });

  it('restores from state and keeps numbering', () => {
    const session = start();
    add(session, HERO, 'a');
    const restored = LiveSession.restore(session.state());
    expect(restored.revision).toBe(1);
    expect(restored.events.since(1)).toEqual({
      kind: 'reset',
      latestSeq: session.events.latestSeq,
    });
    expect(add(restored, TEXT, 'b')).toMatchObject({ ok: true, revision: 2 });
    expect(restored.events.latestSeq).toBeGreaterThan(session.events.latestSeq);
  });

  it('compiles a motion-off preview without touching the final page', () => {
    const session = start();
    add(session, HERO, 'a');
    const still = session.page('still');
    const final = session.page('final');
    expect(still?.html).not.toBe(final?.html);
    expect(still?.html).toContain('data-motion="none"');
    expect(withMotionOff({ version: 1, theme: { preset: 'x' } })).toEqual({
      version: 1,
      theme: { preset: 'x', tokens: { 'motion-policy': 'none' } },
    });
  });
});

describe('LiveEventLog', () => {
  it('replays after a cursor and resets after eviction or a future cursor', () => {
    const log = new LiveEventLog(3);
    for (let index = 0; index < 5; index += 1)
      log.append({ type: 'block.committed', revision: index, at: '' });
    expect(log.since(5)).toEqual({ kind: 'events', events: [] });
    const recent = log.since(3);
    expect(recent.kind === 'events' && recent.events.map((e) => e.seq)).toEqual([4, 5]);
    expect(log.since(2).kind).toBe('events');
    expect(log.since(1)).toEqual({ kind: 'reset', latestSeq: 5 });
    expect(log.since(9)).toEqual({ kind: 'reset', latestSeq: 5 });
  });

  it('parses Last-Event-ID strictly', () => {
    expect(parseCursor('12')).toBe(12);
    expect(parseCursor(' 7 ')).toBe(7);
    expect(parseCursor('-1')).toBe(0);
    expect(parseCursor('1e3')).toBe(0);
    expect(parseCursor(null)).toBe(0);
  });
});
