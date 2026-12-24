import { spawn } from 'node:child_process';
import type * as NodeFs from 'node:fs';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { createFileDocumentStore, FileStoreError } from '../../src/index.js';

// Windows ignores folder mode bits, so there the refusal is injected instead.
const BY_MODE = process.platform !== 'win32';
const denied = vi.hoisted(() => ({ folders: [] as string[] }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  const { refuseEntries } = await import('./read-only-folder.js');
  return { ...fs, ...refuseEntries(fs, () => denied.folders) };
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    chmodSync(root, 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'ak-docs-'));
  roots.push(root);
  return root;
}

function clock(): () => string {
  let tick = 0;
  return () => `2026-12-22T10:00:${String(tick++).padStart(2, '0')}Z`;
}

const person = { kind: 'person', name: 'Lan' } as const;
const spec = (title: string, text = 'Body') => ({
  version: 1,
  meta: { title },
  blocks: [{ type: 'text', id: 'intro', text }],
});
const titleIn = (root: string, path: string) =>
  (parse(readFileSync(join(root, path), 'utf8')) as { meta: { title: string } }).meta.title;

async function created(root: string, path = 'report.yaml', title = 'Báo cáo quý') {
  const store = createFileDocumentStore({ root, clock: clock() });
  const saved = await store.create({ path, spec: spec(title), actor: person });
  if (!saved.ok) throw new Error(saved.message);
  return { store, id: saved.document.id, head: saved.document.revision.id };
}

describe('file document store layout and listing', () => {
  it('keeps the head as a plain spec file with history beside it', async () => {
    const root = folder();
    const { store, id, head } = await created(root, 'q3/report.yaml');
    expect(titleIn(root, 'q3/report.yaml')).toBe('Báo cáo quý');
    expect(readdirSync(join(root, 'q3/.ak-docs/report.yaml/revisions'))).toEqual([
      `00000001-${head}.json`,
    ]);
    await store.save({ id, spec: spec('Second'), baseRevision: head, actor: person });
    expect(titleIn(root, 'q3/report.yaml')).toBe('Second');
    expect(readdirSync(join(root, 'q3/.ak-docs/report.yaml/revisions'))).toHaveLength(2);
    expect(existsSync(join(root, '.ak-docs/lock'))).toBe(false);
  });

  it('lists tracked and untracked specs, searches without accents and isolates histories', async () => {
    const root = folder();
    const { store, id } = await created(root);
    writeFileSync(join(root, 'notes.json'), JSON.stringify(spec('Meeting notes', 'rollout plan')));
    writeFileSync(join(root, 'package.json'), '{"name":"x"}');
    const all = await store.list();
    expect(all.map((item) => [item.path, item.status, item.revisions])).toEqual([
      ['notes.json', 'untracked', 0],
      ['report.yaml', 'clean', 1],
    ]);
    expect((await store.list({ query: 'bao cao' })).map((item) => item.id)).toEqual([id]);
    expect((await store.list({ query: 'ROLLOUT' })).map((item) => item.path)).toEqual([
      'notes.json',
    ]);
    const other = await store.load((all[0] as { id: string }).id);
    expect(other.ok && other.document.revision.parent).toBe(null);
    const revisions = await store.revisions(id);
    expect(revisions.ok && revisions.revisions).toHaveLength(1);
  });

  it('keeps identity across a rename and a moved project', async () => {
    const root = folder();
    const { store, id } = await created(root);
    const moved = await store.rename(id, 'archive/2026.yaml');
    expect(moved.ok && moved.info.path).toBe('archive/2026.yaml');
    expect(existsSync(join(root, 'report.yaml'))).toBe(false);

    const next = `${root}-moved`;
    renameSync(root, next);
    roots.push(next);
    roots.splice(roots.indexOf(root), 1);
    const reopened = createFileDocumentStore({ root: next, clock: clock() });
    const loaded = await reopened.load(id);
    expect(loaded.ok && loaded.document.revision.documentId).toBe(id);

    // Renamed by hand, outside the store: the history follows the content.
    renameSync(join(next, 'archive/2026.yaml'), join(next, 'archive/final.yaml'));
    const listed = await reopened.list();
    expect(listed.map((item) => [item.id, item.path, item.revisions])).toEqual([
      [id, 'archive/final.yaml', 1],
    ]);
  });

  it('never overwrites on create or rename', async () => {
    const root = folder();
    const { store, id } = await created(root);
    writeFileSync(join(root, 'taken.yaml'), 'mine');
    await expect(
      store.create({ path: 'report.yaml', spec: spec('x'), actor: person }),
    ).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });
    await expect(store.rename(id, 'taken.yaml')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });
    expect(readFileSync(join(root, 'taken.yaml'), 'utf8')).toBe('mine');
  });
});

describe('external changes', () => {
  it('records an outside edit so a stale save conflicts and nothing is lost', async () => {
    const root = folder();
    const { store, id, head } = await created(root);
    writeFileSync(join(root, 'report.yaml'), `# by hand\n${stringify(spec('Edited by hand'))}`);
    expect((await store.list())[0]?.status).toBe('changed');

    const stale = await store.save({ id, spec: spec('Agent'), baseRevision: head, actor: person });
    expect(stale).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    expect(titleIn(root, 'report.yaml')).toBe('Edited by hand');
    const external = !stale.ok ? stale.head : undefined;
    expect(external?.actor).toEqual({ kind: 'system', name: 'external edit' });

    // Explicit choice: save on top of the outside edit. Its comment stays.
    const saved = await store.save({
      id,
      spec: spec('Agent'),
      baseRevision: external?.id ?? null,
      actor: person,
    });
    expect(saved.ok).toBe(true);
    expect(readFileSync(join(root, 'report.yaml'), 'utf8')).toContain('# by hand');
    const revisions = await store.revisions(id);
    expect(revisions.ok && revisions.revisions).toHaveLength(3);
  });

  it('needs consent to replace a file that no longer validates or was deleted', async () => {
    const root = folder();
    const { store, id, head } = await created(root);
    writeFileSync(join(root, 'report.yaml'), 'version: [half typed');
    const save = (overwriteExternal?: boolean) =>
      store.save({
        id,
        spec: spec('Mine'),
        baseRevision: head,
        actor: person,
        ...(overwriteExternal ? { overwriteExternal } : {}),
      });
    expect(await save()).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    expect(readFileSync(join(root, 'report.yaml'), 'utf8')).toBe('version: [half typed');
    const loaded = await store.load(id);
    expect(loaded.ok && loaded.document.revision.id).toBe(head);
    expect((await save(true)).ok).toBe(true);
    expect(titleIn(root, 'report.yaml')).toBe('Mine');
    expect(readdirSync(join(root, '.ak-docs/report.yaml/backup'))).toHaveLength(1);

    unlinkSync(join(root, 'report.yaml'));
    const revisions = await store.revisions(id);
    const latest = revisions.ok ? (revisions.revisions[0]?.id ?? '') : '';
    const gone = await store.save({
      id,
      spec: spec('Again'),
      baseRevision: latest,
      actor: person,
    });
    expect(gone).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    expect(existsSync(join(root, 'report.yaml'))).toBe(false);
  });
});

describe('crash recovery', () => {
  async function interrupted(root: string) {
    const { store, id, head } = await created(root);
    const before = readFileSync(join(root, 'report.yaml'), 'utf8');
    const saved = await store.save({ id, spec: spec('New'), baseRevision: head, actor: person });
    if (!saved.ok) throw new Error(saved.message);
    // The state a process killed between the revision and the file leaves.
    writeFileSync(join(root, 'report.yaml'), before);
    const { createHash } = await import('node:crypto');
    writeFileSync(
      join(root, '.ak-docs/report.yaml/pending.json'),
      JSON.stringify({
        revision: saved.document.revision.id,
        before: createHash('sha256').update(before).digest('hex'),
      }),
    );
    const stray = join(root, '.report.yaml.0123456789ab.tmp');
    writeFileSync(stray, 'half');
    const hourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(stray, hourAgo, hourAgo);
    return { id, revision: saved.document.revision.id };
  }

  it('finishes an interrupted save on the next open and removes temporary files', async () => {
    const root = folder();
    const { id, revision } = await interrupted(root);
    const loaded = await createFileDocumentStore({ root }).load(id);
    expect(loaded.ok && loaded.document.revision.id).toBe(revision);
    expect(titleIn(root, 'report.yaml')).toBe('New');
    expect(existsSync(join(root, '.ak-docs/report.yaml/pending.json'))).toBe(false);
    expect(existsSync(join(root, '.report.yaml.0123456789ab.tmp'))).toBe(false);
  });

  it('does not finish it over an edit made after the crash', async () => {
    const root = folder();
    const { id } = await interrupted(root);
    writeFileSync(join(root, 'report.yaml'), stringify(spec('Later by hand')));
    const loaded = await createFileDocumentStore({ root }).load(id);
    expect(loaded.ok && loaded.document.revision.actor.name).toBe('external edit');
    expect(titleIn(root, 'report.yaml')).toBe('Later by hand');
  });

  it('skips a damaged revision file without deleting it', async () => {
    const root = folder();
    const { store, id, head } = await created(root);
    const damaged = join(root, '.ak-docs/report.yaml/revisions/00000002-r-zzz.json');
    writeFileSync(damaged, '{"format":');
    const loaded = await store.load(id);
    expect(loaded.ok && loaded.document.revision.id).toBe(head);
    expect(existsSync(damaged)).toBe(true);
  });
});

describe('concurrency and locks', () => {
  it('lets exactly one of two sessions save on the same base', async () => {
    const root = folder();
    const { store, id, head } = await created(root);
    const other = createFileDocumentStore({ root });
    const results = await Promise.all([
      store.save({ id, spec: spec('A'), baseRevision: head, actor: person }),
      other.save({ id, spec: spec('B'), baseRevision: head, actor: person }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({ code: 'REVISION_CONFLICT' });
  });

  it('breaks the lock of a dead process and waits out a live one', async () => {
    const root = folder();
    const { id } = await created(root);
    const lock = join(root, '.ak-docs/lock');
    const child = spawn(process.execPath, ['-e', '']);
    await new Promise((done) => child.on('exit', done));
    writeFileSync(
      lock,
      JSON.stringify({ pid: child.pid, host: hostname(), at: Date.now(), token: 'x' }),
    );
    const store = createFileDocumentStore({ root, lock: { timeoutMs: 200 } });
    expect((await store.load(id)).ok).toBe(true);

    writeFileSync(
      lock,
      JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), token: 'x' }),
    );
    await expect(store.load(id)).rejects.toMatchObject({ code: 'LOCKED' });

    // A lock from another machine is abandoned by age.
    writeFileSync(lock, JSON.stringify({ pid: 1, host: 'elsewhere', at: 0, token: 'y' }));
    utimesSync(lock, new Date(0), new Date(0));
    expect((await store.load(id)).ok).toBe(true);
  });
});

describe('confinement and permissions', () => {
  it.each([
    '../out.yaml',
    '/etc/x.yaml',
    'a/../../out.yaml',
    '.hidden/x.yaml',
    'a\\b.yaml',
    'x.txt',
    'node_modules/x.yaml',
  ])('refuses the path %s', async (path) => {
    const store = createFileDocumentStore({ root: folder() });
    await expect(store.create({ path, spec: spec('x'), actor: person })).rejects.toBeInstanceOf(
      FileStoreError,
    );
  });

  it('refuses symlinked files and folders that leave the root', async () => {
    const root = folder();
    const outside = folder();
    writeFileSync(join(outside, 'secret.yaml'), stringify(spec('Secret')));
    symlinkSync(outside, join(root, 'link'));
    symlinkSync(join(outside, 'secret.yaml'), join(root, 'file.yaml'));
    const store = createFileDocumentStore({ root });
    expect(await store.list()).toEqual([]);
    await expect(
      store.create({ path: 'link/new.yaml', spec: spec('x'), actor: person }),
    ).rejects.toMatchObject({ code: 'PATH_NOT_ALLOWED' });
    await expect(
      store.create({ path: 'file.yaml', spec: spec('x'), actor: person }),
    ).rejects.toMatchObject({ code: 'PATH_NOT_ALLOWED' });
    expect(existsSync(join(outside, 'new.yaml'))).toBe(false);

    // A planted history link is not written through.
    mkdirSync(join(root, 'sub'));
    symlinkSync(outside, join(root, 'sub/.ak-docs'));
    await expect(
      store.create({ path: 'sub/a.yaml', spec: spec('x'), actor: person }),
    ).rejects.toMatchObject({ code: 'PATH_NOT_ALLOWED' });
    expect(readdirSync(outside)).toEqual(['secret.yaml']);
  });

  it('limits a session to the documents it opened', async () => {
    const root = folder();
    await created(root);
    writeFileSync(join(root, 'other.yaml'), stringify(spec('Other')));
    const scoped = createFileDocumentStore({ root, only: ['report.yaml'] });
    expect((await scoped.list()).map((item) => item.path)).toEqual(['report.yaml']);
    await expect(
      scoped.create({ path: 'new.yaml', spec: spec('x'), actor: person }),
    ).rejects.toMatchObject({ code: 'PATH_NOT_ALLOWED' });
  });

  // Root ignores file modes, so this needs an unprivileged user.
  it.skipIf(BY_MODE && process.getuid?.() === 0)(
    'reports a read-only folder and still reads it',
    async () => {
      const root = folder();
      const { store, id, head } = await created(root);
      if (BY_MODE) {
        chmodSync(join(root, '.ak-docs'), 0o555);
        chmodSync(root, 0o555);
      } else {
        const real = realpathSync(root);
        denied.folders = [real, join(real, '.ak-docs')];
      }
      try {
        expect((await store.load(id)).ok).toBe(true);
        await expect(
          store.save({ id, spec: spec('x'), baseRevision: head, actor: person }),
        ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      } finally {
        denied.folders = [];
        chmodSync(join(root, '.ak-docs'), 0o755);
      }
    },
  );

  it('refuses a missing root', () => {
    expect(() => createFileDocumentStore({ root: join(folder(), 'nope') })).toThrow(
      /cannot open the folder .*nope: it does not exist\. Create the folder/u,
    );
  });
});

describe('revision numbers', () => {
  it('numbers every saved revision, keeping the number of one it cannot read', async () => {
    const root = folder();
    const { store, id, head } = await created(root);
    const second = await store.save({ id, spec: spec('Two'), baseRevision: head, actor: person });
    if (!second.ok) throw new Error(second.message);
    const next = second.document.revision.id;
    const third = await store.save({ id, spec: spec('Three'), baseRevision: next, actor: person });
    if (!third.ok) throw new Error(third.message);
    writeFileSync(join(root, `.ak-docs/report.yaml/revisions/00000002-${next}.json`), '{');
    const numbers = await store.sequences('report.yaml');
    expect([...numbers]).toEqual([
      [head, 1],
      [next, 2],
      [third.document.revision.id, 3],
    ]);
    expect((await store.sequences(id)).size).toBe(3);
    expect((await store.sequences('doc-none')).size).toBe(0);
  });
});

describe('idempotent retries', () => {
  it('keeps the caller key and fingerprint with the revision they made', async () => {
    const root = folder();
    const { store, id, head } = await created(root);
    const idempotency = { key: 'retry-1', fingerprint: 'sha256:abc' };
    const saved = await store.save({
      id,
      spec: spec('Two'),
      baseRevision: head,
      actor: person,
      idempotency,
    });
    if (!saved.ok) throw new Error(saved.message);
    const later = createFileDocumentStore({ root });
    expect(await later.findIdempotent(id, 'retry-1')).toEqual({
      fingerprint: 'sha256:abc',
      revision: saved.document.revision,
      sequence: 2,
    });
    expect(await later.findIdempotent(id, 'other')).toBeUndefined();
    await expect(
      store.save({
        id,
        spec: spec('Three'),
        baseRevision: saved.document.revision.id,
        actor: person,
        idempotency: { key: 'k', fingerprint: 'x'.repeat(2000) },
      }),
    ).resolves.toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' });
  });
});

describe('an unreadable newest record', () => {
  it('records nothing by itself and recovers only when asked', async () => {
    const root = folder();
    const { store, id, head } = await created(root);
    const saved = await store.save({ id, spec: spec('Two'), baseRevision: head, actor: person });
    if (!saved.ok) throw new Error(saved.message);
    const lost = saved.document.revision.id;
    const revisions = join(root, '.ak-docs/report.yaml/revisions');
    writeFileSync(join(revisions, `00000002-${lost}.json`), '{');

    expect((await store.list())[0]?.status).toBe('damaged');
    expect(await store.load(id)).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' });
    expect(
      await store.save({ id, spec: spec('Three'), baseRevision: head, actor: person }),
    ).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' });
    expect(readdirSync(revisions)).toHaveLength(2);
    const earlier = await store.load(id, { revision: head });
    expect(earlier.ok).toBe(true);

    const recovered = await store.recoverHistory(id, { actor: person });
    if (!recovered.ok) throw new Error(recovered.message);
    expect(recovered.document.revision.parent).toBe(head);
    expect(recovered.document.spec).toMatchObject({ meta: { title: 'Two' } });
    expect(
      readFileSync(join(root, `.ak-docs/report.yaml/damaged/00000002-${lost}.json`), 'utf8'),
    ).toBe('{');
    expect([...(await store.sequences(id))]).toEqual([
      [head, 1],
      [lost, 2],
      [recovered.document.revision.id, 3],
    ]);
    expect((await store.load(id)).ok).toBe(true);
  });

  it('recovers a document whose only record is unreadable', async () => {
    const root = folder();
    const { store, head } = await created(root);
    const before = (await store.list())[0]?.id;
    writeFileSync(join(root, `.ak-docs/report.yaml/revisions/00000001-${head}.json`), '{');
    expect((await store.list())[0]).toMatchObject({ status: 'damaged', id: before });
    expect((await store.recoverHistory('report.yaml', { actor: person })).ok).toBe(true);
    expect((await store.list())[0]).toMatchObject({ status: 'clean' });
  });
});
