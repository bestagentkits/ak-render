/**
 * A folder nothing may be added to, replaced in or removed from, for Windows,
 * which ignores folder mode bits. Like the mode bits, it leaves the files that
 * are there readable and says nothing about deeper folders.
 */

import type * as NodeFs from 'node:fs';
import { dirname } from 'node:path';

export function refuseEntries(fs: typeof NodeFs, folders: () => readonly string[]) {
  const check = (path: unknown, present: boolean) => {
    if (typeof path !== 'string' || !folders().includes(dirname(path))) return;
    if (fs.existsSync(path) !== present) return;
    throw Object.assign(new Error(`EACCES: permission denied, '${path}'`), { code: 'EACCES' });
  };
  const { mkdirSync, openSync, renameSync, rmSync, unlinkSync, writeFileSync } = fs;
  const wrapped = {
    mkdirSync: (path: string, options?: unknown) => {
      check(path, false);
      return mkdirSync(path, options as never);
    },
    openSync: (path: string, flags?: unknown, mode?: unknown) => {
      if (typeof flags === 'string' && /[wa]/u.test(flags)) check(path, false);
      return openSync(path, flags as never, mode as never);
    },
    renameSync: (from: string, to: string) => {
      check(from, true);
      check(to, true);
      check(to, false);
      renameSync(from, to);
    },
    rmSync: (path: string, options?: unknown) => {
      check(path, true);
      rmSync(path, options as never);
    },
    unlinkSync: (path: string) => {
      check(path, true);
      unlinkSync(path);
    },
    writeFileSync: (path: string, data: unknown, options?: unknown) => {
      check(path, false);
      writeFileSync(path, data as never, options as never);
    },
  };
  return wrapped as unknown as Partial<typeof NodeFs>;
}
