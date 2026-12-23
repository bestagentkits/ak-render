/**
 * The refusals a policy change could silently drop, each on the real route:
 * OAuth access tokens, agent tools, viewers and Workspace Admins.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '../../apps/cloud/src/auth.js';
import type { DocumentsEnv } from '../../apps/cloud/src/document-contract.js';
import { callerOf, createFromSpec, importBundle } from '../../apps/cloud/src/document-service.js';
import {
  call,
  clock,
  create,
  join,
  leave,
  mcp,
  nextMinute,
  oauthToken,
  resetWorld,
  setup,
  spec,
  WORKSPACE,
  world,
} from './support/cloud-document-world.js';

beforeEach(resetWorld);
afterEach(() => {
  vi.unstubAllGlobals();
});

const toWorkspace = { kind: 'workspace', workspaceId: WORKSPACE };

describe('an OAuth access token', () => {
  it('reads and writes, and manages nothing', async () => {
    const { env } = setup();
    join('alice');
    const id = await create(env, 'alice');
    const oauth = { bearer: await oauthToken('alice') };
    expect((await call(env, oauth, 'GET', `/v1/documents/${id}`)).status).toBe(200);
    const written = await call(env, oauth, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      spec: spec('From a client app'),
    });
    expect(written.status).toBe(201);

    const attempts: [string, string, unknown?][] = [
      ['POST', `/${id}/grants`, { userId: 'bob', role: 'viewer', confirm: true }],
      ['POST', `/${id}/shares`, { confirm: true }],
      ['POST', `/${id}/transfer`, { owner: toWorkspace, confirm: true }],
      ['DELETE', `/${id}`],
    ];
    for (const [method, path, body] of attempts) {
      const refused = await call(env, oauth, method, `/v1/documents${path}`, body);
      expect(refused.body, `${method} ${path}`).toMatchObject({
        code: 'DOC_FORBIDDEN',
        reason: 'agent_not_allowed',
      });
    }
  });

  it('cannot choose Workspace visibility at create or import', async () => {
    const { env } = setup();
    join('alice');
    const oauth = { bearer: await oauthToken('alice') };
    const chosen = { workspaceId: WORKSPACE, visibility: 'workspace' };
    const made = await call(env, oauth, 'POST', '/v1/documents', { spec: spec(), ...chosen });
    expect(made.body).toMatchObject({ code: 'DOC_FORBIDDEN', reason: 'agent_not_allowed' });

    const id = await create(env, 'alice');
    const { bundle } = (await call(env, 'alice', 'GET', `/v1/documents/${id}/export`)).body;
    const imported = await call(env, oauth, 'POST', '/v1/documents/import', { bundle, ...chosen });
    expect(imported.body).toMatchObject({ code: 'DOC_FORBIDDEN', reason: 'agent_not_allowed' });
  });

  it('loses a Workspace document with the membership', async () => {
    const { env } = setup();
    join('alice');
    join('bob');
    world.policy = { memberRole: 'viewer' };
    const id = await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    const oauth = { bearer: await oauthToken('bob') };
    expect((await call(env, oauth, 'GET', `/v1/documents/${id}`)).status).toBe(200);
    leave('bob');
    nextMinute();
    expect((await call(env, oauth, 'GET', `/v1/documents/${id}`)).status).toBe(404);
    expect((await mcp(env, oauth, { action: 'get', documentId: id })).code).toBe('DOC_NOT_FOUND');
  });
});

describe('who may choose Workspace visibility', () => {
  const principal = (scopes: string[]) =>
    ({ subject: 'alice', userId: 'alice', scopes }) as unknown as Principal;
  const actor = { userId: 'alice', via: 'user', client: 'rest' } as const;
  const args = { spec: spec(), workspaceId: WORKSPACE, visibility: 'workspace' };

  it.each([
    ['an agent tool', ['render', 'share'], 'mcp', 'agent_not_allowed'],
    ['a caller without the share grant', ['render'], 'rest', 'scope'],
  ] as const)('refuses %s', async (_who, scopes, surface, reason) => {
    const { env } = setup();
    join('alice');
    const caller = callerOf(principal([...scopes]), surface);
    const bound = env as DocumentsEnv;
    const made = await createFromSpec(bound, caller, actor, args, clock.now.getTime());
    expect(made.body).toMatchObject({ code: 'DOC_FORBIDDEN', reason });
    const bundle = { schema: 'ak-render.document-export/v1', revisions: [], bodies: {} };
    const imported = await importBundle(
      bound,
      caller,
      actor,
      { ...args, bundle },
      clock.now.getTime(),
    );
    expect(imported.status).toBeGreaterThanOrEqual(400);
  });
});

describe('a viewer', () => {
  it('cannot restore or undo over REST or MCP', async () => {
    const { env } = setup();
    join('alice');
    join('carol');
    world.policy = { memberRole: 'viewer' };
    const id = await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    await call(env, 'alice', 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      spec: spec('Second'),
    });

    const restored = await call(env, 'carol', 'POST', `/v1/documents/${id}/restore`, {
      baseRevision: 2,
      revision: 1,
    });
    const answers = [
      restored.body,
      await mcp(env, 'carol', { action: 'restore', documentId: id, baseRevision: 2, revision: 1 }),
      await mcp(env, 'carol', { action: 'undo', documentId: id, baseRevision: 2 }),
    ];
    for (const refused of answers)
      expect(refused).toMatchObject({ code: 'DOC_FORBIDDEN', reason: 'role' });
    expect(
      (await call(env, 'alice', 'GET', `/v1/documents/${id}`)).body.document.headRevision,
    ).toBe(2);
  });

  it('exports only where the Workspace lets viewers', async () => {
    const { env } = setup();
    join('alice');
    join('bob');
    join('carol');
    world.policy = { memberRole: 'viewer', viewerExport: false };
    const id = await create(env, 'alice', { workspaceId: WORKSPACE, visibility: 'workspace' });
    const refused = await call(env, 'carol', 'GET', `/v1/documents/${id}/export`);
    expect(refused.body).toMatchObject({ code: 'DOC_FORBIDDEN', reason: 'policy' });
    expect((await mcp(env, 'carol', { action: 'export', documentId: id })).code).toBe(
      'DOC_FORBIDDEN',
    );
    await call(env, 'alice', 'POST', `/v1/documents/${id}/grants`, {
      userId: 'bob',
      role: 'editor',
      confirm: true,
    });
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}/export`)).status).toBe(200);
  });
});

describe('a Workspace Admin under the default policy', () => {
  it.each([
    ['no role on the document', 'restricted', 'metadata_only'],
    ['a viewer role on the document', 'workspace', 'role'],
  ])('cannot delete or undelete with %s', async (_case, visibility, reason) => {
    const { env } = setup();
    join('alice');
    join('admin', { admin: true });
    const id = await create(env, 'alice', { workspaceId: WORKSPACE, visibility });
    const removed = await call(env, 'admin', 'DELETE', `/v1/documents/${id}`);
    expect(removed.body).toMatchObject({ code: 'DOC_FORBIDDEN', reason });
    expect((await call(env, 'alice', 'DELETE', `/v1/documents/${id}`)).status).toBe(200);
    const undone = await call(env, 'admin', 'POST', `/v1/documents/${id}/undelete`, {});
    expect(undone.body).toMatchObject({ code: 'DOC_FORBIDDEN', reason });
  });
});
