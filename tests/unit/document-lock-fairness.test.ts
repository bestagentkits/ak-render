/** Writers waiting for a folder's lock take it in turn, however busy it is. */

import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { withLock } from '../../src/document/file-store-fs.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-lock-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const options = { staleMs: 30_000, timeoutMs: 10_000 };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe('many short holders of one lock', () => {
  it('each get their turn and none waits long', async () => {
    const path = join(scratch, 'lock');
    const end = Date.now() + 1500;
    let longest = 0;
    let inside = 0;
    let overlapped = false;
    const writer = async () => {
      let turns = 0;
      // Back for the lock at once, as a writer with a queue of saves is.
      while (Date.now() < end) {
        const asked = Date.now();
        await withLock(path, options, async () => {
          longest = Math.max(longest, Date.now() - asked);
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
    // Seven holds ahead of each is some tens of milliseconds.
    expect(longest).toBeLessThan(500);
    expect(Math.min(...turns)).toBeGreaterThan(Math.max(...turns) / 2);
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
    expect(Date.now() - asked).toBeLessThan(500);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('are not held up by a ticket or a lock dated ahead of the clock', async () => {
    const path = join(scratch, 'ahead');
    const later = new Date(Date.now() + 60_000);
    for (const [name, text] of [
      [`${path}.wait-0000000000001-gone`, ''],
      [path, ''],
    ] as const) {
      writeFileSync(name, text);
      utimesSync(name, later, later);
    }
    const asked = Date.now();
    await withLock(path, options, () => {});
    expect(Date.now() - asked).toBeLessThan(500);
    rmSync(`${path}.wait-0000000000001-gone`, { force: true });
  });
});
