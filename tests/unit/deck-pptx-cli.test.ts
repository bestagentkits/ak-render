import { spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';

const dir = mkdtempSync(join(tmpdir(), 'pptx-cli-'));
/** A built CLI, to see what a real process does with its streams and signals. */
const built = resolve('test-results', 'pptx-cli.mjs');
const source = join(dir, 'deck.json');

beforeAll(() => {
  writeFileSync(
    source,
    JSON.stringify({
      kind: 'deck',
      version: 1,
      meta: { title: 'T' },
      slides: [{ id: 's', layout: 'blank', objects: [] }],
    }),
  );
  buildSync({
    entryPoints: [resolve('src/cli.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile: built,
    logLevel: 'error',
  });
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(built, { force: true });
});

const shell = (command: string) =>
  spawnSync('sh', ['-c', command], { cwd: dir, encoding: 'buffer', timeout: 60_000 });
const cli = `"${process.execPath}" "${built}" export deck.json --format pptx`;

// Needs `sh`, a pipe and /dev/stdout, none of which Windows has.
describe.skipIf(process.platform === 'win32')('pptx written to standard output', () => {
  it.each(['', ' --json'])('pipes the file alone%s', (json) => {
    expect(shell(`${cli} --out file.pptx`).status).toBe(0);
    const piped = shell(`${cli}${json} --out /dev/stdout | cat > piped.pptx`);
    expect(piped.status).toBe(0);
    expect(readFileSync(join(dir, 'piped.pptx'))).toEqual(readFileSync(join(dir, 'file.pptx')));
    expect(String(piped.stderr)).toContain(json === '' ? 'wrote ' : '"ok": true');
  });

  // A rename over the name would leave the stream's own file without the slides.
  it('--out /dev/stdout redirected to a file writes into that file', () => {
    writeFileSync(join(dir, 'redirected.pptx'), '');
    linkSync(join(dir, 'redirected.pptx'), join(dir, 'same-file.pptx'));
    const done = shell(`${cli} --out /dev/stdout > redirected.pptx`);
    expect(done.status, String(done.stderr)).toBe(0);
    expect(readFileSync(join(dir, 'same-file.pptx')).subarray(0, 2).toString()).toBe('PK');
  });

  // The receipt would land after the archive's end, in the same file.
  it.each([
    ['a file', '> merged.pptx 2>&1'],
    ['a pipe', '2>&1 | cat > merged.pptx'],
  ])('is the file alone when standard error joins it in %s', (_, redirect) => {
    expect(shell(`${cli} --out file.pptx`).status).toBe(0);
    for (const json of ['', ' --json']) {
      expect(shell(`${cli}${json} --out /dev/stdout ${redirect}`).status).toBe(0);
      expect(readFileSync(join(dir, 'merged.pptx'))).toEqual(readFileSync(join(dir, 'file.pptx')));
    }
  });
});

// The refusal must not be written to the output that has just failed.
describe.skipIf(process.platform === 'win32')('standard output that cannot be written', () => {
  const failing = (redirect: string) => {
    shell(`{ sleep 1; ${cli} --json --out /dev/stdout ${redirect}; echo $? > status; } | true`);
    return readFileSync(join(dir, 'status'), 'utf8').trim();
  };

  it('a closed pipe is refused on standard error', () => {
    expect(failing('2> said')).toBe('2');
    expect(JSON.parse(readFileSync(join(dir, 'said'), 'utf8')).code).toBe('write');
  });

  it('a closed pipe that standard error joins ends quietly', () => {
    expect(failing('2>&1')).toBe('2');
  });

  it.runIf(existsSync('/dev/full'))('a full device is refused on standard error', () => {
    const done = shell(`${cli} --json --out /dev/stdout > /dev/full`);
    expect(done.status, String(done.stderr)).toBe(2);
    expect(JSON.parse(String(done.stderr)).code).toBe('write');
    expect(shell(`${cli} --json --out /dev/stdout > /dev/full 2>&1`).status).toBe(2);
  });
});

// Windows ends a process on SIGINT and SIGTERM without running its handlers.
describe.skipIf(process.platform === 'win32')('a signal while the file is written', () => {
  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ])('leaves no staged file after %s', (signal, code) => {
    // The signal arrives between staging and the rename.
    writeFileSync(
      join(dir, 'interrupt.cjs'),
      `const fs = require('node:fs'); const real = fs.renameSync;
      fs.renameSync = () => { process.kill(process.pid, '${signal}'); throw new Error('interrupted'); };
      require('node:module').syncBuiltinESMExports();`,
    );
    const out = join(dir, 'signalled');
    const done = shell(
      `"${process.execPath}" -r ./interrupt.cjs "${built}" export deck.json --format pptx --out signalled/out.pptx; echo $? >&2`,
    );
    expect(String(done.stderr).trim().split('\n').at(-1)).toBe(String(code));
    expect(readdirSync(out)).toEqual([]);
  });
});

describe('options the pptx format would ignore', () => {
  it.each([
    ['--editable'],
    ['--width', '800'],
    ['--scale', '3'],
    ['--chromium', '/nonexistent'],
    ['--timeout', '1000'],
    ['--theme-file', 'x.json'],
    ['--dry-run'],
    ['--spec-out', 'spec.out'],
    ['--qgp', 'warn'],
    ['--profile'],
    ['--live'],
    ['--compact'],
    ['--suggest'],
    ['--stable-ids'],
    ['--base-hash', 'x'],
    ['--port', '1'],
    ['--no-theme-discovery'],
    ['--quality', 'high'],
  ])('refuses %s by name', async (...flag) => {
    let err = '';
    const io = {
      stdout: () => true,
      stderr: (t: string) => {
        err += t;
        return true;
      },
    };
    const out = join(dir, 'refused.pptx');
    const code = await run(['export', source, '--format', 'pptx', '--out', out, ...flag], io);
    expect(code).toBe(2);
    expect(err).toContain(flag[0]);
    expect(readdirSync(dir)).not.toContain('refused.pptx');
  });
});

describe('content that would be clipped', () => {
  const overflowing = () => {
    const file = join(dir, 'long.json');
    const items = Array.from({ length: 30 }, (_, i) => `Point ${i + 1}`);
    writeFileSync(
      file,
      JSON.stringify({
        kind: 'deck',
        version: 1,
        meta: { title: 'T' },
        slides: [
          {
            id: 's',
            layout: 'title-content',
            objects: [{ id: 'l', type: 'text', slot: 'body', items }],
          },
        ],
      }),
    );
    return file;
  };
  const exportTo = async (out: string, ...flags: string[]) => {
    let err = '';
    const io = {
      stdout: () => true,
      stderr: (t: string) => {
        err += t;
        return true;
      },
    };
    const args = ['export', overflowing(), '--format', 'pptx', '--out', out, ...flags];
    return { code: await run(args, io), err };
  };

  it('is refused with the way to allow it, and nothing is written', async () => {
    const { code, err } = await exportTo(join(dir, 'clipped.pptx'));
    expect(code).toBe(1);
    expect(err).toContain('pass --allow-overflow');
    expect(readdirSync(dir)).not.toContain('clipped.pptx');
  });

  it('is written with --allow-overflow and reported as a major loss', async () => {
    const { code, err } = await exportTo(join(dir, 'allowed.pptx'), '--allow-overflow');
    expect(code, err).toBe(0);
    expect(err).toContain('major: slide 1 [l]: ');
    expect(readdirSync(dir)).toContain('allowed.pptx');
  });
});
