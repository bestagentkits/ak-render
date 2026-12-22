import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
function piped(args: string): { stdout: string; stderr: string } {
  const done = spawnSync(
    'sh',
    ['-c', `"${process.execPath}" "${built}" ${args} | cat > piped.out`],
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
});
