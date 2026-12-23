/** Writers waiting for a folder's lock take it in turn, however busy it is. */

import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import type * as NodeFs from 'node:fs';
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { withLock } from '../../src/document/file-store-fs.js';

/** Called before the calls a lock is released with. */
const faults = vi.hoisted(() => ({
  on: undefined as undefined | ((name: string, path: unknown) => void),
}));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      faults.on?.('readFileSync', args[0]);
      return fs.readFileSync(...args);
    },
    unlinkSync: (path: string) => {
      faults.on?.('unlinkSync', path);
      fs.unlinkSync(path);
    },
  };
});
afterEach(() => {
  faults.on = undefined;
});

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-lock-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const options = { staleMs: 30_000, timeoutMs: 10_000 };
/** Short of the 3 s a silent waiter is given, with room for a slow machine. */
const AT_ONCE = 2_000;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe('many short holders of one lock', () => {
  it('each get their turn and none is overtaken for long', async () => {
    const path = join(scratch, 'lock');
    const end = Date.now() + 1500;
    let taken = 0;
    let mostAhead = 0;
    let inside = 0;
    let overlapped = false;
    const writer = async () => {
      let turns = 0;
      // Back for the lock at once, as a writer with a queue of saves is.
      while (Date.now() < end) {
        const before = taken;
        await withLock(path, options, async () => {
          mostAhead = Math.max(mostAhead, taken - before);
          taken += 1;
          inside += 1;
          overlapped ||= inside > 1;
          await sleep(5);
          inside -= 1;
        });
        turns += 1;
      }
      return turns;
    };
    const turns = await Promise.all(Array.from({ length: 8 }, writer));
    expect(overlapped).toBe(false);
    // Counted in turns, not in time: a slow machine is not an unfair lock. The
    // seven others go first, and once more those that ask in the same moment.
    expect(mostAhead).toBeLessThanOrEqual(14);
    // Two turns of slack, as a slow machine may only fit one or two in.
    expect(Math.min(...turns) + 2).toBeGreaterThan(Math.max(...turns) / 2);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('are not held up by a waiter that is gone', async () => {
    const path = join(scratch, 'left');
    const ticket = `${path}.wait-0000000000000-gone`;
    writeFileSync(ticket, '');
    const long = new Date(Date.now() - 60_000);
    utimesSync(ticket, long, long);
    const asked = Date.now();
    await withLock(path, options, () => {});
    expect(Date.now() - asked).toBeLessThan(AT_ONCE);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('go before a waiter that has gone quiet', async () => {
    const path = join(scratch, 'quiet');
    const ticket = `${path}.wait-0000000000002-quiet`;
    writeFileSync(ticket, '');
    // Too long since it looked at its turn, too recent to be cleared away.
    const quiet = new Date(Date.now() - 5_000);
    utimesSync(ticket, quiet, quiet);
    const asked = Date.now();
    await withLock(path, options, () => {});
    expect(Date.now() - asked).toBeLessThan(AT_ONCE);
    expect(existsSync(ticket)).toBe(true);
    rmSync(ticket);
  });

  it('are not held up by a ticket dated ahead of the clock', async () => {
    const path = join(scratch, 'ahead');
    const ticket = `${path}.wait-0000000000001-gone`;
    writeFileSync(ticket, '');
    dateAhead(ticket);
    const asked = Date.now();
    await withLock(path, options, () => {});
    expect(Date.now() - asked).toBeLessThan(AT_ONCE);
    rmSync(ticket, { force: true });
  });
});

function dateAhead(path: string): void {
  const later = new Date(Date.now() + 3_600_000);
  utimesSync(path, later, later);
}

/** Another process that takes the lock, dates it ahead, and lets go later. */
const HOLDER = `
  const fs = require('node:fs');
  const [path, host, done] = process.argv.slice(1);
  const record = { pid: process.pid, host, at: Date.now(), token: 'other' };
  fs.writeFileSync(path, JSON.stringify(record));
  const later = new Date(Date.now() + 3600000);
  fs.utimesSync(path, later, later);
  process.stdout.write('held');
  setTimeout(() => {
    fs.writeFileSync(done, '');
    fs.rmSync(path, { force: true });
  }, 1500);
`;

describe('a lock dated ahead of the clock', () => {
  for (const [where, host] of [
    ['this host', hostname()],
    ['another host', 'elsewhere'],
  ] as const) {
    it(`is left to a live holder on ${where}`, async () => {
      const path = join(scratch, `held-${host}`);
      const done = `${path}.done`;
      const holder = spawn(process.execPath, ['-e', HOLDER, path, host, done]);
      const gone = once(holder, 'exit');
      await once(holder.stdout, 'data');
      await withLock(path, options, () => {
        expect(existsSync(done)).toBe(true);
      });
      await gone;
      rmSync(done);
    });
  }

  it('is taken at once from a dead process of this host', async () => {
    const path = join(scratch, 'dead');
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    writeFileSync(path, JSON.stringify({ pid, host: hostname(), at: 0, token: 'dead' }));
    dateAhead(path);
    const asked = Date.now();
    await withLock(path, options, () => {});
    expect(Date.now() - asked).toBeLessThan(AT_ONCE);
  });

  it('is taken once it has stayed unchanged long enough, guard and all', async () => {
    const path = join(scratch, 'abandoned');
    writeFileSync(path, JSON.stringify({ pid: 1, host: 'elsewhere', at: 0, token: 'x' }));
    writeFileSync(`${path}.break`, '');
    dateAhead(path);
    dateAhead(`${path}.break`);
    const asked = performance.now();
    await withLock(path, { staleMs: 500, timeoutMs: 8_000 }, () => {});
    expect(performance.now() - asked).toBeGreaterThan(500);
    expect(existsSync(`${path}.break`)).toBe(false);
  });
});

describe('a lock whose file is briefly refused', () => {
  for (const [call, code, times] of [
    ['readFileSync', 'EPERM', 3],
    ['unlinkSync', 'EBUSY', 3],
    ['readFileSync', 'EPERM', 100],
    ['unlinkSync', 'EBUSY', 100],
  ] as const) {
    it(`is still let go: ${call} failing ${times} times with ${code}`, async () => {
      const path = join(scratch, `refused-${call}-${times}`);
      let left = 0;
      let refused = 0;
      faults.on = (name, target) => {
        if (name !== call || target !== path || left === 0) return;
        left -= 1;
        refused += 1;
        throw Object.assign(new Error(`${code}: injected`), { code });
      };
      await withLock(path, options, () => {
        left = times;
      });
      expect(refused).toBeGreaterThan(0);
      left = 0;
      const asked = Date.now();
      await withLock(path, options, () => {});
      expect(Date.now() - asked).toBeLessThan(AT_ONCE);
      expect(existsSync(path)).toBe(false);
    });
  }

  /** Take and let go of a lock whose file cannot be removed until told. */
  async function leftBehind(path: string, staleMs: number) {
    const held = { refusing: false, tries: 0 };
    faults.on = (name, target) => {
      if (name !== 'unlinkSync' || target !== path) return;
      held.tries += 1;
      if (held.refusing) throw Object.assign(new Error('EBUSY: injected'), { code: 'EBUSY' });
    };
    await withLock(path, { ...options, staleMs }, () => {
      held.refusing = true;
    });
    expect(existsSync(path)).toBe(true);
    return held;
  }

  it('is removed once it can be, so that another process gets it', async () => {
    const path = join(scratch, 'refused-long');
    const held = await leftBehind(path, options.staleMs);
    held.refusing = false;
    // A second copy of the module knows nothing of this one, like another process.
    vi.resetModules();
    const other = await import('../../src/document/file-store-fs.js');
    const asked = Date.now();
    await other.withLock(path, options, () => {});
    expect(Date.now() - asked).toBeLessThan(2000);
    const tries = held.tries;
    await sleep(800);
    expect(held.tries).toBe(tries);
  });

  it('is not tried for ever', async () => {
    const path = join(scratch, 'refused-for-good');
    // Ten times this is how long the holder goes on: one second.
    const held = await leftBehind(path, 100);
    await sleep(2500);
    const tries = held.tries;
    await sleep(2500);
    expect(held.tries).toBe(tries);
    // The holder knows it let go, though the file is still there.
    let taken = false;
    await withLock(path, options, () => {
      taken = true;
    });
    expect(taken).toBe(true);
    faults.on = undefined;
    rmSync(path, { force: true });
  }, 15_000);
});
