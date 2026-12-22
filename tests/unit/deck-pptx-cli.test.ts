import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

describe('pptx written to standard output', () => {
  it.each(['', ' --json'])('pipes the file alone%s', (json) => {
    expect(shell(`${cli} --out file.pptx`).status).toBe(0);
    const piped = shell(`${cli}${json} --out /dev/stdout | cat > piped.pptx`);
    expect(piped.status).toBe(0);
    expect(readFileSync(join(dir, 'piped.pptx'))).toEqual(readFileSync(join(dir, 'file.pptx')));
    expect(String(piped.stderr)).toContain(json === '' ? 'wrote ' : '"ok": true');
  });
});

describe('a signal while the file is written', () => {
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
    ['--allow-overflow'],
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
