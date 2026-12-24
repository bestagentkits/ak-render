import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'html-stdout-cli-'));
/** A built CLI, to see what a real process puts on its standard output. */
const built = resolve('test-results', 'html-stdout-cli.mjs');

beforeAll(() => {
  writeFileSync(
    join(dir, 'page.json'),
    '{"version":1,"meta":{"title":"T"},"blocks":[{"type":"text","text":"a"}]}',
  );
  writeFileSync(
    join(dir, 'deck.json'),
    '{"kind":"deck","version":1,"meta":{"title":"D"},"slides":[{"id":"a","layout":"section","objects":[{"type":"text","slot":"title","text":"a"}]}]}',
  );
  writeFileSync(
    join(dir, 'fixable.json'),
    '{"version":1,"meta":{"title":"T"},"blocks":[{"type":"text","txt":"a"}]}',
  );
  copyFileSync(resolve('fixtures/compose/investment-report.input.yaml'), join(dir, 'input.yaml'));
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

/** What a pipe receives and what standard error says. */
function piped(args: string, node = ''): { stdout: string; stderr: string } {
  const done = spawnSync(
    'sh',
    ['-c', `"${process.execPath}" ${node} "${built}" ${args} | cat > piped.out`],
    { cwd: dir, encoding: 'utf8', timeout: 60_000 },
  );
  expect(done.status, done.stderr).toBe(0);
  return { stdout: readFileSync(join(dir, 'piped.out'), 'utf8'), stderr: done.stderr };
}

describe.skipIf(process.platform === 'win32')('a page written to standard output', () => {
  it.each([
    ['compile page.json', '--out /dev/stdout', 'wrote '],
    ['compile page.json', '--out /dev/stdout --json', '"hash"'],
    ['compile page.json', '--json', '"hash"'],
    ['compose input.yaml', '--out /dev/stdout', 'wrote '],
    ['compose input.yaml', '--out /dev/stdout --json', '"hash"'],
    ['deck.json', '', 'slides, '],
    ['deck.json', '--json', '"hash"'],
    ['deck.json', '--out /dev/stdout', 'wrote '],
    ['deck.json', '--out /dev/stdout --json', '"hash"'],
  ])('%s %s: nothing follows the page', (command, options, receipt) => {
    const { stdout, stderr } = piped(`${command} ${options}`);
    expect(stdout.slice(0, 15).toLowerCase()).toBe('<!doctype html>');
    expect(stdout.trimEnd().endsWith('</html>')).toBe(true);
    expect(stderr).toContain(receipt);
  });

  // macOS: what `stat` says of /dev/stdout is not what the stream says of itself.
  it.each(['/dev/stdout', '/dev/fd/1', 'stdout-link'])(
    '%s is standard output even where its name has its own identity',
    (name) => {
      writeFileSync(
        join(dir, 'own-identity.cjs'),
        `const fs = require('node:fs'); const real = fs.statSync;
        fs.statSync = (path, options) => {
          const found = real(path, options);
          if (found && /stdout|fd\\/1$/.test(String(path))) found.ino += 1;
          return found;
        };
        require('node:module').syncBuiltinESMExports();`,
      );
      rmSync(join(dir, 'stdout-link'), { force: true });
      symlinkSync('/dev/stdout', join(dir, 'stdout-link'));
      const { stdout, stderr } = piped(`compile page.json --out ${name}`, '-r ./own-identity.cjs');
      expect(stdout.trimEnd().endsWith('</html>')).toBe(true);
      expect(stderr).toContain('wrote ');
    },
  );

  // A rename over the name would leave the stream's own file without the page.
  it('--out /dev/stdout redirected to a file writes into that file', () => {
    writeFileSync(join(dir, 'redirected.html'), '');
    rmSync(join(dir, 'same-file.html'), { force: true });
    linkSync(join(dir, 'redirected.html'), join(dir, 'same-file.html'));
    const command = `"${process.execPath}" "${built}" compile page.json --out /dev/stdout`;
    const done = spawnSync('sh', ['-c', `${command} > redirected.html`], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(done.status, done.stderr).toBe(0);
    const html = readFileSync(join(dir, 'same-file.html'), 'utf8');
    expect(html.trimEnd().endsWith('</html>')).toBe(true);
    expect(done.stderr).toContain('wrote ');
  });

  it.each(['compile page.json', 'compose input.yaml', 'deck.json'])(
    '%s --out file --json still prints the receipt on standard output',
    (command) => {
      const { stdout } = piped(`${command} --out page.html --json`);
      expect(JSON.parse(stdout)).toMatchObject({ out: 'page.html' });
    },
  );

  it('compose --json without --out has no page on standard output, so the receipt stays', () => {
    const { stdout } = piped('compose input.yaml --json');
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, out: null });
  });

  it.each([
    ['compose input.yaml --spec-out /dev/stdout --out c.html', 'wrote '],
    ['compose input.yaml --spec-out /dev/stdout --out c.html --json', '"hash"'],
    ['compose input.yaml --spec-out /dev/stdout --dry-run --json', '"specOut"'],
    ['compose input.yaml --spec-out /dev/stdout --json', '"specOut"'],
  ])('%s: nothing follows the spec', (command, receipt) => {
    const { stdout, stderr } = piped(command);
    expect(stdout).toMatch(/^version: 1$/mu);
    expect(stdout).not.toContain('wrote ');
    expect(stdout).not.toContain('"specOut"');
    expect(stderr).toContain(receipt);
  });

  it.each(['', ' --json'])('repair --out /dev/stdout%s: only the spec', (options) => {
    const { stdout, stderr } = piped(`repair fixable.json --out /dev/stdout${options}`);
    expect(JSON.parse(stdout)).toMatchObject({ version: 1 });
    expect(stderr).toContain(options === '' ? 'safe change(s)' : '"changes"');
  });

  it('repair --out file --json still prints the report on standard output', () => {
    const { stdout } = piped('repair fixable.json --out fixed.json --json');
    expect(JSON.parse(stdout)).toMatchObject({ out: 'fixed.json' });
  });

  it.each([
    'compose input.yaml --spec-out /dev/stdout',
    'compose input.yaml --spec-out /dev/stdout --out /dev/stdout',
    'compose input.yaml --spec-out /dev/stdout --out /dev/stdout --json',
  ])('%s: two documents are refused before anything is written', (command) => {
    const done = spawnSync('sh', ['-c', `"${process.execPath}" "${built}" ${command} | cat`], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
    });
    const said = command.endsWith('--json') ? done.stdout : done.stderr;
    expect(said).toMatch(/--spec-out.*--out.*--out page\.html/u);
    expect(done.stdout).not.toContain('version: 1');
    expect(done.stdout).not.toContain('<!DOCTYPE');
  });

  it('compose --dry-run --spec-out /dev/stdout is one document', () => {
    const { stdout } = piped('compose input.yaml --spec-out /dev/stdout --dry-run');
    expect(stdout).toMatch(/^version: 1$/mu);
  });
});
