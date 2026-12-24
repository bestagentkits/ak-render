/**
 * What a writer is told and can do when a save cannot go as planned: a layout
 * that could not be kept is reported with where the old file went.
 */

import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';

const ANCHORED = `version: 1
meta:
  title: Anchored # keep this note
blocks:
  - type: text
    id: first
    text: &shared Same words.
  - type: text
    id: second
    text: *shared
`;

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-recovery-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
  writeFileSync(join(root, 'notes.yaml'), ANCHORED);
});

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;

const call = (args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run({
    documentId: 'notes.yaml',
    ...args,
  });

const edit = (baseRevision: number, value: string) => ({
  action: 'patch',
  baseRevision,
  ops: [{ op: 'replace', path: '/blocks/@first/text', value }],
});

describe('a layout that cannot be kept', () => {
  it('is reported with the backup of the old file', async () => {
    const reply = await call(edit(1, 'New words.'));
    expect(reply).toMatchObject({ ok: true, layout: { preserved: false } });
    const { backup } = reply.layout;
    expect(backup).toMatch(/^\.ak-docs\/notes\.yaml\/backup\/[0-9a-f]{16}\.yaml$/u);
    expect(readFileSync(join(root, backup), 'utf8')).toBe(ANCHORED);
    expect(reply.layout.message).toContain(backup);
  });

  it('is warned about on the command line', async () => {
    let stderr = '';
    const code = await run(
      [
        'document',
        'patch',
        'notes.yaml',
        JSON.stringify(edit(1, 'x').ops),
        '--base',
        '1',
        '--root',
        root,
      ],
      {
        stdout: () => {},
        stderr: (text) => {
          stderr += text;
        },
      },
    );
    expect(code).toBe(0);
    expect(stderr).toMatch(/warning: .*\.ak-docs\/notes\.yaml\/backup\//u);
  });

  it('is not mentioned when the layout was kept', async () => {
    writeFileSync(
      join(root, 'notes.yaml'),
      ANCHORED.replace('&shared ', '').replace('*shared', 'Other.'),
    );
    const reply = await call(edit(1, 'New words.'));
    expect(reply.ok).toBe(true);
    expect(reply.layout).toBeUndefined();
  });
});

/** A plain document for the retry and recovery cases. */
const PLAIN = `version: 1
meta:
  title: Plain
blocks:
  - type: text
    id: a
    text: A
`;

const plain = (args: Record<string, unknown>) => call({ documentId: 'r.yaml', ...args });
const setA = (baseRevision: number, value: string, extra: Record<string, unknown> = {}) => ({
  action: 'patch',
  baseRevision,
  ops: [{ op: 'replace', path: '/blocks/@a/text', value }],
  ...extra,
});
const add = {
  action: 'patch',
  baseRevision: 1,
  idempotencyKey: 'add-once',
  ops: [{ op: 'add', path: '/blocks/-', value: { type: 'text', text: 'Added.' } }],
};
const blockCount = async () => (await plain({ action: 'get' })).outline.length;
describe('a retried keyed write', () => {
  beforeEach(() => writeFileSync(join(root, 'r.yaml'), PLAIN));

  it('replays for two identical calls made at once', async () => {
    const replies = await Promise.all([plain(add), plain(add)]);
    for (const reply of replies) {
      expect(reply).toMatchObject({ ok: true, document: { headRevision: 2 } });
    }
    expect(await blockCount()).toBe(2);
  });

  it('replays from the revision once others have written on', async () => {
    await plain(add);
    await plain(setA(2, 'Later.'));
    expect(await plain(add)).toMatchObject({
      ok: true,
      replay: true,
      revision: { revision: 2 },
    });
    expect(await blockCount()).toBe(2);
  });

  it('refuses the same key with other content', async () => {
    await plain(add);
    expect(await plain({ ...add, summary: 'other' })).toMatchObject({ code: 'DOC_BAD_REQUEST' });
    expect(await blockCount()).toBe(2);
  });

  it('answers ok for an edit that changed nothing only while the head holds it', async () => {
    const same = setA(1, 'A', { idempotencyKey: 'noop' });
    expect(await plain(same)).toMatchObject({ ok: true, unchanged: true });
    await plain(setA(1, 'B'));
    expect(await plain(same)).toMatchObject({ code: 'DOC_CONFLICT', currentRevision: 2 });
    await plain(setA(2, 'A'));
    expect(await plain(same)).toMatchObject({ ok: true, unchanged: true });
    expect((await plain({ action: 'history' })).headRevision).toBe(3);
  });
});

describe('a writer killed during a keyed write', () => {
  let script = '';
  beforeAll(async () => {
    script = join(scratch, 'patch.mjs');
    await build({
      stdin: {
        resolveDir: join(process.cwd(), 'tests/unit'),
        loader: 'ts',
        contents: `
          import fs from 'node:fs';
          import { syncBuiltinESMExports } from 'node:module';
          import { createDocumentWorkspace } from '../../src/document/document-workspace.ts';
          const [root, args, dieAt] = process.argv.slice(2);
          const rename = fs.renameSync;
          const die = (path) => {
            if (String(path).replaceAll('\\\\', '/').endsWith(dieAt)) process.kill(process.pid, 'SIGKILL');
          };
          fs.renameSync = (from, to) => {
            die(to);
            rename(from, to);
          };
          const remove = fs.rmSync;
          fs.rmSync = (path, options) => {
            die(path);
            remove(path, options);
          };
          syncBuiltinESMExports();
          await createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(JSON.parse(args));
        `,
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: script,
      banner: {
        js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
      },
      logLevel: 'silent',
    });
  }, 60_000);

  it.each([
    ['the revision was written', '/r.yaml'],
    ['the file was written', '/pending.json'],
  ])('replays with one added block, killed after %s', async (_, dieAt) => {
    writeFileSync(join(root, 'r.yaml'), PLAIN);
    await plain({ action: 'get' });
    const args = JSON.stringify({ documentId: 'r.yaml', ...add });
    await expect(
      promisify(execFile)(process.execPath, [script, root, args, dieAt]),
    ).rejects.toMatchObject(
      // Windows has no signals: a killed process exits with 1 and says nothing.
      process.platform === 'win32' ? { code: 1, stderr: '' } : { signal: 'SIGKILL' },
    );
    // The dead writer's lock is taken over once it is old.
    const old = new Date(Date.now() - 3_600_000);
    if (existsSync(join(root, '.ak-docs/lock'))) utimesSync(join(root, '.ak-docs/lock'), old, old);
    expect(await plain(add)).toMatchObject({ ok: true, document: { headRevision: 2 } });
    expect(await blockCount()).toBe(2);
  });
});

describe('a newest record that cannot be read', () => {
  async function cli(args: string[]) {
    let stderr = '';
    let stdout = '';
    const code = await run(['document', ...args], {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    });
    return { code, stdout, stderr };
  }
  const patch = (base: number, value: string) =>
    cli([
      'patch',
      'r.yaml',
      JSON.stringify(setA(base, value).ops),
      '--base',
      `${base}`,
      '--root',
      root,
    ]);
  const revisionFile = (number: number) => {
    const folder = join(root, '.ak-docs/r.yaml/revisions');
    const name = readdirSync(folder).find((entry) => Number(entry.slice(0, 8)) === number);
    return join(folder, name as string);
  };

  beforeEach(async () => {
    writeFileSync(join(root, 'r.yaml'), PLAIN);
    await patch(1, 'B');
    await patch(2, 'C');
  });

  it.skipIf(process.platform === 'win32')('is recovered by the command it names', async () => {
    writeFileSync(revisionFile(3), '{');
    for (const attempt of [await patch(3, 'D'), await cli(['outline', 'r.yaml', '--root', root])]) {
      expect(attempt.code).toBe(1);
      expect(attempt.stderr).toContain('ask the person');
      expect(attempt.stderr).toMatch(/^next: ak-render document recover (?!.*--confirm)/mu);
    }
    const next = (stderr: string) => {
      const line = /^next: ak-render document ([^\n]+)$/mu.exec(stderr)?.[1];
      return execFileSync('sh', ['-c', `printf '%s\\0' ${line}`], { encoding: 'utf8' })
        .split('\0')
        .slice(0, -1);
    };
    // The command named first only asks; the person's yes is added by them.
    const asked = await cli(next((await patch(3, 'D')).stderr));
    expect(asked.code).toBe(1);
    expect(next(asked.stderr)).not.toContain('--confirm');
    expect(await cli([...next((await patch(3, 'D')).stderr), '--confirm'])).toMatchObject({
      code: 0,
    });
    expect(await plain({ action: 'get' })).toMatchObject({ document: { headRevision: 4 } });
    expect((await patch(4, 'D')).code).toBe(0);
  });

  it('is not recovered without confirm', async () => {
    writeFileSync(revisionFile(3), '{');
    expect(await plain({ action: 'recover' })).toMatchObject({
      code: 'DOC_FORBIDDEN',
      next: { action: 'list' },
    });
    expect(await plain(setA(3, 'D'))).toMatchObject({ code: 'DOC_REJECTED' });
  });

  it('answers with the document it recovered', async () => {
    writeFileSync(revisionFile(3), '{');
    expect(await plain({ action: 'recover', confirm: true })).toMatchObject({
      ok: true,
      document: { documentId: expect.any(String), title: expect.any(String) },
    });
  });

  it('stays writable when the file is still the revision before it', async () => {
    const two = readFileSync(join(root, 'r.yaml'), 'utf8').replace('text: C', 'text: B');
    writeFileSync(join(root, 'r.yaml'), two);
    writeFileSync(revisionFile(3), '{');
    expect(await plain({ action: 'get' })).toMatchObject({ document: { headRevision: 2 } });
    expect(await plain(setA(1, 'stale'))).toMatchObject({ code: 'DOC_CONFLICT' });
    expect(await plain(setA(2, 'D'))).toMatchObject({
      ok: true,
      document: { headRevision: 4 },
    });
  });
});
