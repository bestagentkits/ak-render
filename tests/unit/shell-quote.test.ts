/** Printed commands on Windows, where no one quoting suits PowerShell and cmd. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDocsCommand } from '../../src/cli-docs.js';
import { quote, runDocumentCommand } from '../../src/cli-document.js';
import { heldMessage } from '../../src/document/held-message.js';
import { designText, folder, PAGE } from './canvas-bridge-fixtures.js';

const { platform } = process;
const as = (value: NodeJS.Platform) =>
  Object.defineProperty(process, 'platform', { value, configurable: true });

const base = mkdtempSync(join(tmpdir(), 'ak-shell-quote-'));
/** A folder name PowerShell would expand inside double quotes. */
const root = join(base, 'a$b');

beforeAll(() => {
  mkdirSync(root);
  writeFileSync(
    join(root, 'note.json'),
    '{"version":1,"meta":{"title":"T"},"blocks":[{"type":"text","id":"a","text":"one"}]}',
  );
});
afterAll(() => {
  as(platform);
  rmSync(base, { recursive: true, force: true });
});

async function collect(run: (io: never) => Promise<number>) {
  let out = '';
  let err = '';
  await run({
    stdout: (text: string) => {
      out += text;
    },
    stderr: (text: string) => {
      err += text;
    },
  } as never);
  return { out, err };
}

describe('a word of a printed command on Windows', () => {
  beforeAll(() => as('win32'));
  afterAll(() => as(platform));

  it.each([
    ['C:\\a$b', "'C:\\a$b'"],
    ['C:\\a`b', "'C:\\a`b'"],
    ['C:\\%TEMP%', "'C:\\%TEMP%'"],
    // Unquoted, cmd expands this one.
    ['%TEMP%', "'%TEMP%'"],
    // PowerShell reads a curly quote as a quote.
    ['a\u201db', "'a\u201db'"],
    ["Lan's $HOME", "'Lan''s $HOME'"],
    // A closing backslash would escape the quote a program is handed.
    ['C:\\my $dir\\', "'C:\\my $dir\\\\'"],
    // Unquoted, PowerShell reads a list and a splat.
    ['a,b', '"a,b"'],
    ['@args', '"@args"'],
    ["Lan's notes", '"Lan\'s notes"'],
    ['C:\\docs\\a.json', 'C:\\docs\\a.json'],
  ])('writes %s as %s', (value, word) => {
    expect(quote(value)).toBe(word);
  });

  it('says which shell a command for such a folder is for', async () => {
    const missing = ['history', 'gone.json', '--root', root];
    const text = await collect((io) => runDocsCommand(missing, io));
    expect(text.err).toContain(`next (PowerShell only): ak-render docs list --root '${root}'\n`);
    const json = await collect((io) => runDocsCommand([...missing, '--json'], io));
    expect(JSON.parse(json.out).remediation).toEqual({
      command: `ak-render docs list --root '${root}'`,
      shell: 'powershell',
    });
  });

  it('says so for document next steps too', async () => {
    const ops = '[{"op":"replace","path":"/blocks/@a/text","value":"two"}]';
    const patch = ['patch', 'note.json', ops, '--base', '9', '--root', root];
    const { err } = await collect((io) => runDocumentCommand(patch, io));
    expect(err).toContain('next (PowerShell only): ak-render document ');
    expect(err).toContain(`'${root}'`);
  });

  it.each([
    ['a content lock', 'locks: {content: true}', 'Half year'],
    ['a design that cannot be read', '', '{'],
  ])('says so when a refresh is refused for %s', (_, locks, design) => {
    const dir = folder();
    const spec = 'page%TEMP%.yaml';
    dir.write(spec, PAGE);
    dir.write('design.akdesign', designText());
    dir.cli(
      ...['canvas', 'frame', 'embed', dir.at(spec), dir.at('design.akdesign')],
      ...['--frame', 'board', '--alt', 'A board'],
    );
    if (locks)
      dir.write(spec, dir.read(spec).replace(/^( *)snapshot:/mu, `$1${locks}\n$1snapshot:`));
    dir.write(
      'design.akdesign',
      design === '{' ? design : designText().replace('Quarterly', design),
    );
    const refused = dir.cli('canvas', 'frame', 'refresh', dir.at(spec));
    expect(refused.err).toContain('Next (PowerShell only): ');
    dir.remove();
  });

  it('says nothing of a shell for an ordinary folder', async () => {
    const { err } = await collect((io) =>
      runDocsCommand(['history', 'gone.json', '--root', base], io),
    );
    expect(err).toContain('next: ak-render docs list --root ');
  });
});

describe('a command inside a message', () => {
  it('quotes the path it names', () => {
    expect(heldMessage('my notes.yaml', undefined)).toMatch(/docs history ['"]my notes\.yaml['"]/u);
  });
});
