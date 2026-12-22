/**
 * Failure and abuse cases of hosted document ownership: what a list may name,
 * what survives a failed index call or a failed write, and how much one caller
 * can make the service do.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOCUMENT_ROUTES } from '../../apps/cloud/src/document-routes.js';
import { routeOperation } from '../../apps/cloud/src/failure-classify.js';
import { membershipResolver, parseMembership } from '../../apps/cloud/src/workspace-membership.js';
import {
  type Answer,
  call,
  clock,
  create,
  grant,
  join,
  later,
  leave,
  mcp,
  nextMinute,
  resetWorld,
  SECRET_TITLE,
  setup,
  share,
  spec,
  transfer,
  WORKSPACE,
  world,
} from './support/cloud-document-world.js';

beforeEach(resetWorld);
afterEach(() => {
  vi.unstubAllGlobals();
});

const listPath = `/v1/documents?workspaceId=${WORKSPACE}`;

describe('the deleted list of a Workspace', () => {
  it('names a deleted document only to its managers, and to an Admin as metadata', async () => {
    const { env } = setup();
    for (const user of ['alice', 'bob', 'carol'] as const) join(user);
    join('admin', { admin: true });
    world.policy = { memberRole: 'viewer' };
    const id = await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    await grant(env, 'alice', id, 'bob', 'editor');
    expect((await call(env, 'alice', 'DELETE', `/v1/documents/${id}`)).status).toBe(200);

    for (const user of ['carol', 'bob'] as const) {
      const rest = await call(env, user, 'GET', `${listPath}&deleted=true`);
      const tool = await mcp(env, user, { action: 'list', workspaceId: WORKSPACE, deleted: true });
      for (const listed of [rest.body, tool]) {
        expect(listed).toMatchObject({ ok: true, documents: [] });
        expect(JSON.stringify(listed)).not.toContain(SECRET_TITLE);
      }
    }
    const manager = await call(env, 'alice', 'GET', `${listPath}&deleted=true`);
    expect(manager.body.documents).toMatchObject([{ documentId: id, title: SECRET_TITLE }]);
    const admin = await call(env, 'admin', 'GET', `${listPath}&deleted=true`);
    expect(admin.body.documents).toMatchObject([{ documentId: id }]);
    expect(JSON.stringify(admin.body)).not.toContain(SECRET_TITLE);
  });
});

/** The owner scopes whose index still holds `id`. */
function indexedUnder(owners: ReturnType<typeof setup>['owners'], id: string): string[] {
  return [...owners.objects]
    .filter(([, entry]) => {
      const index = entry.storage.data.get('index') as
        | { documents: Record<string, unknown> }
        | undefined;
      return index?.documents[id] !== undefined;
    })
    .map(([name]) => name.split(':')[0] ?? '');
}

const idsIn = (body: Answer) =>
  (body.documents as { documentId: string }[]).map((row) => row.documentId);

const writeAt = (env: ReturnType<typeof setup>['env'], id: string, base: number, text: string) =>
  call(env, 'alice', 'POST', `/v1/documents/${id}/revisions`, {
    baseRevision: base,
    spec: spec(text),
  });

const toWorkspace = { kind: 'workspace', workspaceId: WORKSPACE };

describe('the owner index across a transfer', () => {
  it('lists the document once under its new owner when the new index could not be told', async () => {
    const { env, owners, documents } = setup();
    join('alice');
    const id = await create(env, 'alice');
    world.ownerFaults = { sync: 1 };
    expect((await transfer(env, 'alice', id, toWorkspace)).status).toBe(200);
    expect(documents.objects.get(id)?.storage.alarm).toBeDefined();

    later(61_000);
    await documents.objects.get(id)?.object.alarm();
    later(11 * 60_000);
    await create(env, 'alice', { workspaceId: WORKSPACE });
    expect((await writeAt(env, id, 1, 'After the move')).status).toBe(201);
    expect(
      idsIn((await call(env, 'alice', 'GET', listPath)).body).filter((row) => row === id),
    ).toHaveLength(1);
    expect(idsIn((await call(env, 'alice', 'GET', '/v1/documents')).body)).toEqual([]);
    expect(indexedUnder(owners, id)).toEqual(['workspace']);
  });

  it('stays writable when the reservation expired before any retry', async () => {
    const { env, owners } = setup();
    join('alice');
    const id = await create(env, 'alice');
    world.ownerFaults = { sync: 1 };
    await transfer(env, 'alice', id, toWorkspace);
    later(11 * 60_000);
    await create(env, 'alice', { workspaceId: WORKSPACE });
    expect((await writeAt(env, id, 1, 'After the move')).status).toBe(201);
    expect(idsIn((await call(env, 'alice', 'GET', listPath)).body)).toContain(id);
    expect(indexedUnder(owners, id)).toEqual(['workspace']);
  });

  it('retries a failed removal from the old index', async () => {
    const { env, owners, documents } = setup();
    join('alice');
    const id = await create(env, 'alice');
    world.ownerFaults = { forget: 1 };
    expect((await transfer(env, 'alice', id, toWorkspace)).status).toBe(200);
    later(61_000);
    await documents.objects.get(id)?.object.alarm();
    leave('alice');
    expect(idsIn((await call(env, 'alice', 'GET', '/v1/documents')).body)).toEqual([]);
    expect(indexedUnder(owners, id)).toEqual(['workspace']);
  });

  it('keeps retrying a removal that fails while a deleted document is purged', async () => {
    const { env, owners, documents } = setup();
    const id = await create(env, 'alice');
    await call(env, 'alice', 'DELETE', `/v1/documents/${id}`);
    later(31 * 86_400_000);
    world.ownerFaults = { forget: 1 };
    await documents.objects.get(id)?.object.alarm();
    later(61_000);
    await documents.objects.get(id)?.object.alarm();
    expect(indexedUnder(owners, id)).toEqual([]);
    expect([...(documents.objects.get(id)?.storage.data.keys() ?? [])]).toEqual([]);
  });
});

describe('owner index entries still to be removed', () => {
  const toPersonal = { kind: 'personal' };

  async function personalDocument() {
    world.policy = { personalExport: true };
    const { env, owners, documents } = setup();
    join('alice');
    join('alice', { workspace: 'team-2' });
    const id = await create(env, 'alice');
    return { env, owners, documents, id };
  }

  it('keeps the old listing until the new index has the document', async () => {
    const { env, owners, id } = await personalDocument();
    world.ownerFaults = { sync: 1 };
    await transfer(env, 'alice', id, toWorkspace);
    expect(indexedUnder(owners, id)).toContain('personal');
  });

  it('never removes the listing of the owner the document went back to', async () => {
    const { env, id } = await personalDocument();
    world.ownerFaults = { forget: 1 };
    await transfer(env, 'alice', id, toWorkspace);
    expect((await transfer(env, 'alice', id, toPersonal)).status).toBe(200);
    expect(idsIn((await call(env, 'alice', 'GET', '/v1/documents')).body)).toEqual([id]);
  });

  it('remembers an earlier removal across a later transfer', async () => {
    const { env, owners, id } = await personalDocument();
    await transfer(env, 'alice', id, toWorkspace);
    world.ownerFaults = { forget: 1 };
    await transfer(env, 'alice', id, toPersonal);
    await transfer(env, 'alice', id, { kind: 'workspace', workspaceId: 'team-2' });
    expect(indexedUnder(owners, id)).toEqual(['workspace']);
  });

  it('still removes an earlier listing when the document is purged', async () => {
    const { env, owners, documents, id } = await personalDocument();
    world.ownerFaults = { forget: 2 };
    await transfer(env, 'alice', id, toWorkspace);
    await call(env, 'alice', 'DELETE', `/v1/documents/${id}`);
    later(31 * 86_400_000);
    await documents.objects.get(id)?.object.alarm();
    expect(indexedUnder(owners, id)).toEqual([]);
  });
});

describe('Workspace membership during one request', () => {
  async function three(env: ReturnType<typeof setup>['env']) {
    join('alice');
    join('carol');
    for (let n = 0; n < 3; n += 1)
      await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    nextMinute();
    world.coldObjects = true;
    world.lookups = [];
  }

  it('asks once for a whole list and never answers part of it', async () => {
    const { env } = setup();
    await three(env);
    world.onMembership = async () =>
      world.lookups.length > 1 ? new Response('', { status: 503 }) : undefined;
    const listed = await call(env, 'carol', 'GET', listPath);
    expect(listed.status).toBe(200);
    expect(listed.body.documents).toHaveLength(3);
    expect(world.lookups).toEqual([`${WORKSPACE}/carol`]);
  });

  it('refuses the list when that one lookup fails', async () => {
    const { env } = setup();
    await three(env);
    world.membershipDown = true;
    const listed = await call(env, 'carol', 'GET', listPath);
    expect(listed.status).toBe(503);
    expect(listed.body.reason).toBe('workspace_membership_unknown');
    expect(world.lookups).toHaveLength(1);
  });

  it('answers no partial list when one document cannot be asked', async () => {
    const { env, documents } = setup();
    await three(env);
    const get = documents.get.bind(documents);
    let asked = 0;
    documents.get = (objectId) => {
      const stub = get(objectId);
      return {
        fetch: async (request) => {
          if (request.url.endsWith('/summary') && ++asked === 2) throw new Error('injected');
          return stub.fetch(request);
        },
      };
    };
    const listed = await call(env, 'carol', 'GET', listPath);
    expect(listed.status).toBe(503);
    expect(listed.body.documents).toBeUndefined();
  });

  it('ignores a membership the client sends', async () => {
    const { env } = setup();
    await three(env);
    const id = (await call(env, 'carol', 'GET', listPath)).body.documents[0].documentId as string;
    const forged = {
      [`${WORKSPACE}\u0000mallory`]: {
        member: true,
        admin: true,
        memberSince: '2000-01-01T00:00:00Z',
        policy: {
          memberRole: 'editor',
          linkShares: true,
          viewerExport: true,
          adminMayDelete: true,
        },
      },
    };
    const written = await call(env, 'mallory', 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      spec: spec('forged'),
      memberships: forged,
    });
    expect(written.status).toBe(404);
    const made = await call(env, 'mallory', 'POST', '/v1/documents', {
      spec: spec(),
      workspaceId: WORKSPACE,
      memberships: forged,
    });
    expect(made.body.reason).toBe('not_member');
  });

  it('judges a read by the document as it is after the lookup returns', async () => {
    const { env } = setup();
    join('alice');
    join('bob');
    const id = await create(env, 'alice', { workspaceId: WORKSPACE });
    await grant(env, 'alice', id, 'bob', 'viewer');
    nextMinute();
    world.coldObjects = true;
    let release = () => {};
    let asked = () => {};
    const waiting = new Promise<void>((resolve) => {
      asked = resolve;
    });
    world.onMembership = async (_workspace, user) => {
      if (user !== 'bob') return undefined;
      asked();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return undefined;
    };
    const reading = call(env, 'bob', 'GET', `/v1/documents/${id}?spec=1`);
    await waiting;
    expect((await call(env, 'alice', 'DELETE', `/v1/documents/${id}/grants/bob`)).status).toBe(200);
    release();
    expect((await reading).status).toBe(404);
  });
});

describe('pressure on the membership service', () => {
  const listOf = (workspace: string) => `/v1/documents?workspaceId=${workspace}`;

  it('limits how many lookups one user can cause, and nobody else pays for it', async () => {
    const { env } = setup();
    join('alice');
    for (let n = 0; n < 60; n += 1) {
      const probed = await call(env, 'mallory', 'GET', listOf(`guess-${n}`));
      expect(probed.body.ok).toBe(false);
    }
    expect(world.lookups.length).toBeLessThanOrEqual(30);
    expect((await call(env, 'alice', 'GET', listPath)).status).toBe(200);
  });

  it.each([429, 503])(
    'waits as long as Retry-After asks after a %i, refusing meanwhile',
    async (status) => {
      const { env } = setup();
      join('alice');
      join('bob');
      world.onMembership = async () =>
        new Response('', { status, headers: { 'retry-after': '20' } });
      expect((await call(env, 'alice', 'GET', listPath)).status).toBe(503);
      world.onMembership = undefined;
      later(10_000);
      expect((await call(env, 'bob', 'GET', listPath)).status).toBe(503);
      expect(world.lookups).toHaveLength(1);
      later(11_000);
      expect((await call(env, 'bob', 'GET', listPath)).status).toBe(200);
    },
  );

  it('never waits much longer than a minute, whatever Retry-After says', async () => {
    const { env } = setup();
    join('alice');
    world.onMembership = async () =>
      new Response('', { status: 429, headers: { 'retry-after': '86400' } });
    await call(env, 'alice', 'GET', listPath);
    world.onMembership = undefined;
    later(62_000);
    expect((await call(env, 'alice', 'GET', listPath)).status).toBe(200);
  });
});

describe('the audit chain under repeated reads', () => {
  const keysOf = (documents: ReturnType<typeof setup>['documents'], id: string) => [
    ...(documents.objects.get(id)?.storage.data.keys() ?? []),
  ];
  const eventsOf = (documents: ReturnType<typeof setup>['documents'], id: string) =>
    keysOf(documents, id).filter((key) => /^audit:\d+$/u.test(key)).length;

  it('records one export and one share opening per user, revision and day', async () => {
    const { env, documents, limits } = setup();
    limits.validate.allowance = Number.POSITIVE_INFINITY;
    const id = await create(env, 'alice');
    const shareId = await share(env, 'alice', id);
    const before = eventsOf(documents, id);
    for (let n = 0; n < 150; n += 1) {
      expect((await call(env, 'alice', 'GET', `/v1/documents/${id}/export`)).status).toBe(200);
      expect(
        (await call(env, 'mallory', 'GET', `/v1/documents/${id}/shares/${shareId}`)).status,
      ).toBe(200);
    }
    expect(eventsOf(documents, id)).toBe(before + 2);
    later(86_400_000);
    await call(env, 'mallory', 'GET', `/v1/documents/${id}/shares/${shareId}`);
    expect(eventsOf(documents, id)).toBe(before + 3);
  });

  it('stops recording reads at a fixed total and says so, and purges a long chain completely', async () => {
    const { env, documents, limits } = setup();
    limits.validate.allowance = limits['auth-ip'].allowance = Number.POSITIVE_INFINITY;
    const id = await create(env, 'alice');
    for (let day = 0; day < 1_100; day += 1) {
      later(86_400_000);
      expect((await call(env, 'alice', 'GET', `/v1/documents/${id}/export`)).status).toBe(200);
    }
    // The create, the reader events and the one marker that they stopped.
    expect(eventsOf(documents, id)).toBe(1 + 1_000 + 1);
    const trail = await call(env, 'alice', 'GET', `/v1/documents/${id}/audit?limit=1`);
    expect(trail.body.events[0].action).toBe('audit.capped');

    await call(env, 'alice', 'DELETE', `/v1/documents/${id}`);
    later(31 * 86_400_000);
    await documents.objects.get(id)?.object.alarm();
    expect(keysOf(documents, id)).toEqual([]);
    // Eleven hundred requests; a run cut off here would move the clock under the next tests.
  }, 60_000);
});

describe('a change and its audit event', () => {
  const failAuditOnce = (documents: ReturnType<typeof setup>['documents'], id: string) => {
    const storage = documents.objects.get(id)?.storage;
    if (storage !== undefined) storage.failPut = (key) => key.startsWith('audit:');
  };
  const metaOf = (documents: ReturnType<typeof setup>['documents'], id: string) =>
    structuredClone(documents.objects.get(id)?.storage.data.get('meta')) as
      | { storedBytes: number }
      | undefined;
  const actionsOf = async (env: ReturnType<typeof setup>['env'], id: string) => {
    const trail = await call(env, 'alice', 'GET', `/v1/documents/${id}/audit`);
    return (trail.body.events as { action: string }[]).map((event) => event.action);
  };

  it('commits a write with its event or not at all', async () => {
    const { env, documents } = setup();
    const id = await create(env, 'alice');
    const body = { baseRevision: 1, spec: spec('Second'), idempotencyKey: 'once' };
    const first = metaOf(documents, id);
    failAuditOnce(documents, id);
    expect((await call(env, 'alice', 'POST', `/v1/documents/${id}/revisions`, body)).status).toBe(
      503,
    );
    expect(metaOf(documents, id)).toMatchObject({ headRevision: 1 });
    expect((await call(env, 'alice', 'POST', `/v1/documents/${id}/revisions`, body)).status).toBe(
      201,
    );
    expect(await actionsOf(env, id)).toEqual(['write', 'create']);
    // The retry counts the body it stored.
    expect(Number(metaOf(documents, id)?.storedBytes)).toBeGreaterThan(Number(first?.storedBytes));
  });

  it.each([
    ['grant', 'POST', 'grants', { userId: 'bob', role: 'viewer', confirm: true }],
    ['share.create', 'POST', 'shares', { confirm: true }],
    [
      'transfer',
      'POST',
      'transfer',
      { owner: { kind: 'workspace', workspaceId: WORKSPACE }, confirm: true },
    ],
    ['delete', 'DELETE', '', undefined],
  ] as const)('commits %s with its event or not at all', async (action, method, path, body) => {
    const { env, documents } = setup();
    join('alice');
    const id = await create(env, 'alice');
    const before = metaOf(documents, id);
    failAuditOnce(documents, id);
    const url = `/v1/documents/${id}${path === '' ? '' : `/${path}`}`;
    expect((await call(env, 'alice', method, url, body)).status).toBe(503);
    expect(metaOf(documents, id)).toEqual(before);
    expect((await call(env, 'alice', method, url, body)).status).toBeLessThan(300);
    expect(metaOf(documents, id)).not.toEqual(before);
    const stored = [...(documents.objects.get(id)?.storage.data.values() ?? [])] as {
      action?: string;
    }[];
    expect(stored.filter((entry) => entry.action === action)).toHaveLength(1);
  });

  it('leaves nothing behind when a create cannot record its event', async () => {
    const { env, documents } = setup();
    const build = documents.get.bind(documents);
    let created = '';
    documents.get = (objectId) => {
      const stub = build(objectId);
      created = objectId.toString();
      failAuditOnce(documents, created);
      return stub;
    };
    expect((await call(env, 'alice', 'POST', '/v1/documents', { spec: spec() })).status).toBe(503);
    expect(metaOf(documents, created)).toBeUndefined();
  });
});

describe('idempotency keys', () => {
  it('replays a create after the document moved, without holding a second slot', async () => {
    const { env, owners } = setup();
    join('alice');
    const body = { spec: spec(), idempotencyKey: 'first' };
    const made = await call(env, 'alice', 'POST', '/v1/documents', body);
    const id = made.body.document.documentId as string;
    await transfer(env, 'alice', id, toWorkspace);
    const replayed = await call(env, 'alice', 'POST', '/v1/documents', body);
    expect(replayed.body).toMatchObject({ ok: true, replay: true, document: { documentId: id } });
    expect(indexedUnder(owners, id)).toEqual(['workspace']);
  });

  it('keeps each member their own remembered creates in a Workspace', async () => {
    const { env, limits } = setup();
    limits.render.allowance = limits.validate.allowance = Number.POSITIVE_INFINITY;
    for (const user of ['alice', 'bob', 'carol'] as const) join(user);
    const make = (user: 'alice' | 'bob' | 'carol', idempotencyKey: string) =>
      call(env, user, 'POST', '/v1/documents', {
        spec: spec(),
        workspaceId: WORKSPACE,
        idempotencyKey,
      });
    const first = (await make('alice', 'mine')).body.document.documentId as string;
    for (let n = 0; n < 32; n += 1) {
      // Later keys are newer, so a shared cap would drop the oldest first.
      later(1_000);
      for (const user of ['bob', 'carol'] as const) {
        const made = await make(user, `key-${n}`);
        await call(env, user, 'DELETE', `/v1/documents/${made.body.document.documentId}`);
      }
    }
    expect((await make('alice', 'mine')).body.document.documentId).toBe(first);
  });
});

describe('ids a grant accepts', () => {
  it.each(['someone@example.test', 'a/b', '.', '..', '...'])(
    'refuses %s and writes nothing',
    async (userId) => {
      const { env, documents } = setup();
      const id = await create(env, 'alice');
      const before = [...(documents.objects.get(id)?.storage.data.keys() ?? [])];
      const refused = await grant(env, 'alice', id, userId, 'viewer');
      expect(refused.body.code).toBe('DOC_BAD_REQUEST');
      expect([...(documents.objects.get(id)?.storage.data.keys() ?? [])]).toEqual(before);
    },
  );

  it('never sends such an id to the membership service', async () => {
    const { env } = setup();
    const resolver = membershipResolver(env);
    for (const userId of ['.', '..', 'a/b', 'someone@example.test']) {
      expect(await resolver?.lookup(WORKSPACE, userId, clock.now.getTime())).toBeUndefined();
    }
    expect(world.lookups).toEqual([]);
  });
});

describe('a membership answer', () => {
  const member = {
    schemaVersion: 1,
    member: true,
    roles: ['member'],
    memberSince: '2026-11-02T09:00:00.000Z',
  };

  it('takes the closed defaults when AgentKit sends no policy', () => {
    expect(parseMembership(member)).toMatchObject({
      admin: false,
      policy: {
        memberRole: 'viewer',
        linkShares: false,
        viewerExport: true,
        personalExport: false,
        adminMayDelete: false,
      },
    });
  });

  it.each([
    'x',
    null,
    [],
    { viewerExport: 'false' },
    { linkShares: 'true' },
    { memberRole: 'owner' },
    { adminMayDelete: 1 },
    { adminMayAppointManagers: 'yes' },
  ])('is unreadable with the policy %j', (policy) => {
    expect(parseMembership({ ...member, policy })).toBeUndefined();
  });
});

describe('a write while an export waits on R2', () => {
  it('commits without waiting for the export', async () => {
    const { env, bodies } = setup();
    const id = await create(env, 'alice');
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
    const exporting = call(env, 'alice', 'GET', `/v1/documents/${id}/export`);
    await waiting;
    const written = await writeAt(env, id, 1, 'While exporting');
    expect(written.status).toBe(201);
    release();
    expect((await exporting).status).toBe(200);
  });
});

describe('failure log routes', () => {
  it('names every documents route without an id', () => {
    const id = 'doc_0123456789abcdefghjkmnpqrs';
    for (const route of DOCUMENT_ROUTES) {
      const path = `/v1/documents${route.path.replace(':id', id).replace(':ref', 'someone-or-share')}`;
      const logged = routeOperation(route.method, path);
      expect(logged, path).not.toContain('other');
      expect(logged, path).not.toContain(id);
      expect(logged, path).not.toContain('someone-or-share');
    }
  });
});
