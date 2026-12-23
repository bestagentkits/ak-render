import { execFile } from 'node:child_process';
import type * as NodeFs from 'node:fs';
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { createFileDocumentStore } from '../../src/document/file-store.js';

/** Runs just before a rename, so a write can be refused or raced. */
const faults = vi.hoisted(() => ({
  onRename: undefined as undefined | ((to: string) => void),
}));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      faults.onRename?.(to);
      fs.renameSync(from, to);
    },
  };
});

const roots: string[] = [];
afterEach(() => {
  faults.onRename = undefined;
  for (const root of roots.splice(0)) {
    chmodSync(root, 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});

function folder(): string {
  // The store works on real paths, and macOS puts its temporary folder behind a link.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-docs-fault-')));
  roots.push(root);
  return root;
}

/**
 * How a parent sees a child that killed itself. Windows has no signals: the
 * process is terminated with exit code 1, and a crash would have said why.
 */
const KILLED =
  process.platform === 'win32' ? { code: 1, stdout: '', stderr: '' } : { signal: 'SIGKILL' };

// Windows ignores folder mode bits, so there the refusal is injected instead.
const BY_MODE = process.platform !== 'win32';

const person = { kind: 'person' } as const;
const spec = (title: string) => ({
  version: 1,
  meta: { title },
  blocks: [{ type: 'text', id: 'intro', text: 'Body' }],
});

async function created(root: string) {
  const store = createFileDocumentStore({ root });
  const saved = await store.create({ path: 'r.yaml', spec: spec('One'), actor: person });
  if (!saved.ok) throw new Error(saved.message);
  return { store, id: saved.document.id, head: saved.document.revision.id };
}

const head = (root: string, name = 'r.yaml') => readFileSync(join(root, name), 'utf8');
const history = (root: string) => readdirSync(join(root, '.ak-docs/r.yaml/revisions'));
const leftovers = (root: string) =>
  readdirSync(join(root, '.ak-docs/r.yaml')).filter((name) => name === 'pending.json');

const refuse = (code: string) => {
  throw Object.assign(new Error(`${code}: operation not permitted, rename '/secret/path'`), {
    code,
  });
};

describe('a save that is refused', () => {
  it('leaves head, history and file as they were, and is never applied later', async () => {
    const root = folder();
    const { store, id, head: first } = await created(root);
    const before = head(root);
    for (const code of ['EPERM', 'ENOSPC']) {
      faults.onRename = (to) => {
        if (to === join(root, 'r.yaml')) refuse(code);
      };
      const failure = await store
        .save({ id, spec: spec('Refused'), baseRevision: first, actor: person })
        .then(
          () => undefined,
          (error: Error) => error,
        );
      expect(failure?.message).toContain('r.yaml');
      expect(failure?.message).not.toContain(root);
      expect(failure?.message).not.toContain('/secret/path');
      faults.onRename = undefined;
      const loaded = await createFileDocumentStore({ root }).load(id);
      expect(loaded.ok && loaded.document.revision.id).toBe(first);
      expect(head(root)).toBe(before);
      expect(history(root)).toHaveLength(1);
      expect(leftovers(root)).toEqual([]);
    }
  });

  it('keeps no trace of a save that lost to an edit made while it ran', async () => {
    const root = folder();
    const { store, id, head: first } = await created(root);
    const outside =
      'version: 1\nmeta:\n  title: Outside\nblocks:\n  - type: text\n    id: intro\n    text: Body\n';
    faults.onRename = (to) => {
      if (!to.replaceAll('\\', '/').includes('/revisions/')) return;
      faults.onRename = undefined;
      writeFileSync(join(root, 'r.yaml'), outside);
    };
    const result = await store.save({
      id,
      spec: spec('Mine'),
      baseRevision: first,
      actor: person,
    });
    expect(result).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    expect(head(root)).toBe(outside);
    const listed = await store.revisions(id);
    expect(listed.ok && listed.revisions.map((meta) => meta.message)).toEqual([
      'edited outside AK Render',
      undefined,
    ]);
    expect(listed.ok && listed.revisions[0]?.parent).toBe(first);
  });
});

describe('separate processes', () => {
  let scratch = '';
  let script = '';
  beforeAll(async () => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ak-docs-child-')));
    script = join(scratch, 'save.mjs');
    await build({
      stdin: {
        resolveDir: join(process.cwd(), 'tests/unit'),
        loader: 'ts',
        contents: `
          import fs from 'node:fs';
          import { syncBuiltinESMExports } from 'node:module';
          import { join } from 'node:path';
          import { refuseEntries } from './read-only-folder.ts';
          import { createFileDocumentStore } from '../../src/document/file-store.ts';
          const [root, id, base, title, mode, denied] = process.argv.slice(2);
          if (denied === 'denied') {
            Object.assign(fs, refuseEntries({ ...fs }, () => [root, join(root, '.ak-docs')]));
            syncBuiltinESMExports();
          }
          if (mode === 'die') {
            const rename = fs.renameSync;
            fs.renameSync = (from, to) => {
              if (to.replaceAll('\\\\', '/').endsWith('/r.yaml')) process.kill(process.pid, 'SIGKILL');
              rename(from, to);
            };
            syncBuiltinESMExports();
          }
          const store = createFileDocumentStore({ root, lock: { staleMs: 500 } });
          const spec = { version: 1, meta: { title }, blocks: [{ type: 'text', id: 'intro', text: 'Body' }] };
          if (mode === 'die-moving') {
            const rename = fs.renameSync;
            fs.renameSync = (from, to) => {
              const at = to.replaceAll('\\\\', '/');
              if (at.endsWith('.ak-docs/r.yaml') || at.endsWith('.ak-docs/moved.yaml')) process.kill(process.pid, 'SIGKILL');
              rename(from, to);
            };
            syncBuiltinESMExports();
            await createFileDocumentStore({ root }).rename(id, 'sub/moved.yaml');
          }
          if (mode === 'read') {
            const loaded = await store.load(id);
            console.log(loaded.ok ? 'read' : loaded.code);
          }
          const result = await store
            .save({ id, spec, baseRevision: base, actor: { kind: 'person' }, idempotency: { key: title, fingerprint: 'f' } })
            .catch((error) => ({ ok: false, code: error.code }));
          console.log(result.ok ? 'saved' : result.code);
          process.exitCode = 0;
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
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  const run = (...args: string[]) => promisify(execFile)(process.execPath, [script, ...args]);

  it('finishes a save killed between the history and the file', async () => {
    const root = folder();
    const { id, head: first } = await created(root);
    await expect(run(root, id, first, 'Killed', 'die')).rejects.toMatchObject({
      ...KILLED,
    });
    expect(parse(head(root)).meta.title).toBe('One');
    expect(leftovers(root)).toEqual(['pending.json']);
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(root, '.ak-docs/lock'), old, old);
    const loaded = await createFileDocumentStore({ root }).load(id);
    expect(loaded.ok && loaded.document.revision.parent).toBe(first);
    expect(parse(head(root)).meta.title).toBe('Killed');
    expect(leftovers(root)).toEqual([]);
    const found = await createFileDocumentStore({ root }).findIdempotent(id, 'Killed');
    expect(found).toMatchObject({ fingerprint: 'f', sequence: 2 });
  });

  it('finishes a move killed between the file and its history', async () => {
    const root = folder();
    const { id, head: first } = await created(root);
    // An outside edit afterwards means content alone cannot reunite the two.
    await expect(run(root, id, first, 'x', 'die-moving')).rejects.toMatchObject({
      ...KILLED,
    });
    writeFileSync(
      join(root, 'sub/moved.yaml'),
      head(join(root, 'sub'), 'moved.yaml').replace('Body', 'New'),
    );
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(root, '.ak-docs/lock'), old, old);
    const listed = await createFileDocumentStore({ root }).list();
    expect(listed.map((info) => [info.path, info.id, info.status])).toEqual([
      ['sub/moved.yaml', id, 'changed'],
    ]);
  });

  it('shows a killed save as saved in the list and removes its leftovers', async () => {
    const root = folder();
    const { id, head: first } = await created(root);
    await expect(run(root, id, first, 'Killed', 'die')).rejects.toMatchObject({
      ...KILLED,
    });
    writeFileSync(join(root, '.ak-docs/r.yaml/.pending.json.0123456789ab.tmp'), '');
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(root, '.ak-docs/lock'), old, old);
    // Beside documents only an old temporary file is a leftover.
    for (const name of readdirSync(root).filter((item) => item.endsWith('.tmp'))) {
      utimesSync(join(root, name), old, old);
    }
    const listed = await createFileDocumentStore({ root }).list();
    expect(listed.map((info) => info.status)).toEqual(['clean']);
    expect(readdirSync(join(root, '.ak-docs/r.yaml')).sort()).toEqual(['id', 'revisions']);
    expect(readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  /** Run the writer against a folder it may read but not change. */
  async function refusedWrite(root: string, ...args: string[]) {
    if (!BY_MODE) {
      return promisify(execFile)(process.execPath, [script, root, ...args, 'denied']);
    }
    chmodSync(scratch, 0o755);
    chmodSync(root, 0o555);
    chmodSync(join(root, '.ak-docs'), 0o555);
    // The superuser ignores file modes, so ask as an unprivileged one.
    const as = process.getuid?.() === 0 ? { uid: 65_534, gid: 65_534 } : {};
    const result = await promisify(execFile)(process.execPath, [script, root, ...args], as);
    chmodSync(join(root, '.ak-docs'), 0o755);
    return result;
  }

  it('says permission denied, not conflict, where an outside edit cannot be recorded', async () => {
    const root = folder();
    const { id, head: first } = await created(root);
    writeFileSync(join(root, 'r.yaml'), head(root).replace('Body', 'Outside'));
    const result = await refusedWrite(root, id, first, 'R', 'save');
    expect(result.stdout.trim()).toBe('PERMISSION_DENIED');
  });

  it('reads a folder it may not write and refuses to save there', async () => {
    const root = folder();
    const { id, head: first } = await created(root);
    const before = head(root);
    const result = await refusedWrite(root, id, first, 'Refused', 'read');
    expect(result.stdout.split('\n').filter(Boolean)).toEqual(['read', 'PERMISSION_DENIED']);
    expect(head(root)).toBe(before);
    expect(history(root)).toHaveLength(1);
  });

  it('lets two processes take over an abandoned lock without both writing', async () => {
    for (const lock of [
      JSON.stringify({ pid: 2 ** 22 + 1, host: hostname(), at: 0, token: 'x' }),
      'null',
      '42',
      '{"host":1}',
    ]) {
      const root = folder();
      const { id, head: first } = await created(root);
      const file = join(root, '.ak-docs/lock');
      writeFileSync(file, lock);
      const old = new Date(Date.now() - 3_600_000);
      utimesSync(file, old, old);
      const results = await Promise.all([run(root, id, first, 'A'), run(root, id, first, 'B')]);
      expect(results.map((result) => result.stdout.trim()).sort()).toEqual([
        'REVISION_CONFLICT',
        'saved',
      ]);
      expect(history(root)).toHaveLength(2);
    }
  }, 30_000);
});
