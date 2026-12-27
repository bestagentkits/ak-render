import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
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

const sh = (command: string) =>
  spawnSync('sh', ['-c', command], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
const read = (name: string) => readFileSync(join(dir, name), 'utf8');

/** What a pipe receives and what standard error says; `reader` drains the pipe. */
function piped(
  args: string,
  node = '',
  reader = 'cat',
  status = '0',
): { stdout: string; stderr: string } {
  // The pipeline ends with the reader's status, so the CLI's own is kept apart.
  const done = sh(
    `{ "${process.execPath}" ${node} "${built}" ${args}; echo $? > status; } | ${reader} > piped.out`,
  );
  expect(read('status').trim(), done.stderr).toBe(status);
  return { stdout: read('piped.out'), stderr: done.stderr };
}

/** The page `compile page.json` writes to a file, to compare streamed copies with. */
function reference(): string {
  expect(sh(`"${process.execPath}" "${built}" compile page.json --out whole.html`).status).toBe(0);
  return read('whole.html');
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

  /**
   * macOS opening /dev/stdout hands back the stream's own descriptor, so a
   * non-blocking pipe stays non-blocking. Linux opens a new one, so the preload
   * stands in for both halves.
   */
  const nonBlocking = () =>
    writeFileSync(
      join(dir, 'non-blocking.cjs'),
      `const fs = require('node:fs'); const real = fs.writeFileSync;
      fs.writeFileSync = (path, ...rest) =>
        real(/^\\/dev\\/(stdout|fd\\/1)$/.test(String(path)) ? 1 : path, ...rest);
      require('node:module').syncBuiltinESMExports();
      process.stdout._handle.setBlocking(false);`,
    );

  it.each(['/dev/stdout', '/dev/fd/1'])(
    '%s delivers the whole page through a non-blocking pipe with a slow reader',
    (name) => {
      nonBlocking();
      const whole = reference();
      expect(whole.length).toBeGreaterThan(65_536);
      const slow = '(sleep 1; cat)';
      const { stdout } = piped(`compile page.json --out ${name}`, '-r ./non-blocking.cjs', slow);
      expect(stdout).toBe(whole);
    },
  );

  it('keeps a profiled artifact or JSON response clean when stderr joins stdout', () => {
    const { stdout } = piped('deck.json --out /dev/stdout --profile 2>&1');
    expect(stdout.trimEnd().endsWith('</html>')).toBe(true);
    const validated = piped('validate deck.json --json --profile 2>&1');
    expect(JSON.parse(validated.stdout)).toMatchObject({ ok: true, kind: 'deck' });
    expect(piped('missing.json --profile 2>&1', '', 'cat', '2').stdout).toContain('cannot read');
  });

  it('includes a warning once in JSON when both streams share the pipe', () => {
    writeFileSync(
      join(dir, 'warning.json'),
      JSON.stringify({
        version: 1,
        meta: { title: 'T' },
        blocks: [{ type: 'table', columns: ['Name', 'Age'], rows: [['30']] }],
      }),
    );
    const args = 'compile - --json --profile --out /dev/null < warning.json';
    const joined = piped(`${args} 2>&1`);
    const receipt = JSON.parse(joined.stdout);
    expect(receipt.warnings).toHaveLength(1);
    expect(receipt.warnings[0].message).toContain('row has 1 cells');
    const split = piped(args);
    expect(JSON.parse(split.stdout)).toEqual(receipt);
    expect(split.stderr).toContain('row has 1 cells');
    expect(split.stderr).toContain('ak-render.stage-profile');
    const streamed = piped('compile warning.json --json --out /dev/stdout');
    expect(JSON.parse(streamed.stderr).warnings).toEqual(receipt.warnings);
  });

  it('keeps composed and repaired output clean on a joined pipe', () => {
    writeFileSync(
      join(dir, 'outline.json'),
      JSON.stringify({ intent: 'deck-outline', content: { report: '## A\n\nOne.' } }),
    );
    for (const file of ['input.yaml', 'outline.json']) {
      const { stdout } = piped(`compose ${file} --out /dev/stdout --profile 2>&1`);
      expect(stdout.trimEnd().endsWith('</html>')).toBe(true);
    }
    const repaired = piped('repair fixable.json --out /dev/stdout --profile 2>&1', '', 'cat', '1');
    expect(JSON.parse(repaired.stdout)).toMatchObject({ version: 1 });
  });

  it('reports a reader that has gone away', () => {
    nonBlocking();
    const done = sh(
      `{ "${process.execPath}" -r ./non-blocking.cjs "${built}" compile page.json --out /dev/stdout; echo $? > status; } | head -c 10 > piped.out`,
    );
    expect(read('status').trim()).toBe('2');
    expect(done.stderr).toContain('EPIPE');
  });

  it('is appended after what a log already holds', () => {
    const whole = reference();
    writeFileSync(join(dir, 'log'), 'earlier\n');
    expect(
      sh(`"${process.execPath}" "${built}" compile page.json --out /dev/stdout >> log`).status,
    ).toBe(0);
    expect(read('log')).toBe(`earlier\n${whole}`);
  });

  it('is followed, not overwritten, by the next command of a redirected group', () => {
    const whole = reference();
    const done = sh(
      `{ echo first; "${process.execPath}" "${built}" compile page.json --out /dev/stdout; echo last; } > group`,
    );
    expect(done.status, done.stderr).toBe(0);
    expect(read('group')).toBe(`first\n${whole}last\n`);
  });

  // Node gives a child it spawns a socket, which cannot be opened by name.
  it('reaches a parent process that reads through a socket', () => {
    const whole = reference();
    const done = spawnSync(
      process.execPath,
      [built, 'compile', 'page.json', '--out', '/dev/stdout'],
      { cwd: dir, encoding: 'utf8', timeout: 60_000 },
    );
    expect(done.status, done.stderr).toBe(0);
    expect(done.stdout).toBe(whole);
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
    // The spec is still wrong after the safe fixes, which exit status 1 says.
    const command = `repair fixable.json --out /dev/stdout${options}`;
    const { stdout, stderr } = piped(command, '', 'cat', '1');
    expect(JSON.parse(stdout)).toMatchObject({ version: 1 });
    expect(stderr).toContain(options === '' ? 'safe change(s)' : '"changes"');
  });

  it('repair --out file --json still prints the report on standard output', () => {
    const { stdout } = piped('repair fixable.json --out fixed.json --json', '', 'cat', '1');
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
