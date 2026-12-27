/**
 * What the agent commands keep between calls: grants, proposals and the
 * answers of writes. It lives under the person's home, never beside the
 * designs, so a folder of designs cannot bring a grant with it.
 */
import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { withLock } from '../../document/file-store-fs.js';
import { stableHash } from '../../hash.js';

export type StateKind = 'grants' | 'tasks' | 'proposals' | 'keys';

/** Old proposals and keys are dropped, oldest first. Ordinary and task grants persist. */
const KEPT = 200;
const ID = /^[a-z0-9-]{1,80}$/u;

export interface AgentState {
  get<T>(kind: StateKind, id: string): T | undefined;
  set(kind: StateKind, id: string, value: unknown): void;
  delete(kind: StateKind, id: string): boolean;
  list<T>(kind: StateKind): T[];
  /**
   * Run `task` while no other call of this home holds the lock of `name`, in
   * this process or another. Fails with code `LOCKED` if the wait is too long.
   */
  exclusive<T>(name: string, task: () => T): Promise<T>;
}

/** A lock left by a process of another machine is abandoned after this. */
const STALE_MS = 30_000;
const WAIT_MS = 10_000;

/**
 * A write of a design file by a person: one at a time with the agent's writes
 * of it. Where no lock can be made the write is still made, as it was before
 * there was one; only a lock that another holds for too long stops it.
 */
export async function inTurn<T>(state: AgentState, path: string, task: () => T): Promise<T> {
  let started = false;
  try {
    return await state.exclusive(path, () => {
      started = true;
      return task();
    });
  } catch (error) {
    if (started || (error as { code?: unknown }).code === 'LOCKED') throw error;
    return task();
  }
}

/** The file a path leads to, so that a link to it takes the same lock. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** A state id made from any text. */
export const keyId = (text: string): string =>
  stableHash(text)
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, '');

export function createAgentState(home: string): AgentState {
  const root = join(home, '.local', 'state', 'ak-render', 'canvas-agent');
  const path = (kind: StateKind, id: string): string | undefined =>
    ID.test(id) ? join(root, kind, `${id}.json`) : undefined;
  const ids = (kind: StateKind): string[] => {
    try {
      return readdirSync(join(root, kind))
        .filter((name) => name.endsWith('.json'))
        .map((name) => name.slice(0, -5))
        .sort();
    } catch {
      return [];
    }
  };
  const get = <T>(kind: StateKind, id: string): T | undefined => {
    const file = path(kind, id);
    if (file === undefined) return undefined;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T;
    } catch {
      // Missing or unreadable: nothing is granted or remembered.
      return undefined;
    }
  };
  const prune = (kind: StateKind) => {
    if (kind === 'grants' || kind === 'tasks') return;
    const all = ids(kind);
    if (all.length <= KEPT) return;
    const age = (id: string) =>
      statSync(path(kind, id) as string, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const oldest = all.map((id) => [id, age(id)] as const).sort((a, b) => a[1] - b[1]);
    for (const [id] of oldest.slice(0, all.length - KEPT))
      rmSync(path(kind, id) as string, { force: true });
  };
  return {
    get,
    exclusive(name, task) {
      const folder = join(root, 'locks');
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const file = join(folder, `${keyId(real(name))}.lock`);
      return withLock(file, { staleMs: STALE_MS, timeoutMs: WAIT_MS, label: 'canvas' }, task);
    },
    set(kind, id, value) {
      const file = path(kind, id);
      if (file === undefined) throw new Error(`not a state id: ${id}`);
      mkdirSync(join(root, kind), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      try {
        renameSync(temporary, file);
      } finally {
        rmSync(temporary, { force: true });
      }
      prune(kind);
    },
    delete(kind, id) {
      const file = path(kind, id);
      if (file === undefined || get(kind, id) === undefined) return false;
      rmSync(file, { force: true });
      return true;
    },
    list: <T>(kind: StateKind) =>
      ids(kind).flatMap((id) => {
        const value = get<T>(kind, id);
        return value === undefined ? [] : [value];
      }),
  };
}
