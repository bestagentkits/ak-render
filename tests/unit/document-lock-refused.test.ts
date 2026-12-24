/**
 * Windows refuses to create a file whose namesake is still being deleted
 * (`EPERM`), which is not the same as a folder nobody may write in.
 */

import type * as NodeFs from 'node:fs';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { withLock } from '../../src/document/file-store-fs.js';

const faults = vi.hoisted(() => ({
  refuse: undefined as undefined | ((path: string) => string),
  refuseLook: undefined as undefined | ((path: string) => string),
}));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      const code = faults.refuse?.(String(args[0])) ?? '';
      if (code !== '') throw Object.assign(new Error(`${code}: refused`), { code });
      return fs.writeFileSync(...args);
    },
    lstatSync: ((...args: Parameters<typeof fs.lstatSync>) => {
      const code = faults.refuseLook?.(String(args[0])) ?? '';
      if (code !== '') throw Object.assign(new Error(`${code}: refused`), { code });
      return fs.lstatSync(...args);
    }) as typeof fs.lstatSync,
  };
});

let dir: string;
let lock: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ak-render lock-')));
  lock = join(dir, 'lock');
});
afterEach(() => {
  faults.refuse = undefined;
  faults.refuseLook = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const options = { timeoutMs: 20_000, staleMs: 60_000 };
const take = (timeoutMs = options.timeoutMs) =>
  withLock(lock, { ...options, timeoutMs }, () => 'ran');

describe('a refusal to create the lock file', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('is waited out when %s passes', async (code) => {
    let left = 3;
    faults.refuse = (path) => (path === lock && left-- > 0 ? code : '');
    expect(await take()).toBe('ran');
    expect(left).toBeLessThan(0);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('is waited out when the ticket cannot be refreshed for a moment either', async () => {
    let locks = 4;
    let tickets = 0;
    faults.refuse = (path) => {
      if (path === lock) return locks-- > 0 ? 'EPERM' : '';
      if (!basename(path).startsWith('lock.wait-')) return '';
      tickets += 1;
      return tickets === 2 ? 'EPERM' : '';
    };
    expect(await take()).toBe('ran');
    expect(tickets).toBeGreaterThan(2);
  });

  it('says the folder cannot be written after a few tries when nothing can be created there', async () => {
    let tries = 0;
    faults.refuse = () => {
      tries += 1;
      return 'EPERM';
    };
    await expect(take()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    // The lock and then the first ticket, five times over.
    expect(tries).toBe(10);
  });

  it('ends as a lock held by another when it never passes', async () => {
    faults.refuse = (path) => (path === lock ? 'EPERM' : '');
    await expect(take(50)).rejects.toMatchObject({ code: 'LOCKED' });
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('a waiting ticket that cannot be looked at', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('counts as waiting while %s lasts', async (code) => {
    const other = `${lock}.wait-0000000000001-other`;
    writeFileSync(other, '1');
    let left = 3;
    faults.refuseLook = (path) => {
      if (path !== other || left === 0) return '';
      left -= 1;
      // Its owner has it removed by the time the last refusal is over.
      if (left === 0) rmSync(other);
      return code;
    };
    expect(await take()).toBe('ran');
    expect(left).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('is passed over once it has stayed so for as long as a silent one may', async () => {
    const other = `${lock}.wait-0000000000001-other`;
    writeFileSync(other, '1');
    faults.refuseLook = (path) => (path === other ? 'EPERM' : '');
    const start = performance.now();
    expect(await take()).toBe('ran');
    expect(performance.now() - start).toBeGreaterThan(2_900);
    expect(readdirSync(dir)).toEqual([basename(other)]);
  });

  it('never costs the one who cannot look at its own its place', async () => {
    const older = `${lock}.wait-0000000000001-other`;
    writeFileSync(older, '1');
    const fresh = setInterval(() => writeFileSync(older, '1'), 200);
    faults.refuseLook = (path) => (path !== older && path.includes('.wait-') ? 'EPERM' : '');
    let entered = false;
    const taken = withLock(lock, { ...options, timeoutMs: 4_500 }, () => {
      entered = true;
    }).catch((error: unknown) => error);
    try {
      expect(await taken).toMatchObject({ code: 'LOCKED' });
      expect(entered).toBe(false);
    } finally {
      clearInterval(fresh);
    }
    expect(readdirSync(dir)).toEqual([basename(older)]);
  });

  it('does not turn a save into a folder that cannot be written', async () => {
    const store = createFileDocumentStore({ root: dir });
    const spec = { version: 1, meta: { title: 'T' }, blocks: [{ type: 'text', text: 'a' }] };
    mkdirSync(join(dir, '.ak-docs'), { recursive: true });
    const other = join(dir, '.ak-docs', `lock.wait-${Date.now()}-other`);
    writeFileSync(other, '1');
    let left = 2;
    faults.refuseLook = (path) => {
      if (path !== other || left === 0) return '';
      left -= 1;
      if (left === 0) rmSync(other);
      return 'EPERM';
    };
    const saved = await store.save({
      id: 't',
      baseRevision: null,
      spec,
      actor: { kind: 'agent' },
    } as unknown as Parameters<typeof store.save>[0]);
    expect(left).toBe(0);
    expect(saved).toMatchObject({ ok: true });
  });
});
