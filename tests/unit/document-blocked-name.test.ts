import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { runDocsCommand } from '../../src/cli-docs.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/index.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

const person = { kind: 'person' } as const;
const spec = { version: 1, meta: { title: 'A' }, blocks: [{ type: 'text', id: 'a', text: 'x' }] };

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ak-blocked-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const at = (path: string) => join(root, path);

/** What can stand where a file was; a link needs rights Windows may not give. */
const links = process.platform === 'win32' ? [] : (['a relative link', 'a dead link'] as const);
const KINDS = ['a folder', ...links] as const;

async function blocked(kind: (typeof KINDS)[number], damaged = false) {
  const store = createFileDocumentStore({ root });
  const made = await store.create({ path: 'a.yaml', spec, actor: person });
  if (!made.ok) throw new Error(made.message);
  const bytes = readFileSync(at('a.yaml'));
  unlinkSync(at('a.yaml'));
  writeFileSync(at('other.txt'), 'kept');
  if (kind === 'a folder') mkdirSync(at('a.yaml'));
  else symlinkSync(kind === 'a relative link' ? 'other.txt' : 'gone', at('a.yaml'));
  if (damaged) {
    const records = at('.ak-docs/a.yaml/revisions');
    writeFileSync(join(records, readdirSync(records)[0] as string), '{');
  }
  /** What stands there, its history and nothing under the new name. */
  const untouched = () => {
    const there = lstatSync(at('a.yaml'));
    if (kind === 'a folder') expect(there.isDirectory()).toBe(true);
    else expect(readlinkSync(at('a.yaml'))).toBe(kind === 'a relative link' ? 'other.txt' : 'gone');
    expect(existsSync(at('.ak-docs/a.yaml/revisions'))).toBe(true);
    expect(() => lstatSync(at('z.yaml'))).toThrow();
    expect(existsSync(at('.ak-docs/z.yaml'))).toBe(false);
  };
  const { id, revision } = made.document;
  return { store, id, revision: revision.id, bytes, untouched };
}

const REFUSED = { code: 'FILE_BLOCKED', message: expect.stringContaining('Remove or move it') };
const LOST = {
  code: 'FILE_BLOCKED',
  message: expect.stringContaining(
    'Remove or move it, then recreate a.yaml and recover the history',
  ),
};

describe.each(KINDS)('%s where the file was', (kind) => {
  it.each([false, true])('is not moved by a rename, damaged history: %s', async (damaged) => {
    const it_ = await blocked(kind, damaged);
    await expect(it_.store.rename(it_.id, 'z.yaml')).rejects.toMatchObject(
      damaged ? LOST : REFUSED,
    );
    it_.untouched();
  });

  it('refuses a save and a recovery of a damaged document with the step that works', async () => {
    const { store, id, revision, bytes, untouched } = await blocked(kind, true);
    const save = { id, spec, baseRevision: revision, actor: person, overwriteExternal: true };
    await expect(store.save(save)).rejects.toMatchObject(LOST);
    await expect(store.recoverHistory(id, { actor: person })).rejects.toMatchObject(LOST);
    untouched();
    // The step it names does work.
    rmSync(at('a.yaml'), { recursive: true });
    writeFileSync(at('a.yaml'), bytes);
    expect(await store.recoverHistory(id, { actor: person })).toMatchObject({ ok: true });
  });

  it('refuses a save and a recovery while the history is sound', async () => {
    const { store, id, revision, untouched } = await blocked(kind);
    const save = { id, spec, baseRevision: revision, actor: person, overwriteExternal: true };
    await expect(store.save(save)).rejects.toMatchObject(REFUSED);
    await expect(store.recoverHistory(id, { actor: person })).rejects.toMatchObject(REFUSED);
    const workspace = createDocumentWorkspace({ root, actor: { kind: 'agent', name: 'mcp' } });
    const ops = [{ op: 'replace', path: '/meta/title', value: 'B' }];
    const patch = { action: 'patch', documentId: id, baseRevision: 1, idempotencyKey: 'k3', ops };
    expect(await workspace.run(patch)).toMatchObject({
      code: 'DOC_FILE_MISSING',
      message: expect.stringContaining('remove or move it; nothing was written'),
      next: { action: 'get', documentId: id },
    });
    untouched();
  });

  it('is answered to an agent as a file to remove or move', async () => {
    const { id, untouched } = await blocked(kind, true);
    const workspace = createDocumentWorkspace({ root, actor: { kind: 'agent', name: 'mcp' } });
    const patch = { action: 'patch', documentId: id, baseRevision: 1, idempotencyKey: 'k1' };
    const ops = [{ op: 'replace', path: '/meta/title', value: 'B' }];
    expect(await workspace.run({ ...patch, ops })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/not a file: remove or move it, then recreate a\.yaml/u),
    });
    const restore = { action: 'restore', documentId: id, revision: 1, baseRevision: 1 };
    expect(await workspace.run({ ...restore, confirm: true, idempotencyKey: 'k2' })).toMatchObject({
      code: 'DOC_FILE_MISSING',
      message: expect.stringContaining('remove or move it, then recreate a.yaml'),
    });
    expect(await workspace.run({ action: 'recover', documentId: id, confirm: true })).toMatchObject(
      { code: 'DOC_FILE_MISSING', message: expect.stringContaining('Remove or move it') },
    );
    untouched();
  });

  it('is answered to the command line with the same step', async () => {
    const { id, revision, untouched } = await blocked(kind, true);
    for (const argv of [
      ['recover', 'a.yaml'],
      ['restore', id, revision],
    ]) {
      let out = '';
      const write = (text: string) => {
        out += text;
      };
      const code = await runDocsCommand([...argv, '--root', root, '--json'], {
        stdout: write,
        stderr: write,
      });
      expect(code).not.toBe(0);
      expect(out).toMatch(/[Rr]emove or move it, then recreate/u);
    }
    untouched();
  });
});

async function cli(argv: string[]) {
  let out = '';
  const write = (text: string) => {
    out += text;
  };
  const io = { stdout: write, stderr: write };
  const code = await runDocsCommand([...argv, '--root', root, '--json'], io);
  return { code, out };
}

describe.skipIf(links.length === 0)('a link that appears while a rename records an edit', () => {
  it('is not moved', async () => {
    const made = await createFileDocumentStore({ root }).create({
      path: 'a.yaml',
      spec,
      actor: person,
    });
    if (!made.ok) throw new Error(made.message);
    writeFileSync(
      at('a.yaml'),
      readFileSync(at('a.yaml'), 'utf8').replace(/title: A/u, 'title: B'),
    );
    let swapped = false;
    const store = createFileDocumentStore({
      root,
      clock: () => {
        if (!swapped) {
          swapped = true;
          unlinkSync(at('a.yaml'));
          symlinkSync('gone', at('a.yaml'));
        }
        return new Date().toISOString();
      },
    });
    await expect(store.rename(made.document.id, 'z.yaml')).rejects.toMatchObject(REFUSED);
    expect(swapped).toBe(true);
    expect(readlinkSync(at('a.yaml'))).toBe('gone');
    expect(existsSync(at('.ak-docs/a.yaml/revisions'))).toBe(true);
    expect(() => lstatSync(at('z.yaml'))).toThrow();
    expect(existsSync(at('.ak-docs/z.yaml'))).toBe(false);
  });
});

describe('export of a damaged document with something in its file’s place', () => {
  const step = /[Rr]emove or move it, then recreate a\.yaml and recover the history/u;

  it('names the step that works, with no revision to offer', async () => {
    const { untouched } = await blocked('a folder', true);
    const { code, out } = await cli(['export', 'a.yaml', '--out', at('out.html')]);
    expect(code).not.toBe(0);
    expect(out).toMatch(step);
    expect(out).not.toContain('last good one');
    expect(existsSync(at('out.html'))).toBe(false);
    untouched();
  });

  it('offers the older revision that is still readable', async () => {
    const store = createFileDocumentStore({ root });
    const made = await store.create({ path: 'a.yaml', spec, actor: person });
    if (!made.ok) throw new Error(made.message);
    const { id, revision } = made.document;
    const next = { ...spec, meta: { title: 'B' } };
    const saved = await store.save({ id, spec: next, baseRevision: revision.id, actor: person });
    if (!saved.ok) throw new Error(saved.message);
    unlinkSync(at('a.yaml'));
    mkdirSync(at('a.yaml'));
    const records = at('.ak-docs/a.yaml/revisions');
    const newest = readdirSync(records).find((name) => name.includes(saved.document.revision.id));
    writeFileSync(join(records, newest as string), '{');

    const refused = await cli(['export', 'a.yaml', '--out', at('out.html')]);
    expect(refused.code).not.toBe(0);
    expect(refused.out).toMatch(step);
    expect(refused.out).toContain(`--revision`);
    expect(refused.out).toContain(revision.id);
    const argv = ['export', 'a.yaml', '--out', at('out.html'), '--revision', revision.id];
    expect((await cli(argv)).code).toBe(0);
    expect(existsSync(at('out.html'))).toBe(true);
  });
});

describe('Docs Studio and what stands in a file’s place', () => {
  let bundle: string;
  beforeAll(async () => {
    bundle = await buildEditorCompiler();
  }, 60_000);

  async function post(route: string, body: Record<string, unknown>) {
    const studio = await startDocsStudio({ root, editorCompiler: bundle });
    try {
      const session = new URL(studio.url).pathname.split('/')[2] as string;
      const response = await fetch(`${studio.url}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ak-docs': session },
        body: JSON.stringify(body),
      });
      return await response.json();
    } finally {
      await studio.close();
    }
  }

  it.each(KINDS)('refuses a rename, leaving %s where it is', async (kind) => {
    const { id, untouched } = await blocked(kind);
    const reply = await post('api/rename', { id, opened: 'a.yaml', path: 'z.yaml' });
    expect(reply).toMatchObject({ status: 'error', code: 'FILE_BLOCKED', file: 'blocked' });
    expect(JSON.stringify(reply)).not.toContain(root);
    untouched();
  });

  it.each(KINDS)('answers %s over a damaged document the same way', async (kind) => {
    const { id, revision, untouched } = await blocked(kind, true);
    const open = { id, opened: 'a.yaml' };
    for (const [route, body] of [
      ['api/save', { ...open, spec, base: revision, overwrite: true }],
      ['api/recover', open],
      ['api/rename', { ...open, path: 'z.yaml' }],
    ] as const) {
      const reply = await post(route, body);
      expect(reply).toMatchObject({ status: 'error', code: 'FILE_BLOCKED', file: 'lost' });
      expect(JSON.stringify(reply)).not.toContain(root);
    }
    untouched();
  });
});

it('renames a normal document and one whose file is only missing, as before', async () => {
  const store = createFileDocumentStore({ root });
  const made = await store.create({ path: 'a.yaml', spec, actor: person });
  if (!made.ok) throw new Error(made.message);
  const { id } = made.document;
  expect(await store.rename(id, 'b.yaml')).toMatchObject({
    ok: true,
    info: { path: 'b.yaml', status: 'clean' },
  });
  unlinkSync(at('b.yaml'));
  const gone = await store.rename(id, 'c.yaml');
  expect(gone).toMatchObject({ ok: true, info: { path: 'c.yaml', status: 'missing' } });
  expect(gone.ok && gone.info.blocked).toBeFalsy();
  expect(existsSync(at('c.yaml'))).toBe(false);
});
