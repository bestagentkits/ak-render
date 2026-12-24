/**
 * What may and may not move a history, what is written under `.ak-docs/`, and
 * what a suggested command repeats.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runDocumentCommand } from '../../src/cli-document.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-follow-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;
let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
});

const spec = (text: string) => ({
  version: 1,
  meta: { title: 'T' },
  blocks: [{ type: 'text', id: 'body', text }],
});
const at = (path: string) => join(root, path);
const call = (args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(args);
const create = (documentId: string, text: string = documentId) =>
  call({ action: 'create', documentId, spec: spec(text) });
const retext = (documentId: string, baseRevision: number, value: string) => ({
  action: 'patch',
  documentId,
  baseRevision,
  ops: [{ op: 'replace', path: '/blocks/@body/text', value }],
});
const listed = async () => (await call({ action: 'list', limit: 100 })).documents as Reply[];
const found = async (path: string) => (await listed()).find((item) => item.path === path);
const cli = async (...argv: string[]) => {
  let text = '';
  const to = {
    stdout: (more: string) => {
      text += more;
    },
    stderr: (more: string) => {
      text += more;
    },
  };
  const code = await runDocumentCommand([...argv, '--root', root], to as never);
  return { code, text };
};
const limited = (invalid = false) =>
  createFileDocumentStore({
    root,
    large: { bytes: 1024, mayParse: () => false, invalid: () => invalid },
  });
const bigData = () => writeFileSync(at('data.json'), JSON.stringify({ v: 'x'.repeat(100_000) }));
const bigSpec = () => writeFileSync(at('other.json'), JSON.stringify(spec('y'.repeat(3000))));
/** `a` recorded, then renamed to `b.yaml` with a word changed. */
const renamedAndEdited = async () => {
  await create('a', 'kept words of this document');
  const text = readFileSync(at('a.yaml'), 'utf8');
  rmSync(at('a.yaml'));
  writeFileSync(at('b.yaml'), `# moved\n${text}`);
};

describe('large files beside a renamed document', () => {
  it('a data file does not stop the rename being followed', async () => {
    await renamedAndEdited();
    bigData();
    const items = await limited().list();
    expect(items.map((item) => [item.path, item.id])).toEqual([['b.yaml', 'a']]);
  });

  it('a large file known to be invalid does not either', async () => {
    await renamedAndEdited();
    bigSpec();
    const items = await limited(true).list();
    expect(items.find((item) => item.path === 'b.yaml')?.id).toBe('a');
  });

  it('a large file still being checked is said to be that, not unreadable', async () => {
    await renamedAndEdited();
    bigSpec();
    const note = (await limited().list()).find((item) => item.path === 'a.yaml')?.note;
    expect(note).toContain('other.json is still being checked');
    expect(note).not.toContain('cannot be read');
    // Nothing is kept of a reason that will not last.
    expect(existsSync(at('.ak-docs/unlinked.json'))).toBe(false);
  });

  it('a Studio beside a 100 KB data file follows the rename', async () => {
    await renamedAndEdited();
    bigData();
    const studio = await startDocsStudio({ root });
    try {
      const reply = (await (await fetch(`${studio.url}api/documents`)).json()) as Reply;
      expect(reply.documents.map((item: Reply) => [item.path, item.id])).toEqual([['b.yaml', 'a']]);
    } finally {
      await studio.close();
    }
  });
});

describe.skipIf(process.platform === 'win32')('a history folder that is a link', () => {
  it('is never read, written or cleared through', async () => {
    const outside = join(scratch, `outside-${count}`);
    mkdirSync(outside);
    const precious = '{"anything":"precious data"}';
    writeFileSync(join(outside, 'unlinked.json'), precious);
    mkdirSync(at('sub'));
    writeFileSync(at('sub/x.yaml'), JSON.stringify(spec('x')));
    symlinkSync(outside, at('sub/.ak-docs'));
    await createFileDocumentStore({ root }).list();
    expect(readFileSync(join(outside, 'unlinked.json'), 'utf8')).toBe(precious);
    expect(readdirSync(outside)).toEqual(['unlinked.json']);
  });

  it('is not moved out of by an unfinished rename', async () => {
    const outside = join(scratch, `journal-${count}`);
    mkdirSync(join(outside, 'x.yaml'), { recursive: true });
    mkdirSync(at('sub'));
    symlinkSync(outside, at('sub/.ak-docs'));
    writeFileSync(at('y.yaml'), JSON.stringify(spec('y')));
    mkdirSync(at('.ak-docs'));
    writeFileSync(at('.ak-docs/move.json'), JSON.stringify({ from: 'sub/x.yaml', to: 'y.yaml' }));
    await createFileDocumentStore({ root }).list();
    expect(readdirSync(outside)).toEqual(['x.yaml']);
  });
});

describe('notes about renames that were not followed', () => {
  it('drop a file that cannot be read once it is gone', async () => {
    await create('a', 'kept');
    rmSync(at('a.yaml'));
    bigSpec();
    const before = await limited().list();
    expect(before.find((item) => item.path === 'a.yaml')?.note).toContain('other.json');
    rmSync(at('other.json'));
    expect((await found('a.yaml'))?.note).toBeUndefined();
  });

  it('are left as they are by a store that sees only some files', async () => {
    await create('a', 'same');
    await create('z', 'zed');
    renameSync(at('a.yaml'), at('b.yaml'));
    writeFileSync(at('c.yaml'), readFileSync(at('b.yaml')));
    await createFileDocumentStore({ root }).list({ record: { from: 0, count: 10 } });
    const stored = readFileSync(at('.ak-docs/unlinked.json'), 'utf8');
    const only = createFileDocumentStore({ root, only: ['z.yaml'] });
    await only.load('z');
    expect(readFileSync(at('.ak-docs/unlinked.json'), 'utf8')).toBe(stored);
    expect((await found('a.yaml'))?.note).toContain('b.yaml');
  });
});

describe('a file written by an export', () => {
  it.each(['copy.yaml', 'copy.json', 'sub/copy.yaml'])(
    'never takes over the history of a deleted document (%s)',
    async (out) => {
      await create('report', 'first');
      await call(retext('report', 1, 'second'));
      rmSync(at('report.yaml'));
      mkdirSync(at('sub'), { recursive: true });
      const target = out.startsWith('sub/') ? 'copy.yaml' : out;
      const exported = await call({
        action: 'export',
        documentId: 'report',
        revision: 2,
        out: target,
      });
      expect(exported.ok).toBe(true);
      if (out !== target) renameSync(at(target), at(out));
      const items = await listed();
      expect(items.find((item) => item.path === 'report.yaml')?.documentId).toBe('report');
      const copy = items.find((item) => item.path === out);
      expect(copy?.documentId).not.toBe('report');
      const back = await call({
        action: 'restore',
        documentId: 'report',
        revision: 2,
        baseRevision: 2,
        confirm: true,
      });
      expect(back.ok).toBe(true);
      expect(readFileSync(at('report.yaml'), 'utf8')).toContain('second');
    },
  );

  it('over a file that was no document does not either', async () => {
    await create('report', 'first');
    rmSync(at('report.yaml'));
    writeFileSync(at('settings.yaml'), 'a: 1\n');
    const exported = await call({
      action: 'export',
      documentId: 'report',
      revision: 1,
      out: 'settings.yaml',
      confirm: true,
    });
    expect(exported.ok).toBe(true);
    expect((await found('report.yaml'))?.documentId).toBe('report');
  });

  it('a rename by a person is still followed', async () => {
    await create('report', 'first');
    renameSync(at('report.yaml'), at('renamed.yaml'));
    expect((await found('renamed.yaml'))?.documentId).toBe('report');
  });
});

describe('a suggested command', () => {
  it('repeats who is acting', async () => {
    await create('a', 'first');
    rmSync(at('a.yaml'));
    const refused = await cli(
      'patch',
      'a',
      '[{"op":"replace","path":"/blocks/@body/text","value":"x"}]',
      '--base',
      '1',
      '--actor',
      'agent',
    );
    expect(refused.text).toMatch(/next: ak-render document .*--actor agent/u);
  });
});

describe('a damaged newest record', () => {
  it.each([
    ['deleted', () => rmSync(at('p.yaml'))],
    ['invalid', () => writeFileSync(at('p.yaml'), 'version: 1\nblocks:\n  - type: nope\n')],
  ])('with a %s file says to fix the file before recovering', async (_, spoil) => {
    await create('p', 'first');
    await call(retext('p', 1, 'second'));
    const folder = at('.ak-docs/p.yaml/revisions');
    writeFileSync(join(folder, readdirSync(folder).sort()[1] as string), '{');
    spoil();
    const refused = await call({ action: 'get', documentId: 'p.yaml' });
    expect(refused.message).toMatch(/(fix|recreate) p\.yaml/iu);
    expect(refused.message).toContain('revision 1');
    expect(refused.next?.action).not.toBe('recover');
    const out = await call({ action: 'export', documentId: 'p.yaml', revision: 1, out: 'o.yaml' });
    expect(out.ok).toBe(true);
  });
});
