import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { run } from '../../src/cli.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { privateAddress } from '../../src/deck/phone/server.js';
import { INVITE_MS, PAIR_MS, PhoneSession, Refused } from '../../src/deck/phone/session.js';
import { compilePresenterDeck } from '../../src/deck/presenter/compile-presenter.js';
import { rehearsalDeck } from '../helpers/presenter-deck.js';

const view = {
  slide: 1,
  count: 3,
  step: 0,
  steps: 0,
  revision: 1,
  elapsed: '0:00',
  remaining: '3:00',
  running: false,
  notes: 'first private note',
  source: 'source data',
};

function invite() {
  let now = 100_000;
  const session = new PhoneSession(() => now);
  const invitation = session.host({ op: 'invite' });
  if (!invitation.invite) throw new Error('Expected invitation');
  const { id } = invitation;
  const advance = (delta: number) => {
    now += delta;
  };
  const host = (op = 'sync', more: Record<string, unknown> = {}) =>
    session.host({ id, ...view, op, ...more });
  return { session, invitation: invitation.invite, id, host, advance };
}

function pair() {
  const invited = invite();
  const { session, invitation, host } = invited;
  const { code, key } = session.join(invitation);
  host('approve', { code });
  const phone = (op = 'sync', more: Record<string, unknown> = {}) =>
    session.phone(key, { op, ...more });
  return { ...invited, phone, key };
}

describe('LAN presentation pairing', () => {
  it('requires an explicit invitation, a single scan and a matching confirmation', () => {
    const { session, invitation, host } = invite();
    expect(() => session.join('unknown')).toThrow(Refused);
    const { key, code } = session.join(invitation);
    expect(() => session.join(invitation)).toThrow(Refused);
    expect(session.phone(key, { op: 'sync' }).snapshot).toBeUndefined();
    expect(() => session.phone(key, { op: 'next' })).toThrow(Refused);
    expect(() => host('approve', { code: 'wrong' })).toThrow(Refused);
    expect(() => host('share', { share: true })).toThrow(Refused);
    expect(() => session.host({ ...view, op: 'approve', id: 'other', code })).toThrow(Refused);
    expect(host('approve', { code }).phase).toBe('active');
    expect(() => host('approve', { code })).toThrow(Refused);
    expect(() => session.phone(invitation, { op: 'sync' })).toThrow(Refused);
    expect(() => session.phone('other', { op: 'sync' })).toThrow(Refused);
  });

  it('expires unused scans and pending confirmation at the original deadline', () => {
    const waiting = invite();
    waiting.advance(INVITE_MS);
    expect(() => waiting.session.join(waiting.invitation)).toThrow(Refused);
    const pending = invite();
    pending.advance(INVITE_MS - 1);
    const { key, code } = pending.session.join(pending.invitation);
    pending.advance(1);
    expect(pending.host('approve', { code }).phase).toBe('idle');
    expect(() => pending.session.phone(key, { op: 'sync' })).toThrow(Refused);
  });

  it('scopes a phone to one pairing, expires it and clears permissions on revoke', () => {
    const a = pair(),
      b = pair();
    expect(() => b.session.phone(a.key, { op: 'sync' })).toThrow(Refused);
    a.advance(PAIR_MS);
    expect(() => a.phone()).toThrow(Refused);
    b.host('share', { share: true });
    b.host('revoke');
    expect(() => b.phone()).toThrow(Refused);
    const again = b.session.host({ op: 'invite' });
    const { key, code } = b.session.join(again.invite as string);
    b.session.host({ ...view, id: again.id, op: 'approve', code });
    expect(b.session.phone(key, { op: 'sync' }).snapshot?.notes).toBeUndefined();
    expect(() => b.phone()).toThrow(Refused);
  });

  it('projects the minimum stage state and shares notes only while opted in', () => {
    const { host, phone } = pair();
    const { notes, source: _source, ...publicView } = view;
    expect(phone().snapshot).toEqual(publicView);
    host('share', { share: true });
    expect(phone().snapshot).toEqual({ ...publicView, notes });
    host('share', { share: false });
    expect(phone().snapshot).toEqual(publicView);
  });

  it('accepts a fresh command once and never applies it over a local change', () => {
    const { host, phone } = pair();
    const old = phone().permit;
    const { permit } = phone();
    expect(() => phone('next', { permit: old })).toThrow(Refused);
    for (const to of [0, 4, 1.5, '2', null])
      expect(() => phone('jump', { permit, to })).toThrow(Refused);
    expect(() => phone('approve', { permit })).toThrow(Refused);
    phone('jump', { permit, to: 2 });
    expect(() => phone('jump', { permit, to: 2 })).toThrow(Refused);
    expect(host().move).toMatchObject({ op: 'jump', to: 2, revision: 1 });
    expect(host().move).toBeUndefined();
    expect(() => phone('jump', { permit, to: 2 })).toThrow(Refused);
    const next = phone().permit;
    host('sync', { revision: 2 });
    expect(() => phone('next', { permit: next })).toThrow(Refused);
    phone('next', { permit: phone().permit });
    expect(host('sync', { revision: 3 }).move).toBeUndefined();
  });

  it('drops delayed commands and stops disclosing notes after the laptop goes away', () => {
    const { phone, host, advance } = pair();
    host('share', { share: true });
    phone('timer', { permit: phone().permit });
    advance(2000);
    expect(host().move).toBeUndefined();
    const { permit } = phone();
    advance(4000);
    expect(() => phone()).toThrow(Refused);
    host();
    expect(() => phone('timer', { permit })).toThrow(Refused);
    expect(phone().snapshot?.notes).toBe(view.notes);
  });
});

describe('LAN opt-in', () => {
  it('opens no listener when rendering a web deck or an ordinary presenter', () => {
    const listen = vi.spyOn(Object.getPrototypeOf(createServer()), 'listen');
    try {
      for (const fn of [compileDeck, compilePresenterDeck]) {
        const { html } = fn(rehearsalDeck());
        expect(html).toContain('connect-src &#39;none&#39;');
        expect(html.includes('phone-open')).toBe(false);
      }
      expect(listen).not.toHaveBeenCalled();
    } finally {
      listen.mockRestore();
    }
  });

  it.each(['0.0.0.0', '127.0.0.1', '192.168.0.256', 'localhost', '::', '172.32.0.1', '8.8.8.8'])(
    'rejects %s on the command line',
    async (address) => {
      const errors: string[] = [];
      expect(privateAddress(address)).toBe(false);
      const code = await run(
        ['present', 'deck.yaml', '--lan', address, '--key', 'key.pem', '--cert', 'chain.pem'],
        { stdout: () => {}, stderr: (line) => errors.push(line) },
      );
      expect(code).toBe(2);
      expect(errors.join('')).toContain('--lan <private-ipv4>');
    },
  );

  it('requires the address, certificate and key together', async () => {
    for (const address of ['192.168.1.100', '10.1.2.3', '172.16.0.1', '172.31.0.1']) {
      expect(privateAddress(address)).toBe(true);
    }
    let out = '';
    const code = await run(['present', 'deck.yaml', '--lan', '10.0.0.12', '--json'], {
      stdout: (s) => {
        out += s;
      },
      stderr: () => {},
    });
    expect(code).toBe(2);
    expect(JSON.parse(out)).toMatchObject({ ok: false });
  });
});
