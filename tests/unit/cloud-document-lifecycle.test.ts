/**
 * What outlives a change: link shares after their creator leaves, requests that
 * change nothing, lost replies and failed commits during a create, and access
 * taken back while R2 is being read.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentMeta } from '../../apps/cloud/src/document-contract.js';
import {
  call,
  create,
  grant,
  join,
  later,
  leave,
  nextMinute,
  resetWorld,
  setup,
  share,
  spec,
  WORKSPACE,
  world,
} from './support/cloud-document-world.js';

beforeEach(resetWorld);
afterEach(() => {
  vi.unstubAllGlobals();
});

type World = ReturnType<typeof setup>;

/** Holds the next body read until `release` is called. */
function holdBodies(bodies: World['bodies']) {
  const read = bodies.get.bind(bodies);
  let release = () => {};
  let stalled = () => {};
  const waiting = new Promise<void>((resolve) => {
    stalled = resolve;
  });
  let held = false;
  bodies.get = async (key: string) => {
    if (!held) {
      held = true;
      stalled();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return read(key);
  };
  return { waiting, release: () => release() };
}

describe('access taken back while R2 is being read', () => {
  it('does not let an export out after its grant was revoked', async () => {
    const { env, bodies } = setup();
    const id = await create(env, 'alice');
    await grant(env, 'alice', id, 'bob', 'viewer');
    const held = holdBodies(bodies);
    const exporting = call(env, 'bob', 'GET', `/v1/documents/${id}/export`);
    await held.waiting;
    expect((await call(env, 'alice', 'DELETE', `/v1/documents/${id}/grants/bob`)).status).toBe(200);
    held.release();
    const answer = await exporting;
    expect(answer.status).toBe(404);
    expect(answer.body.bundle).toBeUndefined();
  });

  it('does not open a share revoked in the meantime', async () => {
    const { env, bodies } = setup();
    const id = await create(env, 'alice');
    const shareId = await share(env, 'alice', id);
    const held = holdBodies(bodies);
    const opening = call(env, 'mallory', 'GET', `/v1/documents/${id}/shares/${shareId}`);
    await held.waiting;
    const revoked = await call(env, 'alice', 'DELETE', `/v1/documents/${id}/shares/${shareId}`);
    expect(revoked.status).toBe(200);
    held.release();
    const answer = await opening;
    expect(answer.status).toBe(404);
    expect(answer.body.spec).toBeUndefined();
  });
});

describe('a link share and its creator', () => {
  const metaOf = (documents: World['documents'], id: string) =>
    documents.objects.get(id)?.storage.data.get('meta') as DocumentMeta;

  async function shared() {
    world.policy = { linkShares: true, adminMayAppointManagers: true };
    const { env, documents } = setup();
    join('alice');
    join('admin', { admin: true });
    const id = await create(env, 'alice', { workspaceId: WORKSPACE });
    const shareId = await share(env, 'alice', id);
    const open = async () =>
      (await call(env, 'mallory', 'GET', `/v1/documents/${id}/shares/${shareId}`)).status;
    return { env, documents, id, shareId, open };
  }

  it('stops when the creator no longer manages the document', async () => {
    const { documents, id, open } = await shared();
    expect(await open()).toBe(200);
    // No route takes management from a current member; the rule holds on its own.
    metaOf(documents, id).managers = [];
    expect(await open()).toBe(404);
  });

  it('stays dead after its creator left and returned, until a manager confirms it', async () => {
    const { env, id, shareId, open } = await shared();
    leave('alice');
    nextMinute();
    expect(await open()).toBe(404);
    join('alice');
    nextMinute();
    expect(await open()).toBe(404);
    const appointed = await call(env, 'admin', 'POST', `/v1/documents/${id}/managers`, {
      userId: 'alice',
      confirm: true,
    });
    expect(appointed.status, JSON.stringify(appointed.body)).toBe(200);
    expect(await open()).toBe(404);
    later(1_000);
    const path = `/v1/documents/${id}/shares/${shareId}/confirm`;
    expect((await call(env, 'alice', 'POST', path, { confirm: true })).status).toBe(200);
    expect(await open()).toBe(200);
  });
});

describe('a request that changes nothing', () => {
  it('records no audit event, while every real change does', async () => {
    world.policy = { linkShares: true };
    const { env, documents, limits } = setup();
    limits.render.allowance = Number.POSITIVE_INFINITY;
    // Each of these changes looks membership up again, counted per user.
    limits['auth-ip'].allowance = Number.POSITIVE_INFINITY;
    join('alice');
    join('bob');
    const id = await create(env, 'alice', { workspaceId: WORKSPACE });
    const shareId = await share(env, 'alice', id);
    const events = () =>
      [...(documents.objects.get(id)?.storage.data.keys() ?? [])].filter((key) =>
        /^audit:\d+$/u.test(key),
      ).length;
    const post = (path: string, body: object) =>
      call(env, 'alice', 'POST', `/v1/documents/${id}/${path}`, { ...body, confirm: true });
    const visibility = (value: string) => post('visibility', { visibility: value });
    await grant(env, 'alice', id, 'bob', 'viewer');
    await visibility('workspace');
    const before = events();
    for (let n = 0; n < 10; n += 1) {
      expect((await grant(env, 'alice', id, 'bob', 'viewer')).body.ok).toBe(true);
      expect((await visibility('workspace')).body.ok).toBe(true);
      expect((await post(`shares/${shareId}/confirm`, {})).body.ok).toBe(true);
    }
    expect(events()).toBe(before);
    await grant(env, 'alice', id, 'bob', 'editor');
    await visibility('restricted');
    expect(events()).toBe(before + 2);
  });

  it('still renews a grant that leaving had voided', async () => {
    const { env } = setup();
    join('alice');
    join('bob');
    const id = await create(env, 'alice', { workspaceId: WORKSPACE });
    await grant(env, 'alice', id, 'bob', 'viewer');
    leave('bob');
    nextMinute();
    join('bob');
    nextMinute();
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
    await grant(env, 'alice', id, 'bob', 'viewer');
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(200);
  });
});

describe('a create whose reply is lost or whose commit fails', () => {
  /** The first `init` runs to the end and its reply never arrives. */
  function loseReply(documents: World['documents']) {
    const get = documents.get.bind(documents);
    const made = { id: '' };
    let lost = false;
    documents.get = (objectId) => {
      const stub = get(objectId);
      return {
        fetch: async (request) => {
          const response = await stub.fetch(request);
          if (!lost && request.url.endsWith('/init')) {
            lost = true;
            made.id = objectId.toString();
            throw new Error('injected lost reply');
          }
          return response;
        },
      };
    };
    return made;
  }

  const listedIds = async (target: World) =>
    (await call(target.env, 'alice', 'GET', '/v1/documents')).body.documents.map(
      (row: { documentId: string }) => row.documentId,
    ) as string[];

  it.each([
    ['a keyed create', { idempotencyKey: 'once' }],
    ['an unkeyed create', {}],
  ])('keeps the document of %s listed', async (_name, extra) => {
    const target = setup();
    const { env, documents } = target;
    const made = loseReply(documents);
    const body = { spec: spec(), ...extra };
    const first = await call(env, 'alice', 'POST', '/v1/documents', body);
    expect(first.status).toBe(503);
    expect(first.body.message).toContain('may have been created');
    if ('idempotencyKey' in extra) {
      const retried = await call(env, 'alice', 'POST', '/v1/documents', body);
      expect(retried.body).toMatchObject({ replay: true, document: { documentId: made.id } });
    }
    later(11 * 60_000);
    await create(env, 'alice');
    expect((await listedIds(target)).filter((id) => id === made.id)).toHaveLength(1);
  });

  it('lists a document again when a replay finds its entry gone', async () => {
    const target = setup();
    const { env, owners } = target;
    const body = { spec: spec(), idempotencyKey: 'once' };
    const id = (await call(env, 'alice', 'POST', '/v1/documents', body)).body.document
      .documentId as string;
    for (const entry of owners.objects.values()) {
      const index = entry.storage.data.get('index') as { documents: Record<string, unknown> };
      delete index.documents[id];
    }
    const replayed = await call(env, 'alice', 'POST', '/v1/documents', body);
    expect(replayed.body).toMatchObject({ replay: true });
    later(11 * 60_000);
    await create(env, 'alice');
    expect(await listedIds(target)).toContain(id);
  });

  it('leaves no body behind when the commit fails', async () => {
    const { env, documents, bodies } = setup();
    const build = documents.get.bind(documents);
    documents.get = (objectId) => {
      const stub = build(objectId);
      const storage = documents.objects.get(objectId.toString())?.storage;
      if (storage !== undefined) storage.failPut = (key) => key === 'meta';
      return stub;
    };
    expect((await call(env, 'alice', 'POST', '/v1/documents', { spec: spec() })).status).toBe(503);
    expect([...bodies.objects.keys()]).toEqual([]);
  });
});
