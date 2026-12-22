/** Every command `ak-render docs` suggests can be pasted from any folder. */

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runDocsCommand } from '../../src/cli-docs.js';
import { quote } from '../../src/cli-document.js';

let base: string;
let root: string;
const GOOD = 'version: 1\nmeta: { title: T }\nblocks:\n  - { type: text, id: body, text: one }\n';

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'ak-next-'));
  root = join(base, 'my docs');
  mkdirSync(root);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

async function run(...argv: string[]) {
  let out = '';
  let err = '';
  const code = await runDocsCommand(argv, {
    stdout: (text: string) => {
      out += text;
    },
    stderr: (text: string) => {
      err += text;
    },
  } as never);
  return { code, out, err };
}

/** The suggested command, as printed and as `--json` carries it. */
async function next(...argv: string[]): Promise<string> {
  const json = await run(...argv, '--root', root, '--json');
  const command = JSON.parse(json.out).remediation.command as string;
  expect((await run(...argv, '--root', root)).err).toContain(`next: ${command}\n`);
  return command;
}

const rooted = () => ` --root ${quote(root)}`;

/** A document with two revisions, and the id of the first. */
async function twoRevisions(): Promise<string> {
  const file = join(root, 'my report.yaml');
  writeFileSync(file, GOOD);
  await run('history', 'my report.yaml', '--root', root);
  writeFileSync(file, GOOD.replace('one', 'two'));
  const listed = await run('history', 'my report.yaml', '--root', root, '--json');
  return JSON.parse(listed.out).revisions.at(-1).id;
}

describe('the next command repeats the root and quotes its arguments', () => {
  it('after a restore over a file that does not validate', async () => {
    const first = await twoRevisions();
    writeFileSync(join(root, 'my report.yaml'), GOOD.replace('type: text', 'type: nope'));
    expect(await next('restore', 'my report.yaml', first)).toBe(
      `ak-render docs history ${quote('my report.yaml')}${rooted()}`,
    );
  });

  it('after a restore of a revision that does not exist', async () => {
    await twoRevisions();
    expect(await next('restore', 'my report.yaml', 'r-nothing')).toBe(
      `ak-render docs history ${quote('my report.yaml')}${rooted()}`,
    );
  });

  it('after a recover that has nothing to recover', async () => {
    await twoRevisions();
    expect(await next('recover', 'my report.yaml')).toBe(
      `ak-render docs history ${quote('my report.yaml')}${rooted()}`,
    );
  });

  it('after a restore onto a damaged history', async () => {
    const first = await twoRevisions();
    const [kept] = readdirSync(join(root, '.ak-docs'));
    const revisions = join(root, '.ak-docs', kept as string, 'revisions');
    writeFileSync(join(revisions, readdirSync(revisions).sort().at(-1) as string), 'x');
    writeFileSync(join(root, 'my report.yaml'), GOOD.replace('one', 'three'));
    expect(await next('restore', 'my report.yaml', first)).toBe(
      `ak-render docs history ${quote('my report.yaml')}${rooted()}`,
    );
  });

  it('for a document that is not there and an export over a source', async () => {
    await twoRevisions();
    expect(await next('history', 'gone.yaml')).toBe(`ak-render docs list${rooted()}`);
    expect(await next('export', 'my report.yaml', '--out', join(root, 'my report.yaml'))).toBe(
      `ak-render docs list${rooted()}`,
    );
  });

  it('for a new document that does not validate', async () => {
    const from = join(base, 'bad spec.yaml');
    writeFileSync(from, GOOD.replace('type: text', 'type: nope'));
    expect(await next('create', 'new.yaml', '--from', from)).toBe(
      `ak-render validate ${quote(from)}`,
    );
  });
});

describe('a suggested command on Windows', () => {
  const { platform } = process;
  beforeAll(() => Object.defineProperty(process, 'platform', { value: 'win32' }));
  afterAll(() => Object.defineProperty(process, 'platform', { value: platform }));

  it.each([
    ['C:\\Users\\a b\\docs', '"C:\\Users\\a b\\docs"'],
    // A lone backslash ahead of the closing quote would swallow it.
    ['C:\\', '"C:\\\\"'],
    ['D:\\my docs\\', '"D:\\my docs\\\\"'],
  ])('quotes %s so that it reads back as it was', (value, quoted) => {
    expect(quote(value)).toBe(quoted);
  });
});
