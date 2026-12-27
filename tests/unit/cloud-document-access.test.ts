/**
 * Ownership, visibility, roles, transfer and link shares, through the Worker's
 * real routing and auth. The global `fetch` stub plays both the entitlements
 * endpoint and the Workspace membership service of
 * docs/document-membership-contract.md.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPERATIONS } from '../../apps/cloud/src/document-object.js';
import { authorizeDocument, HUMAN_ACTIONS } from '../../apps/cloud/src/document-policy.js';
import { DOCUMENT_ROUTES, type DocumentRoute } from '../../apps/cloud/src/document-routes.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { DOCUMENT_ACTIONS } from '../../apps/cloud/src/remote-document-tool.js';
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
  requestFor,
  resetWorld,
  SECRET_TITLE,
  setup,
  share,
  spec,
  transfer,
  WORKSPACE,
  world,
} from './support/cloud-document-world.js';
import { ORIGIN } from './support/cloud-worker-harness.js';

const documentRoutes = DOCUMENT_ROUTES.filter((route) => route.path.startsWith('/:id'));

beforeEach(resetWorld);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('document access: every route and tool action', () => {
  it('has an operation with a permission behind every document route', () => {
    for (const route of documentRoutes) {
      expect(Object.hasOwn(OPERATIONS, route.op), `${route.method} ${route.path}`).toBe(true);
    }
    // Every operation is reachable only through the table, so nothing is untested.
    const routed = new Set(documentRoutes.map((route) => route.op));
    expect(Object.keys(OPERATIONS).filter((op) => !routed.has(op as DocumentRoute['op']))).toEqual([
      'summary',
    ]);
  });

  it.each(['personal', 'restricted Workspace', 'Workspace-visible'])(
    'answers a stranger on every route of a %s document like a missing one, and changes nothing',
    async (kind) => {
      const { env, documents } = setup();
      join('alice');
      join('mallory', { workspace: 'mallory-team' });
      const id = await create(
        env,
        'alice',
        kind === 'personal'
          ? {}
          : {
              workspaceId: WORKSPACE,
              visibility: kind === 'Workspace-visible' ? 'workspace' : 'restricted',
            },
      );
      const shareId = kind === 'personal' ? await share(env, 'alice', id) : '0'.repeat(32);
      const snapshot = () => JSON.stringify([...(documents.objects.get(id)?.storage.data ?? [])]);
      const before = snapshot();
      const missing = `doc_${'a'.repeat(id.length - 4)}`;
      for (const route of documentRoutes) {
        // A share id is itself the capability; the stranger does not hold it.
        const wrong = 'f'.repeat(32);
        const request = requestFor(route, id, route.op === 'open-share' ? wrong : shareId);
        const answer = await call(env, 'mallory', request.method, request.path, request.body);
        const other = requestFor(route, missing, route.op === 'open-share' ? wrong : shareId);
        const absent = await call(env, 'mallory', other.method, other.path, other.body);
        expect(answer.status, `${route.method} ${route.path}`).toBe(404);
        expect(answer, `${route.method} ${route.path}`).toEqual(absent);
      }
      expect(snapshot()).toBe(before);
    },
  );

  it('answers a stranger on every tool action of a document like a missing one', async () => {
    const { env } = setup();
    const id = await create(env, 'alice');
    const withDocument = DOCUMENT_ACTIONS.filter(
      (action) => !['create', 'list', 'import'].includes(action),
    );
    expect(withDocument.length).toBeGreaterThan(0);
    for (const action of withDocument) {
      const answer = await mcp(env, 'mallory', {
        action,
        documentId: id,
        baseRevision: action === 'undo' ? 2 : 1,
        revision: 1,
        ops: action === 'patch' ? [{ op: 'replace', path: '/title', value: 'x' }] : undefined,
      });
      expect(answer, action).toMatchObject({ code: 'DOC_NOT_FOUND' });
    }
  });

  it('offers no management action to agent tools, and the policy refuses them to that surface', async () => {
    for (const action of ['delete', 'share', 'grant', 'transfer', 'visibility', 'appoint']) {
      expect(DOCUMENT_ACTIONS as readonly string[]).not.toContain(action);
    }
    const document = {
      owner: { kind: 'personal' as const, userId: 'alice' },
      visibility: 'restricted' as const,
    };
    // Appointing exists only for a Workspace document: cloud-document-appoint.test.ts.
    for (const action of [...HUMAN_ACTIONS].filter((name) => name !== 'appoint')) {
      for (const caller of [
        { userId: 'alice', surface: 'mcp' as const, share: true },
        { userId: 'alice', surface: 'rest' as const, share: true, delegated: true },
      ]) {
        expect(authorizeDocument(caller, action, document), action).toMatchObject({
          code: 'DOC_FORBIDDEN',
          reason: 'agent_not_allowed',
        });
      }
      expect(
        authorizeDocument({ userId: 'alice', surface: 'rest' }, action, document),
      ).toMatchObject(
        action === 'delete' ? { ok: true } : { code: 'DOC_FORBIDDEN', reason: 'scope' },
      );
    }
  });
});

describe('document access: roles and grants', () => {
  it('lets a viewer read but not mutate, and an editor write but not manage', async () => {
    const { env } = setup();
    const id = await create(env, 'alice');
    expect((await grant(env, 'alice', id, 'bob', 'viewer')).status).toBe(200);
    expect((await grant(env, 'alice', id, 'carol', 'editor')).status).toBe(200);

    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).body).toMatchObject({
      role: 'viewer',
    });
    const write = { baseRevision: 1, spec: spec('Second') };
    expect(
      (await call(env, 'bob', 'POST', `/v1/documents/${id}/revisions`, write)).body,
    ).toMatchObject({
      code: 'DOC_FORBIDDEN',
      reason: 'role',
    });
    expect((await call(env, 'carol', 'POST', `/v1/documents/${id}/revisions`, write)).status).toBe(
      201,
    );

    // An editor cannot grant, widen itself, transfer, delete or share.
    for (const route of documentRoutes) {
      if (['get', 'history', 'diff', 'export', 'write', 'restore', 'open-share'].includes(route.op))
        continue;
      const request = requestFor(route, id, '0'.repeat(32));
      const answer = await call(env, 'carol', request.method, request.path, request.body);
      if (route.op === 'reviews' || route.op === 'review' || route.op === 'presence') {
        // This editor can review a deck or join a Canvas. Neither applies to a Page Spec.
        expect(answer.body).toMatchObject({ code: 'DOC_BAD_REQUEST' });
        continue;
      }
      expect(answer.body, `${route.method} ${route.path}`).toMatchObject({
        code: 'DOC_FORBIDDEN',
        reason: 'role',
      });
    }
    // Manager is never granted.
    for (const role of ['manager', 'owner']) {
      expect((await grant(env, 'alice', id, 'carol', role)).body).toMatchObject({
        code: 'DOC_BAD_REQUEST',
      });
    }
    expect((await call(env, 'carol', 'GET', `/v1/documents/${id}`)).body).toMatchObject({
      role: 'editor',
    });
  });

  it('ends access, and idempotent replays, as soon as a grant is revoked', async () => {
    const { env } = setup();
    const id = await create(env, 'alice');
    await grant(env, 'alice', id, 'bob', 'editor');
    const write = { baseRevision: 1, spec: spec('Bob'), idempotencyKey: 'once' };
    expect((await call(env, 'bob', 'POST', `/v1/documents/${id}/revisions`, write)).status).toBe(
      201,
    );
    expect((await call(env, 'alice', 'DELETE', `/v1/documents/${id}/grants/bob`)).status).toBe(200);
    expect((await call(env, 'bob', 'POST', `/v1/documents/${id}/revisions`, write)).status).toBe(
      404,
    );
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
  });

  it('keeps idempotency keys per user, so a replayed key never returns another user’s answer', async () => {
    const { env } = setup();
    const id = await create(env, 'alice');
    await grant(env, 'alice', id, 'bob', 'editor');
    const write = { baseRevision: 1, spec: spec('Alice'), idempotencyKey: 'same' };
    expect((await call(env, 'alice', 'POST', `/v1/documents/${id}/revisions`, write)).status).toBe(
      201,
    );
    expect(
      (await call(env, 'bob', 'POST', `/v1/documents/${id}/revisions`, write)).body,
    ).toMatchObject({
      code: 'DOC_CONFLICT',
    });
  });
});

describe('document access: Workspaces', () => {
  it('refuses every Workspace operation with a typed error when no membership service is configured', async () => {
    const { env } = setup({ membership: false });
    join('alice');
    const unconfigured = { code: 'DOC_UNAVAILABLE', reason: 'workspace_membership_unconfigured' };
    for (const [method, path, body] of [
      ['POST', '/v1/documents', { spec: spec(), workspaceId: WORKSPACE }],
      ['GET', `/v1/documents?workspaceId=${WORKSPACE}`, undefined],
    ] as const) {
      expect((await call(env, 'alice', method, path, body)).body).toMatchObject(unconfigured);
    }
    const id = await create(env, 'alice');
    expect(
      (await transfer(env, 'alice', id, { kind: 'workspace', workspaceId: WORKSPACE })).body,
    ).toMatchObject(unconfigured);
  });

  it('fails closed when the membership service cannot answer', async () => {
    const { env } = setup();
    join('alice');
    join('bob');
    const id = await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    nextMinute();
    world.membershipDown = true;
    expect((await call(env, 'alice', 'GET', `/v1/documents/${id}`)).body).toMatchObject({
      code: 'DOC_UNAVAILABLE',
      reason: 'workspace_membership_unknown',
    });
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
  });

  it('shows a Workspace-visible document to members and a restricted one to no one else', async () => {
    const { env } = setup();
    join('alice');
    join('bob');
    const open = await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    later(1000);
    const closed = await create(env, 'alice', { workspaceId: WORKSPACE });

    expect((await call(env, 'bob', 'GET', `/v1/documents/${open}`)).body).toMatchObject({
      role: 'viewer',
    });
    expect((await call(env, 'bob', 'GET', `/v1/documents/${closed}`)).status).toBe(404);
    // A page never names, or points past, a document the caller cannot see.
    const page = await call(env, 'bob', 'GET', `/v1/documents?workspaceId=${WORKSPACE}&limit=1`);
    expect(page.body.documents.map((row: Answer) => row.documentId)).toEqual([open]);
    expect(JSON.stringify(page.body)).not.toContain(closed);
    expect(page.body.nextCursor).toBeUndefined();
    expect(
      (await call(env, 'mallory', 'GET', `/v1/documents?workspaceId=${WORKSPACE}`)).body,
    ).toMatchObject({
      code: 'DOC_FORBIDDEN',
      reason: 'not_member',
    });

    const first = await call(env, 'alice', 'GET', `/v1/documents?workspaceId=${WORKSPACE}&limit=1`);
    const second = await call(
      env,
      'alice',
      'GET',
      `/v1/documents?workspaceId=${WORKSPACE}&limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`,
    );
    expect([first.body.documents[0].documentId, second.body.documents[0].documentId]).toEqual([
      closed,
      open,
    ]);
    expect(second.body.nextCursor).toBeUndefined();
  });

  it('gives a Workspace Admin metadata of a restricted document and none of its content', async () => {
    const { env } = setup();
    world.policy = { adminMayDelete: true, linkShares: true };
    join('alice');
    join('admin', { admin: true });
    const id = await create(env, 'alice', { workspaceId: WORKSPACE });
    const shareId = await share(env, 'alice', id);

    const seen = await call(env, 'admin', 'GET', `/v1/documents/${id}?spec=1`);
    expect(seen.body).toMatchObject({
      access: 'metadata',
      document: { documentId: id, visibility: 'restricted' },
    });
    const listed = await call(env, 'admin', 'GET', `/v1/documents?workspaceId=${WORKSPACE}`);
    expect(listed.body.documents).toHaveLength(1);
    const audit = await call(env, 'admin', 'GET', `/v1/documents/${id}/audit`);
    expect(audit.status).toBe(200);
    for (const answer of [seen, listed, audit]) {
      const text = JSON.stringify(answer.body);
      expect(text).not.toContain(SECRET_TITLE);
      expect(text).not.toContain('First draft');
      expect(text).not.toContain(shareId);
    }
    for (const [method, path, body] of [
      ['GET', `/v1/documents/${id}/revisions`, undefined],
      ['GET', `/v1/documents/${id}/diff`, undefined],
      ['GET', `/v1/documents/${id}/export`, undefined],
      ['GET', `/v1/documents/${id}/shares`, undefined],
      ['POST', `/v1/documents/${id}/revisions`, { baseRevision: 1, spec: spec('x') }],
      ['POST', `/v1/documents/${id}/grants`, { userId: 'admin', role: 'editor', confirm: true }],
      ['POST', `/v1/documents/${id}/visibility`, { visibility: 'workspace', confirm: true }],
      ['POST', `/v1/documents/${id}/transfer`, { owner: { kind: 'personal' }, confirm: true }],
    ] as const) {
      expect(
        (await call(env, 'admin', method, path, body)).body,
        `${method} ${path}`,
      ).toMatchObject({
        code: 'DOC_FORBIDDEN',
      });
    }
    // Policy lets the Admin delete, still without seeing anything.
    const deleted = await call(env, 'admin', 'DELETE', `/v1/documents/${id}`);
    expect(deleted.status).toBe(200);
    expect(JSON.stringify(deleted.body)).not.toContain(SECRET_TITLE);
  });

  it('ends a removed member’s access, and rejoining does not revive old grants or management', async () => {
    const { env } = setup();
    join('alice');
    join('bob');
    const id = await create(env, 'alice', { workspaceId: WORKSPACE });
    await grant(env, 'alice', id, 'bob', 'editor');
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(200);

    leave('bob');
    leave('alice');
    nextMinute();
    const create2 = { spec: spec(), workspaceId: WORKSPACE };
    for (const user of ['alice', 'bob'] as const) {
      expect((await call(env, user, 'GET', `/v1/documents/${id}`)).status).toBe(404);
      expect((await call(env, user, 'POST', '/v1/documents', create2)).body).toMatchObject({
        reason: 'not_member',
      });
    }
    join('alice');
    join('bob');
    nextMinute();
    expect((await call(env, 'alice', 'GET', `/v1/documents/${id}`)).status).toBe(404);
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
  });

  it('lets only an interactive person choose Workspace visibility, and grants members only', async () => {
    const { env } = setup();
    join('alice');
    const made = await mcp(env, 'alice', {
      action: 'create',
      spec: spec(),
      workspaceId: WORKSPACE,
    });
    expect(made.document).toMatchObject({ visibility: 'restricted', owner: { kind: 'workspace' } });
    expect(
      (await grant(env, 'alice', made.document.documentId, 'mallory', 'viewer')).body,
    ).toMatchObject({
      code: 'DOC_BAD_REQUEST',
    });
  });
});

describe('document access: transfer', () => {
  it('moves to a Workspace as restricted, keeping history and suspending grants and shares', async () => {
    const { env } = setup();
    world.policy = { linkShares: true };
    join('alice');
    join('bob');
    const id = await create(env, 'alice');
    await call(env, 'alice', 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      spec: spec('Second'),
    });
    await grant(env, 'alice', id, 'bob', 'editor');
    const shareId = await share(env, 'alice', id);
    expect((await call(env, 'carol', 'GET', `/v1/documents/${id}/shares/${shareId}`)).status).toBe(
      200,
    );

    const moved = await transfer(env, 'alice', id, { kind: 'workspace', workspaceId: WORKSPACE });
    expect(moved.body.document).toMatchObject({
      visibility: 'restricted',
      owner: { kind: 'workspace', workspaceId: WORKSPACE },
      headRevision: 2,
    });
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
    expect((await call(env, 'carol', 'GET', `/v1/documents/${id}/shares/${shareId}`)).status).toBe(
      404,
    );
    expect((await call(env, 'alice', 'GET', '/v1/documents')).body.documents).toEqual([]);
    expect(
      (await call(env, 'alice', 'GET', `/v1/documents?workspaceId=${WORKSPACE}`)).body.documents,
    ).toHaveLength(1);
    expect(
      (await call(env, 'alice', 'GET', `/v1/documents/${id}/revisions`)).body.revisions,
    ).toHaveLength(2);

    // Confirming brings each back, one at a time.
    await grant(env, 'alice', id, 'bob', 'editor');
    await call(env, 'alice', 'POST', `/v1/documents/${id}/shares/${shareId}/confirm`, {
      confirm: true,
    });
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(200);
    expect((await call(env, 'carol', 'GET', `/v1/documents/${id}/shares/${shareId}`)).status).toBe(
      200,
    );
  });

  it('leaves a Workspace only when policy allows, and then the Workspace loses it', async () => {
    const { env } = setup();
    join('alice');
    join('admin', { admin: true });
    const id = await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    expect((await transfer(env, 'alice', id, { kind: 'personal' })).body).toMatchObject({
      code: 'DOC_FORBIDDEN',
      reason: 'policy',
    });
    world.policy = { personalExport: true };
    nextMinute();
    expect((await transfer(env, 'alice', id, { kind: 'personal' })).status).toBe(200);
    expect((await call(env, 'admin', 'GET', `/v1/documents/${id}`)).status).toBe(404);
    expect(
      (await call(env, 'admin', 'GET', `/v1/documents?workspaceId=${WORKSPACE}`)).body.documents,
    ).toEqual([]);
    expect((await call(env, 'alice', 'GET', '/v1/documents')).body.documents).toHaveLength(1);
  });

  it('asks for confirmation and refuses a Workspace the caller does not belong to', async () => {
    const { env } = setup();
    join('mallory', { workspace: 'mallory-team' });
    const id = await create(env, 'alice');
    const owner = { kind: 'workspace', workspaceId: 'mallory-team' };
    expect(
      (await call(env, 'alice', 'POST', `/v1/documents/${id}/transfer`, { owner })).body,
    ).toMatchObject({
      code: 'DOC_BAD_REQUEST',
    });
    expect((await transfer(env, 'alice', id, owner)).body).toMatchObject({ reason: 'not_member' });
    expect((await call(env, 'alice', 'GET', `/v1/documents/${id}`)).body.document.owner).toEqual({
      kind: 'personal',
    });
  });
});

describe('document access: changes to who may see a document', () => {
  const changes = {
    transfer: ['transfer', { owner: { kind: 'personal' } }],
    grant: ['grants', { userId: 'bob', role: 'viewer' }],
    visibility: ['visibility', { visibility: 'workspace' }],
    share: ['shares', {}],
    'confirm-share': ['shares/:share/confirm', {}],
  } as const;

  /** Alice's Workspace document with a share to confirm, her membership just cached. */
  async function cached(change: keyof typeof changes) {
    world.policy = { linkShares: true, personalExport: true };
    const { env } = setup();
    join('alice');
    join('bob');
    const id = await create(env, 'alice');
    const shareId = await share(env, 'alice', id);
    await transfer(env, 'alice', id, { kind: 'workspace', workspaceId: WORKSPACE });
    nextMinute();
    expect((await call(env, 'alice', 'GET', `/v1/documents/${id}`)).status).toBe(200);
    const [path, body] = changes[change];
    const act = () =>
      call(env, 'alice', 'POST', `/v1/documents/${id}/${path.replace(':share', shareId)}`, {
        ...body,
        confirm: true,
      });
    return { env, id, act };
  }

  for (const change of Object.keys(changes) as (keyof typeof changes)[]) {
    it(`${change}: is refused to a member removed inside the cache time`, async () => {
      const { env, id, act } = await cached(change);
      later(1000);
      leave('alice');
      later(20_000);
      // A read may still be answered from the cache.
      expect((await call(env, 'alice', 'GET', `/v1/documents/${id}`)).status).toBe(200);
      expect((await act()).status).toBe(404);
    });

    it(`${change}: is refused while membership cannot be looked up`, async () => {
      const { act } = await cached(change);
      later(20_000);
      world.membershipDown = true;
      expect((await act()).body.code).toBe('DOC_UNAVAILABLE');
    });

    it(`${change}: costs one lookup for each membership it turns on`, async () => {
      const { act } = await cached(change);
      later(20_000);
      world.lookups = [];
      expect((await act()).status).toBeLessThan(300);
      // The caller, and the member a grant names.
      const asked = change === 'grant' ? ['alice', 'bob'] : ['alice'];
      expect(world.lookups).toEqual(asked.map((user) => `${WORKSPACE}/${user}`));
    });
  }
});

describe('document access: revoking while membership cannot be asked', () => {
  /** Alice's Workspace-visible document that bob reads, both memberships just cached. */
  async function shared() {
    world.policy = { linkShares: true };
    const { env, limits } = setup();
    join('alice');
    join('bob');
    const id = await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    await grant(env, 'alice', id, 'bob', 'viewer');
    const shareId = await share(env, 'alice', id);
    const at = `/v1/documents/${id}`;
    nextMinute();
    for (const user of ['alice', 'bob'] as const) {
      expect((await call(env, user, 'GET', at)).status).toBe(200);
    }
    const visibility = (value: string) =>
      call(env, 'alice', 'POST', `${at}/visibility`, { visibility: value, confirm: true });
    const revoke = () => call(env, 'alice', 'DELETE', `${at}/grants/bob`);
    return { env, limits, id, at, shareId, visibility, revoke };
  }

  const cases = {
    'during an outage': (_limits: { 'auth-ip': { allowance: number } }) => {
      world.membershipDown = true;
    },
    'over the lookup limit': (limits: { 'auth-ip': { allowance: number } }) => {
      limits['auth-ip'].allowance = 0;
    },
  };

  for (const [when, cut] of Object.entries(cases)) {
    it(`makes a document restricted ${when}`, async () => {
      const { limits, visibility } = await shared();
      later(5000);
      cut(limits);
      expect((await visibility('restricted')).body.document?.visibility).toBe('restricted');
    });

    it(`keeps revoking after a change was refused ${when}`, async () => {
      const { env, limits, at, shareId, revoke } = await shared();
      later(5000);
      cut(limits);
      expect(
        (await grant(env, 'alice', at.split('/').pop() as string, 'bob', 'editor')).status,
      ).toBe(503);
      expect((await revoke()).status).toBe(200);
      expect((await call(env, 'alice', 'DELETE', `${at}/shares/${shareId}`)).status).toBe(200);
      expect((await call(env, 'alice', 'DELETE', at)).status).toBe(200);
    });

    it(`refuses to widen a document ${when}, and says so for a no-op only if it must`, async () => {
      const { limits, visibility } = await shared();
      expect((await visibility('restricted')).status).toBe(200);
      later(5000);
      cut(limits);
      expect((await visibility('workspace')).status).toBe(503);
      expect((await visibility('restricted')).status).toBe(200);
    });

    it(`answers a visibility request that changes nothing ${when}`, async () => {
      const { limits, visibility } = await shared();
      later(5000);
      cut(limits);
      expect((await visibility('workspace')).status).toBe(200);
    });
  }

  it('looks the caller up afresh only for a visibility change that widens', async () => {
    const { visibility } = await shared();
    later(5000);
    world.lookups = [];
    await visibility('workspace');
    await visibility('restricted');
    expect(world.lookups).toEqual([]);
    await visibility('workspace');
    expect(world.lookups).toEqual([`${WORKSPACE}/alice`]);
  });

  it('replaces the cached answer at once when AgentKit says the person left', async () => {
    const { env, at, visibility } = await shared();
    later(5000);
    leave('alice');
    expect((await grant(env, 'alice', at.split('/').pop() as string, 'bob', 'editor')).status).toBe(
      404,
    );
    expect((await visibility('restricted')).status).toBe(404);
  });

  it('does not let changes use up the lookups that revoking needs', async () => {
    const { env, limits, at, revoke } = await shared();
    const id = at.split('/').pop() as string;
    limits['auth-ip'].allowance = 8;
    let refused = false;
    for (let n = 0; n < 12 && !refused; n += 1) {
      refused = (await grant(env, 'alice', id, 'bob', n % 2 ? 'viewer' : 'editor')).status === 503;
    }
    expect(refused).toBe(true);
    // Past the cache time, so revoking has to ask again.
    nextMinute();
    expect((await revoke()).status).toBe(200);
  });
});

describe('document access: bringing a deleted document back', () => {
  async function deleted() {
    const { env } = setup();
    join('alice');
    join('bob');
    const id = await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    const at = `/v1/documents/${id}`;
    expect((await call(env, 'alice', 'DELETE', at)).status).toBe(200);
    const undelete = () => call(env, 'alice', 'POST', `${at}/undelete`, {});
    return { env, at, undelete };
  }

  it('is refused to a manager who has just left the Workspace', async () => {
    const { env, at, undelete } = await deleted();
    leave('alice');
    later(30_000);
    expect((await undelete()).status).toBe(404);
    expect((await call(env, 'bob', 'GET', at)).status).toBe(404);
  });

  it('is refused while membership cannot be checked', async () => {
    const { env, at, undelete } = await deleted();
    world.membershipDown = true;
    later(30_000);
    expect((await undelete()).status).toBe(503);
    world.membershipDown = false;
    nextMinute();
    expect((await call(env, 'bob', 'GET', at)).status).toBe(404);
  });

  it('asks nothing for a Personal document', async () => {
    const { env } = setup();
    const at = `/v1/documents/${await create(env, 'alice')}`;
    await call(env, 'alice', 'DELETE', at);
    world.membershipDown = true;
    world.lookups = [];
    expect((await call(env, 'alice', 'POST', `${at}/undelete`, {})).status).toBe(200);
    expect(world.lookups).toEqual([]);
  });
});

describe('document access: link shares', () => {
  it('opens for a signed-in holder until it is revoked or expires', async () => {
    const { env } = setup();
    const id = await create(env, 'alice');
    const shareId = await share(env, 'alice', id);
    const path = `/v1/documents/${id}/shares/${shareId}`;
    await call(env, 'alice', 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      spec: spec('Later'),
    });

    const opened = await call(env, 'bob', 'GET', path);
    expect(opened.body).toMatchObject({ revision: 1 });
    expect(opened.body.spec.blocks[0].text).toBe('First draft');
    // The share is that one revision, not the document.
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
    const anonymous = await handleRequest(new Request(`${ORIGIN}${path}`), env, clock.now);
    expect(anonymous.status).toBe(401);

    expect((await call(env, 'alice', 'DELETE', path)).status).toBe(200);
    expect((await call(env, 'bob', 'GET', path)).status).toBe(404);

    const second = await share(env, 'alice', id);
    later(31 * 86_400_000);
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}/shares/${second}`)).status).toBe(
      404,
    );
  });

  it('needs Workspace policy, and dies with the policy or its creator’s membership', async () => {
    const { env } = setup();
    join('alice');
    const id = await create(env, 'alice', { workspaceId: WORKSPACE });
    expect(
      (await call(env, 'alice', 'POST', `/v1/documents/${id}/shares`, { confirm: true })).body,
    ).toMatchObject({
      reason: 'policy',
    });
    world.policy = { linkShares: true };
    nextMinute();
    const path = `/v1/documents/${id}/shares/${await share(env, 'alice', id)}`;
    expect((await call(env, 'bob', 'GET', path)).status).toBe(200);
    world.policy = {};
    nextMinute();
    expect((await call(env, 'bob', 'GET', path)).status).toBe(404);
    world.policy = { linkShares: true };
    leave('alice');
    nextMinute();
    expect((await call(env, 'bob', 'GET', path)).status).toBe(404);
  });
});

describe('document access: audit and stored documents', () => {
  it('records hash-chained events without content', async () => {
    const { env } = setup();
    const id = await create(env, 'alice');
    await grant(env, 'alice', id, 'bob', 'editor');
    await mcp(env, 'bob', {
      action: 'patch',
      documentId: id,
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@intro/text', value: 'Agent text' }],
    });
    const trail = await call(env, 'alice', 'GET', `/v1/documents/${id}/audit`);
    const events = [...trail.body.events].reverse();
    expect(
      events.map((event: Answer) => [event.action, event.actor.userId, event.actor.via]),
    ).toEqual([
      ['create', 'alice', 'user'],
      ['grant', 'alice', 'user'],
      ['write', 'bob', 'agent'],
    ]);
    events.forEach((event: Answer, index: number) => {
      expect(event.prevHash).toBe(index === 0 ? '' : events[index - 1].hash);
    });
    expect(JSON.stringify(trail.body)).not.toMatch(/Acquisition|First draft|Agent text|bearer-of/u);
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}/audit`)).body).toMatchObject({
      reason: 'role',
    });
  });

  it('reads a document stored before ownership existed as its owner’s restricted document', async () => {
    const { env, documents } = setup();
    const id = await create(env, 'alice');
    const storage = documents.objects.get(id)?.storage;
    // The earlier record had none of the optional fields and no audit chain.
    const meta = (await storage?.get<Record<string, unknown>>('meta')) ?? {};
    expect(Object.keys(meta)).not.toEqual(expect.arrayContaining(['grants', 'managers', 'shares']));
    for (const key of [...(storage?.data.keys() ?? [])])
      if (key.startsWith('audit')) await storage?.delete(key);
    documents.evict(id);

    expect((await call(env, 'alice', 'GET', `/v1/documents/${id}`)).body).toMatchObject({
      role: 'manager',
    });
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
    expect((await grant(env, 'alice', id, 'bob', 'viewer')).status).toBe(200);
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(200);
  });
});
