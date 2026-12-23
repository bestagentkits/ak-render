/**
 * State files are data on disk that anything may have damaged. A bad one is
 * kept aside or skipped, and costs its own document at most.
 */

import { createHash } from 'node:crypto';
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
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { quote } from '../../src/cli-document.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-state-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const spec = (title: string) => ({
  version: 1,
  meta: { title },
  blocks: [{ type: 'text', id: 'body', text: 'Body' }],
});
const actor = { kind: 'person' } as const;
const store = () => createFileDocumentStore({ root });

let root: string;
let count = 0;
beforeEach(async () => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
  for (const path of ['bad.yaml', 'good.yaml']) {
    const made = await store().create({ path, spec: spec(path), actor });
    if (!made.ok) throw new Error(made.message);
  }
});

const history = (...parts: string[]) => join(root, '.ak-docs', ...parts);
const revisionFile = () =>
  history('bad.yaml/revisions', readdirSync(history('bad.yaml/revisions'))[0] as string);

/** Everything under the history folder that still holds these bytes. */
function kept(bytes: string, folder = history()): boolean {
  return readdirSync(folder, { withFileTypes: true }).some((entry) =>
    entry.isDirectory()
      ? kept(bytes, join(folder, entry.name))
      : readFileSync(join(folder, entry.name), 'utf8') === bytes,
  );
}

const SHAPES: [string, string][] = [
  ['null', 'null'],
  ['an array', '[]'],
  ['a string', '"x"'],
  ['a number', '7'],
  ['an empty object', '{}'],
  ['wrong types', '{"from":1,"to":[],"revision":2,"before":3,"meta":4,"spec":5}'],
  ['truncated JSON', '{"revision":'],
];
const RECORDS: [string, (good: Record<string, unknown>) => unknown][] = [
  ['an empty meta', () => ({ format: 'ak-doc-revision/1', meta: {} })],
  [
    'a meta without an actor',
    (good) => ({ ...good, meta: { ...(good.meta as object), actor: 1 } }),
  ],
  ['no spec', ({ spec: _, ...rest }) => rest],
  ['a spec that is a string', (good) => ({ ...good, spec: 'x' })],
  ['a numeric file hash', (good) => ({ ...good, fileSha256: 1 })],
  ['a bad key mark', (good) => ({ ...good, idempotency: 'x' })],
];

/** list, open, save and create still work for the rest of the folder. */
async function restWorks() {
  const listed = await store().list();
  expect(listed.find((item) => item.path === 'good.yaml')).toMatchObject({ status: 'clean' });
  const loaded = await store().load('good.yaml');
  expect(loaded).toMatchObject({ ok: true });
  const made = await store().create({ path: 'new.yaml', spec: spec('New'), actor });
  expect(made).toMatchObject({ ok: true });
  return listed;
}

describe.each(SHAPES)('a state file holding %s', (_, bytes) => {
  it('as the move journal is kept aside', async () => {
    writeFileSync(history('move.json'), bytes);
    expect((await restWorks()).map((item) => item.status)).toEqual(['clean', 'clean']);
    expect(existsSync(history('move.json'))).toBe(false);
    expect(kept(bytes)).toBe(true);
  });

  it('as a pending save is kept aside', async () => {
    writeFileSync(history('bad.yaml/pending.json'), bytes);
    expect((await restWorks()).map((item) => item.status)).toEqual(['clean', 'clean']);
    expect(existsSync(history('bad.yaml/pending.json'))).toBe(false);
    expect(kept(bytes)).toBe(true);
  });

  it('as a revision record costs that document only', async () => {
    writeFileSync(revisionFile(), bytes);
    const listed = await restWorks();
    expect(listed.find((item) => item.path === 'bad.yaml')).toBeDefined();
    expect((await store().load('bad.yaml')).ok).toBe(false);
    expect((await store().recoverHistory('bad.yaml', { actor })).ok).toBe(true);
    expect(kept(bytes)).toBe(true);
    expect((await store().load('bad.yaml')).ok).toBe(true);
  });

  it('as the lock of a writer that is gone is taken over', async () => {
    writeFileSync(history('lock'), bytes);
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(history('lock'), old, old);
    await restWorks();
  });
});

describe.each(RECORDS)('a revision record with %s', (_, damage) => {
  it('costs that document only', async () => {
    const good = JSON.parse(readFileSync(revisionFile(), 'utf8'));
    const bytes = JSON.stringify(damage(good));
    writeFileSync(revisionFile(), bytes);
    await restWorks();
    expect((await store().load('bad.yaml')).ok).toBe(false);
    expect(await store().findIdempotent('bad.yaml', 'k')).toBeUndefined();
    expect(kept(bytes)).toBe(true);
  });
});

describe('a history that cannot be read at all', () => {
  it.each([
    ['its revisions folder is a file', 'bad.yaml/revisions'],
    ['its pending note is a folder', 'bad.yaml/pending.json'],
  ])('is reported for its own document when %s', async (_, part) => {
    rmSync(history(part), { recursive: true, force: true });
    if (part.endsWith('.json')) mkdirSync(history(part));
    else writeFileSync(history(part), 'x');
    const listed = await restWorks();
    expect(listed.find((item) => item.path === 'bad.yaml')).toBeDefined();
  });
});

describe('what a killed create leaves', () => {
  it('is removed, and the next document at that path keeps its own id', async () => {
    const folder = history('torn.yaml');
    mkdirSync(join(folder, 'revisions'), { recursive: true });
    writeFileSync(join(folder, 'id'), 'doc-of-the-killed-create\n');
    writeFileSync(join(folder, '.id.0123456789ab.tmp'), '');
    writeFileSync(
      join(folder, 'pending.json'),
      JSON.stringify({ revision: 'r-gone', before: null }),
    );
    await store().list();
    expect(readdirSync(folder).sort()).toEqual(['id', 'revisions']);
    const made = await store().create({ path: 'torn.yaml', spec: spec('Torn'), actor });
    expect(made.ok && readFileSync(join(folder, 'id'), 'utf8').trim()).toBe(
      made.ok && made.document.id,
    );
  });
});

async function cli(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await run(['docs', ...argv, '--root', root], {
    stdout: (text: string) => {
      stdout += text;
    },
    stderr: (text: string) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

describe('an HTML export', () => {
  const deep = 'a/b/c/d/e/f/g/h/i/j';
  it.each(['notes.yaml', 'notes.yml', 'notes.json', 'NOTES.YAML', `${deep}/notes.yaml`])(
    'never replaces the existing %s',
    async (name) => {
      mkdirSync(join(root, deep), { recursive: true });
      writeFileSync(join(root, name), 'version: 1\nnotes: mine\n');
      const before = sha(join(root, name));
      const reply = await cli('export', 'good.yaml', '--out', join(root, name));
      expect(reply.code).not.toBe(0);
      expect(sha(join(root, name))).toBe(before);
    },
  );

  it('still writes a new file', async () => {
    expect((await cli('export', 'good.yaml', '--out', join(root, 'page.html'))).code).toBe(0);
  });
});

describe('restore on a damaged document', () => {
  it('names the recover command', async () => {
    writeFileSync(revisionFile(), '{');
    writeFileSync(join(root, 'bad.yaml'), 'version: 1\nmeta:\n  title: T\nblocks: []\n');
    const reply = await cli('restore', 'bad.yaml', 'r-1');
    expect(reply.code).not.toBe(0);
    expect(reply.stderr + reply.stdout).toContain(
      `ak-render docs recover bad.yaml --root ${quote(root)}`,
    );
  });
});
