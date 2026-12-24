/** Who may own a file or a name: equal content, exported copies, and deleted documents. */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runDocsCommand } from '../../src/cli-docs.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-owners-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
});

const actor = { kind: 'person' } as const;
const spec = (text: string) => ({
  version: 1,
  meta: { title: 'T' },
  blocks: [{ type: 'text', id: 'body', text }],
});
const file = (name: string) => join(root, name);
const read = (name: string) => readFileSync(file(name), 'utf8');
const store = (limit?: number) =>
  createFileDocumentStore({
    root,
    ...(limit === undefined ? {} : { large: { bytes: limit, mayParse: () => false } }),
  });
const list = async () =>
  (await store().list()).map((info) => [info.path, info.status, info.id, info.revisions] as const);
const entry = async (path: string) => (await store().list()).find((info) => info.path === path);
const workspace = () => createDocumentWorkspace({ root, actor });

async function make(name: string, text = 'Words.'): Promise<string> {
  const made = await store().create({ path: name, spec: spec(text), actor });
  if (!made.ok) throw new Error(made.message);
  return made.document.id;
}
/** A second revision, so a history that moves can be told from a new one. */
async function edit(id: string, text: string): Promise<void> {
  const loaded = await store().load(id);
  if (!loaded.ok) throw new Error(loaded.message);
  const saved = await store().save({
    id,
    spec: spec(text),
    baseRevision: loaded.document.revision.id,
    actor,
  });
  if (!saved.ok) throw new Error(saved.message);
}
const exportTo = async (documentId: string, out: string) =>
  expect(await workspace().run({ action: 'export', documentId, out })).toMatchObject({ ok: true });
async function cli(args: string[]): Promise<{ code: number; said: string }> {
  let said = '';
  const hear = (text: string) => {
    said += text;
  };
  const code = await runDocsCommand([...args.slice(1), '--root', root], {
    stdout: hear,
    stderr: hear,
  } as never);
  return { code, said };
}

describe('a missing document with several candidates', () => {
  /** alice deleted, with bob and carol holding what it held. */
  async function twins(): Promise<string> {
    const id = await make('alice.yaml');
    const text = read('alice.yaml');
    rmSync(file('alice.yaml'));
    writeFileSync(file('bob.yaml'), text);
    writeFileSync(file('carol.yaml'), text);
    await list();
    return id;
  }
  const alice = async (id: string) => {
    const info = await entry('alice.yaml');
    expect([info?.id, info?.status]).toEqual([id, 'missing']);
  };

  it.each(['bob.yaml', 'carol.yaml'])('follows neither once %s is opened', async (first) => {
    const id = await twins();
    expect(await store().load(first)).toMatchObject({ ok: true });
    await alice(id);
    const other = first === 'bob.yaml' ? 'carol.yaml' : 'bob.yaml';
    expect((await entry(other))?.id).not.toBe(id);
    await alice(id);
  });

  it('follows none after a candidate is deleted', async () => {
    const id = await twins();
    rmSync(file('bob.yaml'));
    await alice(id);
    expect((await entry('carol.yaml'))?.id).not.toBe(id);
    expect((await entry('carol.yaml'))?.note).toMatch(/alice\.yaml last held/);
  });

  it('follows none after a candidate is edited', async () => {
    const id = await twins();
    writeFileSync(file('bob.yaml'), read('bob.yaml').replace('Words.', 'Other.'));
    await alice(id);
    expect((await entry('carol.yaml'))?.id).not.toBe(id);
  });

  it('follows again once its own file has been back', async () => {
    const id = await twins();
    const text = read('bob.yaml');
    rmSync(file('bob.yaml'));
    rmSync(file('carol.yaml'));
    writeFileSync(file('alice.yaml'), text);
    await list();
    renameSync(file('alice.yaml'), file('dora.yaml'));
    expect((await entry('dora.yaml'))?.id).toBe(id);
  });
});

describe('the name of an exported copy that is gone', () => {
  /** report.yaml with two revisions, exported to share.yaml. */
  async function exported(): Promise<string> {
    const id = await make('report.yaml');
    await edit(id, 'More.');
    await exportTo(id, 'share.yaml');
    return id;
  }
  const retired = () => readdirSync(file('.ak-docs/retired'));

  it.each([true, false])(
    'lets the original be renamed onto it (seen gone first: %s)',
    async (seen) => {
      // A person's own file differs from a generated copy of it.
      const id = await exported();
      writeFileSync(file('report.yaml'), `# mine\n${read('report.yaml')}`);
      await list();
      rmSync(file('share.yaml'));
      if (seen) await list();
      renameSync(file('report.yaml'), file('share.yaml'));
      expect(await list()).toEqual([['share.yaml', 'clean', id, 2]]);
      expect(retired()).toHaveLength(1);
    },
  );

  it('says which history the file may be when the bytes cannot tell', async () => {
    const id = await exported();
    writeFileSync(file('report.yaml'), read('share.yaml'));
    await list();
    rmSync(file('share.yaml'));
    renameSync(file('report.yaml'), file('share.yaml'));
    expect((await entry('share.yaml'))?.note).toMatch(/report\.yaml last held/);
    expect((await entry('report.yaml'))?.id).toBe(id);
  });

  it('keeps the copy history when the same copy comes back', async () => {
    await exported();
    const copy = read('share.yaml');
    const before = (await entry('share.yaml'))?.id;
    rmSync(file('share.yaml'));
    await list();
    writeFileSync(file('share.yaml'), copy);
    expect((await entry('share.yaml'))?.id).toBe(before);
  });

  it('gives another file written there a document of its own', async () => {
    await exported();
    const before = (await entry('share.yaml'))?.id;
    rmSync(file('share.yaml'));
    await list();
    writeFileSync(file('share.yaml'), 'version: 1\nmeta:\n  title: New\nblocks: []\n');
    const now = await entry('share.yaml');
    expect([now?.status, now?.revisions]).toEqual(['untracked', 0]);
    expect(now?.id).not.toBe(before);
    expect(retired()).toHaveLength(1);
  });

  it('is free to create, keeping the old history aside', async () => {
    await exported();
    rmSync(file('share.yaml'));
    await make('share.yaml', 'Fresh.');
    expect((await entry('share.yaml'))?.revisions).toBe(1);
    expect(retired()).toHaveLength(1);
  });

  it('is free to rename to', async () => {
    const id = await exported();
    rmSync(file('share.yaml'));
    expect(await store().rename(id, 'share.yaml')).toMatchObject({ ok: true });
    expect(await list()).toEqual([['share.yaml', 'clean', id, 2]]);
  });

  it('can still be exported to again', async () => {
    const id = await exported();
    rmSync(file('share.yaml'));
    await list();
    await exportTo(id, 'share.yaml');
    expect((await entry('share.yaml'))?.revisions).toBe(2);
    expect(existsSync(file('.ak-docs/retired'))).toBe(false);
    // A later edit of the copy is recorded on it, not taken for another file.
    writeFileSync(file('share.yaml'), read('share.yaml').replace('More.', 'Edited.'));
    expect((await entry('share.yaml'))?.status).toBe('changed');
  });
});

describe('the name of a deleted document', () => {
  const HELD = /history of the deleted file[\s\S]*ak-render docs restore alice\.yaml/u;

  async function deleted(): Promise<string> {
    await make('alice.yaml');
    const other = await make('other.yaml', 'Else.');
    rmSync(file('alice.yaml'));
    return other;
  }

  it('is refused to create, rename and export, saying why and what next', async () => {
    const other = await deleted();
    await expect(make('alice.yaml')).rejects.toThrow(HELD);
    await expect(store().rename(other, 'alice.yaml')).rejects.toThrow(HELD);
    await expect(store().writeExport('alice.yaml', spec('Else.'), actor, false)).rejects.toThrow(
      HELD,
    );
    const answer = await workspace().run({
      action: 'export',
      documentId: other,
      out: 'alice.yaml',
    });
    expect(JSON.stringify(answer)).toMatch(HELD);
  });

  it('is refused by the command line, with commands that bring the file back', async () => {
    await deleted();
    const { code, said } = await cli(['docs', 'create', 'alice.yaml']);
    expect(code).not.toBe(0);
    expect(said).toMatch(HELD);
    const history = await cli(['docs', 'history', 'alice.yaml']);
    const revision = /\br-[a-z0-9]+/u.exec(history.said)?.[0] as string;
    const restored = await cli(['docs', 'restore', 'alice.yaml', revision, '--overwrite']);
    expect(restored.code, restored.said).toBe(0);
    expect((await entry('alice.yaml'))?.status).toBe('clean');
  });
});

describe('a file with no version', () => {
  const BARE = 'blocks:\n  - type: text\n    id: body\n    text: x\n';

  it('is listed by the command line with what to add', async () => {
    writeFileSync(file('notes.yaml'), BARE);
    const { said } = await cli(['docs', 'list']);
    expect(said).toMatch(/notes\.yaml[^\n]*version: 1[^\n]*meta\.title/u);
  });

  it('keeps its file name as its title once it has history', async () => {
    writeFileSync(file('notes.yaml'), BARE);
    const [info] = await store().list({ record: { from: 0, count: 1 } });
    await workspace().run({
      action: 'patch',
      documentId: info?.id,
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@body/text', value: 'y' }],
    });
    expect((await entry('notes.yaml'))?.title).toBe('notes');
    rmSync(file('notes.yaml'));
    expect((await entry('notes.yaml'))?.title).toBe('notes');
  });

  it('keeps a title of the same words that someone wrote', async () => {
    writeFileSync(
      file('named.yaml'),
      'version: 1\nmeta:\n  title: Untitled page\nblocks:\n  - type: text\n    text: x\n',
    );
    await store().list({ record: { from: 0, count: 1 } });
    expect((await entry('named.yaml'))?.title).toBe('Untitled page');
  });

  it('is listed when it is large JSON, and only with blocks at the top', async () => {
    const blocks = Array.from({ length: 40 }, (_, n) => ({
      type: 'text',
      id: `b${n}`,
      text: 'word '.repeat(20),
    }));
    const long = 'x'.repeat(4000);
    writeFileSync(file('pretty.json'), JSON.stringify({ blocks }, null, 2));
    writeFileSync(file('compact.json'), JSON.stringify({ blocks }));
    // The word is in the file, but not as a key of the page.
    writeFileSync(file('nested.json'), JSON.stringify({ data: { blocks } }));
    writeFileSync(file('quoted.json'), JSON.stringify({ note: '"blocks": [', long }));
    const found = await store(1024).list();
    expect(found.map((info) => [info.path, info.unversioned])).toEqual([
      ['compact.json', true],
      ['pretty.json', true],
    ]);
  });
});
