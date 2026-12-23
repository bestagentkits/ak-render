/**
 * A history that fails while the folder is scanned, or a repair that cannot be
 * made, costs at most that one document: no id ever resolves to another one
 * and no write changes another one's file or history.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import type * as NodeFs from 'node:fs';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';

/** Called before each filesystem call with the paths it names. */
const faults = vi.hoisted(() => ({
  on: undefined as undefined | ((name: string, paths: string[]) => void),
}));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  const names = [
    'closeSync',
    'fchmodSync',
    'fsyncSync',
    'lstatSync',
    'mkdirSync',
    'openSync',
    'readdirSync',
    'readFileSync',
    'realpathSync',
    'renameSync',
    'rmSync',
    'statSync',
    'unlinkSync',
    'writeFileSync',
  ] as const;
  const wrapped = Object.fromEntries(
    names.map((name) => [
      name,
      (...args: unknown[]) => {
        faults.on?.(
          name,
          args.slice(0, name === 'renameSync' ? 2 : 1).filter((arg) => typeof arg === 'string'),
        );
        return (fs[name] as (...all: unknown[]) => unknown)(...args);
      },
    ]),
  );
  return { ...fs, ...wrapped };
});

// The store works on real paths, and macOS puts its temporary folder behind a link.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ak-render-scan-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  faults.on = undefined;
});

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;
const IDS = ['a', 'b', 'c'] as const;
type Id = (typeof IDS)[number];

let count = 0;
const folder = () => {
  count += 1;
  const root = join(scratch, `case-${count}`);
  mkdirSync(root);
  return root;
};
const run = async (root: string, args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(args);
const retext = (root: string, documentId: string, baseRevision: number, value: string) =>
  run(root, {
    action: 'patch',
    documentId,
    baseRevision,
    ops: [{ op: 'replace', path: '/blocks/@body/text', value }],
  });

/** Three documents, each at its second revision. */
async function three(): Promise<string> {
  const root = folder();
  for (const id of IDS) {
    const spec = {
      version: 1,
      meta: { title: id },
      blocks: [{ type: 'text', id: 'body', text: id }],
    };
    expect(await run(root, { action: 'create', documentId: id, spec })).toMatchObject({ ok: true });
    expect(await retext(root, id, 1, `${id} again`)).toMatchObject({ ok: true });
  }
  return root;
}

const history = (root: string, id: string) => join(root, '.ak-docs', `${id}.yaml`);
const oldest = (root: string, id: string) => {
  const revisions = join(history(root, id), 'revisions');
  return join(revisions, readdirSync(revisions).sort()[0] as string);
};

/** Every visible document and every record, by where it lies or what it is called. */
function contents(root: string) {
  const documents = new Map<string, string>();
  const records = new Map<string, string>();
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/^\d{8}-r-/u.test(entry.name)) {
        const { size } = statSync(path);
        records.set(entry.name, size > 100_000 ? `${size} bytes` : readFileSync(path, 'utf8'));
      } else if (entry.name.endsWith('.yaml')) {
        documents.set(relative(root, path), readFileSync(path, 'utf8'));
      }
    }
  };
  visit(root);
  return { documents, records };
}

/** Patch `id`; whatever the answer, nothing of another document may change. */
async function patchOwn(root: string, id: Id, value: string): Promise<Reply | undefined> {
  const faulted = faults.on;
  faults.on = undefined;
  const before = contents(root);
  faults.on = faulted;
  const got = await run(root, { action: 'get', documentId: id }).catch(() => undefined);
  if (got?.ok) expect(got.document.title).toBe(id);
  const answer = await retext(root, id, got?.ok ? got.document.headRevision : 2, value).catch(
    () => undefined,
  );
  faults.on = undefined;
  const after = contents(root);
  for (const [path, text] of after.documents) {
    if (before.documents.get(path) === text) continue;
    // A file moved by hand or by a repair keeps its text.
    if ([...before.documents.values()].includes(text)) continue;
    expect(text).toContain(`title: ${id}`);
  }
  for (const [name, text] of before.records) expect(after.records.get(name)).toBe(text);
  for (const [name, text] of after.records) {
    if (!before.records.has(name)) expect(JSON.parse(text).meta.documentId).toBe(id);
  }
  faults.on = faulted;
  return answer;
}

async function expectEachOwn(root: string) {
  const listed = await run(root, { action: 'list' });
  expect(listed.ok).toBe(true);
  for (const id of IDS) {
    expect(await run(root, { action: 'get', documentId: id })).toMatchObject({
      ok: true,
      document: { documentId: id, title: id },
    });
  }
  return listed.documents as Reply[];
}

const POSITIONS: Id[][] = [['a'], ['b'], ['c'], ['a', 'b'], ['b', 'c'], ['a', 'c']];
const slashed = (path: string) => path.replaceAll('\\', '/');
const failure = (code: string) => Object.assign(new Error(`${code}: injected`), { code });

describe('a history whose id file is gone and whose older record is too large', () => {
  it.each(POSITIONS)('%s: every id stays with its own document', async (...failing) => {
    const root = await three();
    for (const id of failing) {
      rmSync(join(history(root, id), 'id'));
      writeFileSync(oldest(root, id), 'x'.repeat(33 * 1024 * 1024));
    }
    const listed = await expectEachOwn(root);
    expect(listed.map((item) => [item.documentId, item.status])).toEqual([
      ['a', 'clean'],
      ['b', 'clean'],
      ['c', 'clean'],
    ]);
    for (const id of [...IDS].reverse()) {
      expect(await patchOwn(root, id, `${id} third`)).toMatchObject({ ok: true });
    }
    await expectEachOwn(root);
  });
});

describe('a history whose wrong id file cannot be set aside', () => {
  it.each(POSITIONS)('%s: every id stays with its own document', async (...failing) => {
    const root = await three();
    for (const id of failing) writeFileSync(join(history(root, id), 'id'), 'null\n');
    const refuse = (name: string, paths: string[]) => {
      if (name === 'renameSync' && slashed(paths[1] ?? '').includes('/damaged/')) {
        refused += 1;
        throw failure('EACCES');
      }
    };
    let refused = 0;
    faults.on = refuse;
    await expectEachOwn(root);
    for (const id of [...IDS].reverse()) {
      expect(await patchOwn(root, id, `${id} third`)).toMatchObject({ ok: true });
    }
    await expectEachOwn(root);
    expect(refused).toBeGreaterThan(0);
    faults.on = undefined;
    // Nothing was lost, and the repair is made once it can be.
    await expectEachOwn(root);
    for (const id of IDS) {
      expect(readFileSync(join(history(root, id), 'id'), 'utf8')).toBe(`${id}\n`);
    }
  });
});

describe('every filesystem call a scan can reach, failing', () => {
  let template = '';
  let calls: string[] = [];
  const key = (root: string, name: string, paths: string[]) =>
    `${name} ${slashed(relative(root, paths[0] ?? '')).replace(/\.[0-9a-f]{12}\.tmp$/u, '.tmp')}`;

  /** A folder with every repair a scan makes still to do. */
  beforeAll(async () => {
    template = await three();
    writeFileSync(join(history(template, 'a'), 'id'), 'null\n');
    writeFileSync(join(history(template, 'b'), 'pending.json'), 'not a note');
    writeFileSync(join(history(template, 'b'), '.id.0123456789ab.tmp'), 'left behind');
    writeFileSync(join(template, '.ak-docs', 'move.json'), 'not a journal');
    mkdirSync(join(history(template, 'e'), 'revisions'), { recursive: true });
    writeFileSync(join(history(template, 'e'), 'pending.json'), 'not a note');
    renameSync(join(template, 'c.yaml'), join(template, 'moved.yaml'));

    const root = copy();
    const seen = new Set<string>();
    faults.on = (name, paths) => {
      if (paths.length > 0) seen.add(key(root, name, paths));
    };
    await run(root, { action: 'list' });
    for (const id of IDS) await run(root, { action: 'get', documentId: id });
    faults.on = undefined;
    // The lock is not part of a scan, and a held one only makes the next call wait.
    calls = [...seen].filter((call) => !/ \.ak-docs\/lock|\.guard$/u.test(call)).sort();
  });

  const copy = () => {
    const root = folder();
    if (template !== '') cpSync(template, root, { recursive: true });
    return root;
  };

  it.each(['EACCES', 'EPERM', 'EBUSY', 'EROFS'])(
    'with %s never crosses documents',
    async (code) => {
      expect(calls.length).toBeGreaterThan(40);
      for (const call of calls) {
        const root = copy();
        faults.on = (name, paths) => {
          if (paths.length > 0 && key(root, name, paths) === call) throw failure(code);
        };
        try {
          await run(root, { action: 'list' }).then(
            (listed) => {
              for (const item of listed.documents ?? []) {
                if (IDS.includes(item.documentId) && item.status !== 'unreadable') {
                  expect(item.title).toBe(item.documentId);
                }
              }
            },
            () => undefined,
          );
          for (const id of IDS) await patchOwn(root, id, `${id} under ${code}`);
          faults.on = undefined;
          // Whatever could not be repaired is repaired now.
          await expectEachOwn(root);
        } catch (error) {
          throw new Error(`${code} on ${call}: ${(error as Error).message}`);
        }
        rmSync(root, { recursive: true, force: true });
      }
    },
    // Windows needs about 1.7 s for each of the hundred calls.
    420_000,
  );
});

describe("the lock's own calls, failing during a write", () => {
  const LOCK = /\/\.ak-docs\/lock(\.[^/]*)?$/u;
  const { pid: gone } = spawnSync(process.execPath, ['-e', '']);

  it.each(['EACCES', 'EPERM', 'EBUSY', 'EROFS'])(
    'with %s leaves the next writer free to write',
    async (code) => {
      const template = await three();
      // A dead holder's lock, so that waiting and breaking are reached too.
      writeFileSync(
        join(template, '.ak-docs', 'lock'),
        JSON.stringify({ pid: gone, host: hostname(), at: 0, token: 'gone' }),
      );
      const copy = () => {
        const root = folder();
        cpSync(template, root, { recursive: true });
        return root;
      };
      const calls = new Set<string>();
      const on = (seen: (call: string) => void) => (name: string, paths: string[]) => {
        const path = slashed(paths[0] ?? '');
        if (LOCK.test(path)) seen(`${name} ${path.endsWith('/lock') ? 'lock' : 'beside it'}`);
      };
      faults.on = on((call) => calls.add(call));
      expect(await patchOwn(copy(), 'a', 'first')).toMatchObject({ ok: true });
      expect([...calls]).toEqual(
        expect.arrayContaining([
          'writeFileSync lock',
          'statSync lock',
          'readFileSync lock',
          'unlinkSync lock',
          'writeFileSync beside it',
          'rmSync beside it',
        ]),
      );
      for (const call of calls) {
        const root = copy();
        // The lock file is refused for longer than a release retries. A ticket or
        // guard that stays is waited out instead, seconds at a time, so once.
        const times = call.endsWith(' lock') ? 8 : 1;
        let left = times;
        faults.on = on((made) => {
          if (made !== call || left === 0) return;
          left -= 1;
          throw failure(code);
        });
        await patchOwn(root, 'a', 'under it').catch(() => undefined);
        expect(left, `${code} on ${call}`).toBeLessThan(times);
        faults.on = undefined;
        expect(await patchOwn(root, 'b', 'next'), `${code} on ${call}`).toMatchObject({ ok: true });
      }
    },
    60_000,
  );
});

describe('a write to a history that does not name the id', () => {
  it('is refused', async () => {
    const root = await three();
    // No record reads, so only the id file speaks; it then says something else.
    const revisions = join(history(root, 'a'), 'revisions');
    for (const name of readdirSync(revisions)) writeFileSync(join(revisions, name), 'broken');
    let reads = 0;
    faults.on = (name, paths) => {
      if (name !== 'readFileSync' || paths[0] !== join(history(root, 'a'), 'id')) return;
      reads += 1;
      if (reads === 2) writeFileSync(paths[0], 'other\n');
    };
    const before = readFileSync(join(root, 'a.yaml'), 'utf8');
    const result = await createFileDocumentStore({ root }).recoverHistory('a', {
      actor: { kind: 'agent' },
    });
    expect(result).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' });
    expect(result.ok ? '' : result.message).toContain('does not name');
    expect(readFileSync(join(root, 'a.yaml'), 'utf8')).toBe(before);
    expect(readdirSync(revisions)).toHaveLength(2);
    // Synchronous writes stalled this past 5 s on a loaded Windows runner.
  }, 30_000);
});

describe('an interrupted save that cannot be finished yet', () => {
  it('is read as saved, fails a write, and is finished later', async () => {
    const root = await three();
    const file = join(root, 'a.yaml');
    const saved = readFileSync(file, 'utf8');
    const replaced = saved.replace('a again', 'a');
    const newest = readdirSync(join(history(root, 'a'), 'revisions'))
      .sort()
      .at(-1) as string;
    writeFileSync(file, replaced);
    writeFileSync(
      join(history(root, 'a'), 'pending.json'),
      JSON.stringify({
        revision: newest.slice(9, -'.json'.length),
        before: createHash('sha256').update(replaced).digest('hex'),
      }),
    );
    faults.on = (name, paths) => {
      if (name === 'renameSync' && paths[1] === file) throw failure('EACCES');
    };
    expect(await run(root, { action: 'get', documentId: 'a' })).toMatchObject({
      ok: true,
      document: { headRevision: 2 },
    });
    const store = createFileDocumentStore({ root });
    const head = await store.load('a');
    const write = store.save({
      id: 'a',
      spec: head.ok ? head.document.spec : {},
      baseRevision: head.ok ? head.document.revision.id : null,
      actor: { kind: 'agent' },
    });
    await expect(write).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(readFileSync(file, 'utf8')).toBe(replaced);
    faults.on = undefined;
    expect(await run(root, { action: 'get', documentId: 'a' })).toMatchObject({
      document: { headRevision: 2 },
    });
    expect(readFileSync(file, 'utf8')).toContain('a again');
  });
});
