/**
 * A seeded run of calls and outside file work on documents that often share
 * content, ids and names. After every step: a write by id reaches only the
 * file that id names, no record sits in another document's history, an id
 * changes file only for an unambiguous rename, a document that once had two
 * identical candidates stays where it was until its own file is back, an
 * exported copy that is gone holds no name, and every acknowledged revision is
 * still on disk. Calls come from fresh processes now and then.
 * `DOCUMENT_SEEDS=1-500` runs more seeds.
 */

import {
  copyFileSync,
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
import { afterAll, describe, expect, it } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-model-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;
const NAMES = ['a', 'b', 'c', 'notes'];
/** Names only outside work and exports use, so twins and copies have room. */
const SPARE = ['d', 'e', 'f'];
const BODIES = ['same', 'other'];
const STEPS = 30;

/** A few seeds for every run, among them ones that once found a defect. */
const FIXED = [1, 2, 3, 21, 28, 32, 105, 111, 113, 127];
const [first, last] = (process.env.DOCUMENT_SEEDS ?? '').split('-').map(Number);
const SEEDS =
  first === undefined || !last
    ? FIXED
    : Array.from({ length: last - first + 1 }, (_, index) => first + index);

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const spec = (body: string) => ({
  version: 1,
  meta: { title: 'Report' },
  blocks: [{ type: 'text', id: 'body', text: body }],
});
const yaml = (body: string) =>
  `version: 1\nmeta:\n  title: Report\nblocks:\n  - type: text\n    id: body\n    text: ${body}\n`;

/** Every file under `directory`, by path from it. */
function files(directory: string, prefix = ''): Map<string, string> {
  const found = new Map<string, string>();
  for (const entry of readdirSync(join(directory, prefix), { withFileTypes: true })) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      for (const [name, text] of files(directory, path)) found.set(name, text);
    } else found.set(path, readFileSync(join(directory, path), 'utf8'));
  }
  return found;
}

const documents = (root: string) =>
  new Map([...files(root)].filter(([path]) => !path.startsWith('.ak-docs/')));
const records = (root: string) =>
  [...files(root)]
    .filter(([path]) => /\/\d{8}-r-[a-z0-9]+\.json/u.test(path))
    .map(([path, text]) => ({
      folder: path.slice(0, path.indexOf('/revisions/')),
      ...JSON.parse(text),
    }));

/** Whether the history beside `path` is one of exports only. */
const exportsOnly = (root: string, path: string) => {
  const held = records(root).filter((record) => record.folder === `.ak-docs/${path}`);
  return held.length > 0 && held.every((record) => record.meta.message === 'exported copy');
};

async function play(seed: number) {
  const root = join(scratch, `seed-${seed}`);
  mkdirSync(root);
  const next = random(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T;
  const started = () => ({
    workspace: createDocumentWorkspace({ root, actor: { kind: 'agent' as const } }),
    store: createFileDocumentStore({ root }),
  });
  let session = started();
  const run = (args: Record<string, unknown>): Promise<Reply> => session.workspace.run(args);
  /** Ids that had two candidates, each to the path it must stay at. */
  const frozen = new Map<string, string>();
  const acknowledged = new Set<string>();
  const paths = new Map<string, string>();
  const trail: string[] = [];
  let edits = 0;

  const listed = async () => (await run({ action: 'list', limit: 100 })).documents as Reply[];
  const bodyOf = async (id: string) => {
    const loaded = await session.store.load(id);
    return loaded.ok ? JSON.stringify(loaded.document.spec) : undefined;
  };

  /** Check what is on disk and what `list` says after one step. */
  async function check() {
    const known = (await listed()).filter((item) => item.headRevision > 0);
    for (const item of known) {
      const before = paths.get(item.documentId);
      if (before === undefined || before === item.path) continue;
      // A rename was followed: nobody else may have been a candidate.
      const body = await bodyOf(item.documentId);
      for (const other of known) {
        if (other.documentId === item.documentId) continue;
        const gone = other.status === 'missing' && !exportsOnly(root, other.path);
        const rival = gone || !paths.has(other.documentId);
        if (rival) expect(await bodyOf(other.documentId), 'an ambiguous follow').not.toBe(body);
      }
    }
    for (const item of known) paths.set(item.documentId, item.path);
    for (const [id, path] of frozen) {
      if (existsSync(join(root, path))) frozen.delete(id);
      else expect(paths.get(id), `${id} stays at ${path}`).toBe(path);
      const item = known.find((entry) => entry.documentId === id);
      if (frozen.has(id)) expect([item?.path, item?.status]).toEqual([path, 'missing']);
    }
    const all = records(root);
    const owners = new Map<string, Set<string>>();
    for (const record of all) {
      const set = owners.get(record.folder) ?? new Set<string>();
      owners.set(record.folder, set.add(record.meta.documentId));
    }
    for (const [folder, set] of owners) expect([...set], `history ${folder}`).toHaveLength(1);
    const ids = [...owners.values()].flatMap((set) => [...set]);
    expect(new Set(ids).size, 'one history per id').toBe(ids.length);
    const revisions = new Set(all.map((record) => record.meta.id));
    for (const id of acknowledged) expect(revisions, `revision ${id} is kept`).toContain(id);
  }

  async function write(args: Record<string, unknown>, target: Reply) {
    const before = documents(root);
    const answer = await run(args);
    const after = documents(root);
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      if (path !== target.path) expect(after.get(path), `${path} untouched`).toBe(before.get(path));
    }
    if (answer.ok) acknowledged.add(answer.revision.id);
  }

  /** One change made without the tool; returns what was done. */
  function outside(): string {
    const present = [...documents(root).keys()];
    const free = NAMES.map((name) => `${name}.yaml`).filter((path) => !present.includes(path));
    const kind = pick(['delete', 'rename', 'copy', 'swap', 'hand', 'hand']);
    const from = present.length > 0 ? pick(present) : undefined;
    if (from !== undefined && kind === 'delete') {
      rmSync(join(root, from));
      return `delete ${from}`;
    }
    if (from !== undefined && free.length > 0 && (kind === 'rename' || kind === 'copy')) {
      const to = pick(free);
      (kind === 'rename' ? renameSync : copyFileSync)(join(root, from), join(root, to));
      return `${kind} ${from} ${to}`;
    }
    if (from !== undefined && kind === 'swap' && present.length > 1) {
      const other = pick(present.filter((path) => path !== from));
      const held = readFileSync(join(root, from), 'utf8');
      writeFileSync(join(root, from), readFileSync(join(root, other), 'utf8'));
      writeFileSync(join(root, other), held);
      return `swap ${from} ${other}`;
    }
    const to = `${pick(NAMES)}.yaml`;
    const body = pick([...BODIES, 'broken']);
    writeFileSync(
      join(root, to),
      body === 'broken' ? 'version: 1\nblocks:\n  - type: nope\n' : yaml(body),
    );
    return `hand ${to} ${body}`;
  }

  /** Names with neither a file nor a history. */
  const unused = () =>
    [...NAMES, ...SPARE]
      .map((name) => `${name}.yaml`)
      .filter((path) => !existsSync(join(root, path)) && !existsSync(join(root, '.ak-docs', path)));

  /** A document deleted, and two files holding exactly what it did. */
  async function twins() {
    const items = (await listed()).filter((item) => item.status === 'clean' && item.headRevision);
    const free = unused();
    if (items.length === 0 || free.length < 2) return;
    const target = pick(items);
    const held = readFileSync(join(root, target.path), 'utf8');
    rmSync(join(root, target.path));
    for (const path of free.slice(0, 2)) writeFileSync(join(root, path), held);
    trail.push(`twins of ${target.path}: ${free.slice(0, 2).join(' ')}`);
    await listed();
    frozen.set(target.documentId, target.path);
  }

  /** An export, or what may happen to the name of one that is gone. */
  async function copies() {
    const items = (await listed()).filter((item) => item.headRevision > 0);
    const present = [...documents(root).keys()];
    const spent = [...NAMES, ...SPARE]
      .map((name) => `${name}.yaml`)
      .filter((path) => exportsOnly(root, path));
    const copy = spent.length > 0 ? pick(spent) : undefined;
    if (copy === undefined || next() < 0.4) {
      const free = unused();
      if (items.length === 0 || free.length === 0) return;
      const [target, out] = [pick(items), pick(free)];
      const answer = await run({ action: 'export', documentId: target.documentId, out });
      trail.push(`export ${target.path} ${out} ${answer.ok}`);
      return;
    }
    if (existsSync(join(root, copy))) {
      rmSync(join(root, copy));
      trail.push(`delete copy ${copy}`);
      if (next() < 0.5) await listed();
      return;
    }
    const kind = pick(['move', 'create']);
    const from = present.length > 0 ? pick(present) : undefined;
    if (kind === 'move' && from !== undefined) {
      renameSync(join(root, from), join(root, copy));
      trail.push(`rename ${from} onto copy ${copy}`);
      return;
    }
    trail.push(`create at spent ${copy}`);
    const saved = await session.store.create({
      path: copy,
      spec: spec(pick(BODIES)),
      actor: { kind: 'person' },
    });
    expect(saved.ok, 'a spent name is free').toBe(true);
    if (saved.ok) acknowledged.add(saved.document.revision.id);
  }

  async function step() {
    const kind = pick([
      'create',
      'create',
      'path',
      'patch',
      'patch',
      'patch',
      'undo',
      'outside',
      'twins',
      'copies',
      'copies',
      'restart',
    ]);
    if (kind === 'restart') {
      session = started();
      trail.push('restart');
    } else if (kind === 'twins') {
      await twins();
    } else if (kind === 'copies') {
      await copies();
    } else if (kind === 'outside') {
      // Several changes can happen before anything looks.
      for (let n = Math.floor(next() * 3); n >= 0; n -= 1) trail.push(outside());
    } else if (kind === 'create') {
      const id = pick(NAMES);
      const body = pick(BODIES);
      trail.push(`create ${id} ${body}`);
      const before = documents(root);
      const answer = await run({ action: 'create', documentId: id, spec: spec(body) });
      const after = documents(root);
      for (const [path, text] of before) expect(after.get(path), `${path} untouched`).toBe(text);
      if (answer.ok) {
        acknowledged.add(answer.revision.id);
        expect((await listed()).filter((item) => item.documentId === id)).toHaveLength(1);
      }
    } else if (kind === 'path') {
      const path = `${pick(NAMES)}.yaml`;
      const body = pick(BODIES);
      trail.push(`create at ${path} ${body}`);
      const saved = await session.store
        .create({ path, spec: spec(body), actor: { kind: 'person' } })
        .catch((error: { code?: string }) => {
          expect(error.code).toBe('ALREADY_EXISTS');
          return undefined;
        });
      if (saved?.ok) acknowledged.add(saved.document.revision.id);
    } else {
      const items = (await listed()).filter((item) => item.headRevision > 0);
      if (items.length === 0) return;
      const target = pick(items);
      const got = await run({ action: 'get', documentId: target.documentId });
      if (!got.ok) return;
      const base = { documentId: target.documentId, baseRevision: got.document.headRevision };
      edits += 1;
      const value = next() < 0.5 ? pick(BODIES) : `edit-${edits}`;
      trail.push(`${kind} ${target.documentId} (${target.path}) ${value}`);
      const ops = [{ op: 'replace', path: '/blocks/@body/text', value }];
      await write(
        kind === 'undo'
          ? { action: 'undo', ...base, confirm: true }
          : { action: 'patch', ...base, ops },
        target,
      );
    }
    await check();
  }

  for (let index = 0; index < STEPS; index += 1) {
    try {
      await step();
    } catch (error) {
      const why = (error as Error).message;
      throw new Error(`seed ${seed}, step ${index}:\n${trail.join('\n')}\n${why}`);
    }
  }
  rmSync(root, { recursive: true, force: true });
}

describe('documents that share content, ids and names', { timeout: 600_000 }, () => {
  it.each(SEEDS)('seed %i keeps every id on its own document', async (seed) => {
    await play(seed);
  });
});
