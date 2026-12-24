/**
 * A document object evicted while it waits for anything: its own storage, the
 * body bucket or an owner index. Whatever the point, only what the alarm does
 * afterwards may be needed to leave the owner listings and quota right.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  call,
  clock,
  create,
  join,
  later,
  resetWorld,
  setup,
  world as shared,
  spec,
  transfer,
  WORKSPACE,
} from './support/cloud-document-world.js';

afterEach(() => {
  vi.unstubAllGlobals();
  resetWorld();
});

type World = ReturnType<typeof setup>;

/** Fails one await of one document object for good: nothing after it happens. */
interface Fault {
  /** Calls of the object so far. */
  calls: number;
  /** The call never to be answered, counted from 1. */
  at: number;
  /** Whether that call takes effect before its answer is lost. */
  applied: boolean;
  armed: boolean;
  tripped?: string;
  reached: () => void;
}

const forever = () => new Promise<never>(() => {});

function step<T>(fault: Fault, name: string, run: () => Promise<T>): Promise<T> {
  if (!fault.armed) return run();
  // A dead instance does nothing more.
  if (fault.tripped !== undefined) return forever();
  fault.calls += 1;
  if (fault.calls !== fault.at) return run();
  fault.tripped = name;
  const done = fault.applied ? run() : Promise.resolve();
  return done.then(() => {
    fault.reached();
    return forever();
  });
}

/** Route every await a document object makes through `fault`. */
function instrument({ documents, owners, bodies }: World, fault: Fault): { depth: number } {
  const inObject = { depth: 0 };
  const wrap = <T extends object>(target: T, label: string, methods: (keyof T)[]) => {
    for (const method of methods) {
      const real = (target[method] as (...args: unknown[]) => Promise<unknown>).bind(target);
      target[method] = ((...args: unknown[]) =>
        inObject.depth === 0
          ? real(...args)
          : step(fault, `${label}.${String(method)}`, () => real(...args))) as T[keyof T];
    }
  };
  wrap(bodies, 'bucket', ['get', 'head', 'put', 'delete', 'list']);
  const index = owners.get.bind(owners);
  owners.get = (id) => {
    const stub = index(id);
    return {
      fetch: (request) =>
        inObject.depth === 0
          ? stub.fetch(request)
          : step(fault, `index${new URL(request.url).pathname}`, () => stub.fetch(request)),
    };
  };
  const wrapped = new WeakSet<object>();
  const open = documents.get.bind(documents);
  documents.get = (id) => {
    const stub = open(id);
    const storage = documents.objects.get(id.toString())?.storage;
    if (storage !== undefined && !wrapped.has(storage)) {
      wrapped.add(storage);
      wrap(storage, 'storage', ['get', 'put', 'delete', 'getAlarm', 'setAlarm']);
    }
    return {
      fetch: async (request) => {
        inObject.depth += 1;
        try {
          return await stub.fetch(request);
        } finally {
          if (fault.tripped === undefined) inObject.depth -= 1;
        }
      },
    };
  };
  return inObject;
}

/** Let every alarm that is due run, over more than the retry and reservation times. */
async function drain({ documents }: World): Promise<void> {
  for (let round = 0; round < 6; round += 1) {
    later(3 * 60_000);
    for (const [name, { storage }] of documents.objects) {
      if (storage.alarm !== undefined && storage.alarm <= clock.now.getTime()) {
        await documents.fire(name);
      }
    }
  }
}

interface Listed {
  documentId: string;
  storedBytes: number;
  deletedAt?: string;
  pendingSince?: number;
}

const byteLength = (value: string | ArrayBuffer) =>
  typeof value === 'string' ? new TextEncoder().encode(value).byteLength : value.byteLength;

/** The committed documents, the listings, the quota and the bucket agree. */
function consistent({ documents, owners, bodies }: World, where: string): void {
  for (const [id, { storage }] of documents.objects) {
    const meta = storage.data.get('meta') as
      | { ownerIndex: string; storedBytes: number; deletedAt?: string }
      | undefined;
    const held = [...bodies.objects]
      .filter(([key]) => key.startsWith(`doc/${id}/`))
      .reduce((sum, [, entry]) => sum + byteLength(entry.value), 0);
    expect(held, `${where}: bytes in the bucket`).toBe(meta?.storedBytes ?? 0);
    expect(storage.data.has('index-pending'), `${where}: index work left`).toBe(false);
    for (const [name, index] of owners.objects) {
      const listed = (index.storage.data.get('index') as { documents: Record<string, Listed> })
        ?.documents[id];
      // A reservation nothing committed stops counting when it expires.
      const expired =
        listed?.pendingSince !== undefined && clock.now.getTime() - listed.pendingSince > 600_000;
      if (meta?.ownerIndex === name) {
        expect(listed, `${where}: listed by its owner`).toMatchObject({
          storedBytes: meta.storedBytes,
          ...(meta.deletedAt === undefined ? {} : { deletedAt: meta.deletedAt }),
        });
        expect(listed?.pendingSince, `${where}: shown in the listing`).toBeUndefined();
        expect(listed?.deletedAt, where).toBe(meta.deletedAt);
      } else if (!expired) {
        expect(listed, `${where}: listed nowhere else`).toBeUndefined();
      }
    }
    if (meta?.deletedAt !== undefined) {
      expect(storage.alarm, `${where}: purge armed`).toBeDefined();
    }
  }
}

/** A deleted document goes at the end of its window, and its quota with it. */
async function purged(world: World, where: string): Promise<void> {
  const deleted = [...world.documents.objects].filter(
    ([, entry]) => (entry.storage.data.get('meta') as { deletedAt?: string })?.deletedAt,
  );
  if (deleted.length === 0) return;
  later(31 * 86_400_000);
  await drain(world);
  for (const [, { storage }] of deleted) {
    expect(storage.data.get('meta'), `${where}: purged`).toBeUndefined();
  }
  consistent(world, `${where} after the purge`);
}

const at = (id: string, rest = '') => `/v1/documents/${id}${rest}`;

/** What `import` sends, exported before the fault is armed. */
let exported: unknown;

const OPERATIONS: Record<
  string,
  { before(world: World): Promise<string>; act(world: World, id: string): Promise<unknown> }
> = {
  create: {
    before: async () => '',
    act: ({ env }) =>
      call(env, 'alice', 'POST', '/v1/documents', { spec: spec(), idempotencyKey: 'k' }),
  },
  import: {
    before: async ({ env }) => {
      const id = await create(env, 'alice');
      exported = (await call(env, 'alice', 'GET', `/v1/documents/${id}/export`)).body.bundle;
      return id;
    },
    act: ({ env }) => call(env, 'alice', 'POST', '/v1/documents/import', { bundle: exported }),
  },
  write: {
    before: ({ env }) => create(env, 'alice'),
    act: ({ env }, id) =>
      call(env, 'alice', 'POST', at(id, '/revisions'), {
        baseRevision: 1,
        spec: spec('A second draft, longer than the first'),
      }),
  },
  delete: {
    before: ({ env }) => create(env, 'alice'),
    act: ({ env }, id) => call(env, 'alice', 'DELETE', at(id)),
  },
  undelete: {
    before: async ({ env }) => {
      const id = await create(env, 'alice');
      await call(env, 'alice', 'DELETE', at(id));
      return id;
    },
    act: ({ env }, id) => call(env, 'alice', 'POST', at(id, '/undelete'), {}),
  },
  'transfer to a Workspace': {
    before: ({ env }) => create(env, 'alice'),
    act: ({ env }, id) => transfer(env, 'alice', id, { kind: 'workspace', workspaceId: WORKSPACE }),
  },
  'transfer to Personal': {
    before: async ({ env }) => {
      shared.policy = { personalExport: true };
      return create(env, 'alice', { workspaceId: WORKSPACE });
    },
    act: ({ env }, id) => transfer(env, 'alice', id, { kind: 'personal' }),
  },
  purge: {
    before: async ({ env }) => {
      const id = await create(env, 'alice');
      await call(env, 'alice', 'DELETE', at(id));
      later(31 * 86_400_000);
      return id;
    },
    act: async ({ documents }, id) => documents.fire(id),
  },
};

describe('a document object evicted at any await', () => {
  for (const [name, operation] of Object.entries(OPERATIONS)) {
    for (const applied of [false, true]) {
      it(`${name}: recovers when a call ${applied ? 'applies and its answer is lost' : 'never happens'}`, async () => {
        let points = 0;
        for (let n = 1; n < 60; n += 1) {
          resetWorld();
          const world = setup();
          join('alice');
          const id = await operation.before(world);
          let reached: () => void = () => {};
          const stopped = new Promise<void>((resolve) => {
            reached = resolve;
          });
          const fault: Fault = { calls: 0, at: n, applied, armed: false, reached };
          const inObject = instrument(world, fault);
          // The purge is not a request: its awaits are the object's all the same.
          if (name === 'purge') {
            world.documents.get(world.documents.idFromName(id));
            inObject.depth += 1;
          }
          fault.armed = true;
          const acted = operation.act(world, id);
          const outcome = await Promise.race([
            acted.then(() => 'finished'),
            stopped.then(() => 'evicted'),
          ]);
          fault.armed = false;
          inObject.depth = 0;
          if (outcome === 'finished') break;
          points += 1;
          for (const documentId of world.documents.objects.keys()) {
            world.documents.evict(documentId);
          }
          const where = `evicted at ${fault.tripped} (await ${n})`;
          // The platform delivers an alarm whose handler never finished again.
          if (name === 'purge') await world.documents.fire(id);
          await drain(world);
          consistent(world, where);
          await purged(world, where);
          vi.unstubAllGlobals();
        }
        expect(points).toBeGreaterThan(3);
      }, 30_000);
    }
  }
});

/** Make `method` of `target` throw, once, the first time it is called after `when` holds. */
function failingOnce<T extends object>(target: T, method: keyof T, when: () => boolean) {
  const real = (target[method] as (...args: unknown[]) => Promise<unknown>).bind(target);
  let failed = false;
  target[method] = (async (...args: unknown[]) => {
    if (!failed && when()) {
      failed = true;
      throw new Error(`injected ${String(method)} failure`);
    }
    return real(...args);
  }) as T[keyof T];
}

const revise = ({ env }: World, id: string) =>
  call(env, 'alice', 'POST', at(id, '/revisions'), {
    baseRevision: 1,
    spec: spec('A second draft, longer than the first'),
  });

const storageOf = ({ documents }: World, id: string) => {
  const entry = documents.objects.get(id);
  if (entry === undefined) throw new Error('no document object');
  return entry.storage;
};

describe('a body whose readback fails', () => {
  for (const removalFails of [false, true]) {
    it(`is counted when the write is retried${removalFails ? ', even if it could not be removed at once' : ''}`, async () => {
      const surface = setup();
      const id = await create(surface.env, 'alice');
      const stored = () => surface.bodies.objects.size > 1;
      failingOnce(surface.bodies, 'get', stored);
      if (removalFails) failingOnce(surface.bodies, 'delete', stored);
      expect((await revise(surface, id)).status).toBe(503);
      expect((await revise(surface, id)).status).toBe(201);
      consistent(surface, 'after the retry');
    });
  }
});

describe('the alarm a document needs', () => {
  it('is put back when the document is addressed, a repeated delete included', async () => {
    const surface = setup();
    const { env } = surface;
    const id = await create(env, 'alice');
    await call(env, 'alice', 'DELETE', at(id));
    storageOf(surface, id).alarm = undefined;
    expect((await call(env, 'alice', 'DELETE', at(id))).status).toBe(404);
    expect(storageOf(surface, id).alarm).toBeDefined();
    await purged(surface, 'after the repeated delete');
  });

  it('is never moved later', async () => {
    const surface = setup();
    const { env } = surface;
    const id = await create(env, 'alice');
    const early = clock.now.getTime() + 5;
    storageOf(surface, id).alarm = early;
    await revise(surface, id);
    await call(env, 'alice', 'DELETE', at(id));
    await call(env, 'alice', 'POST', at(id, '/undelete'), {});
    expect(storageOf(surface, id).alarm).toBe(early);
  });
});
