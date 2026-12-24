/**
 * Recovering a Workspace document nobody manages: a Workspace Admin appoints a
 * member as its manager, without reading it and never themselves.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeDocument } from '../../apps/cloud/src/document-policy.js';
import { parseMembership } from '../../apps/cloud/src/workspace-membership.js';
import {
  call,
  create,
  join,
  leave,
  nextMinute,
  oauthToken,
  resetWorld,
  SECRET_TITLE,
  setup,
  type User,
  WORKSPACE,
  world,
} from './support/cloud-document-world.js';

beforeEach(resetWorld);
afterEach(() => {
  vi.unstubAllGlobals();
});

/** A document whose only manager has left the Workspace. */
async function orphaned() {
  const { env } = setup();
  join('alice');
  join('bob');
  join('admin', { admin: true });
  const id = await create(env, 'alice', { workspaceId: WORKSPACE });
  leave('alice');
  nextMinute();
  const appoint = (
    by: User | { bearer: string },
    userId: string,
    extra: object = { confirm: true },
  ) => call(env, by, 'POST', `/v1/documents/${id}/managers`, { userId, ...extra });
  return { env, id, appoint };
}

describe('appointing a manager', () => {
  it('is refused while the document still has a manager', async () => {
    world.policy = { adminMayAppointManagers: true };
    const { env } = setup();
    join('alice');
    join('bob');
    join('admin', { admin: true });
    const id = await create(env, 'alice', { workspaceId: WORKSPACE });
    const appoint = (userId: string) =>
      call(env, 'admin', 'POST', `/v1/documents/${id}/managers`, { userId, confirm: true });
    for (const userId of ['bob', 'alice']) {
      expect((await appoint(userId)).body).toMatchObject({
        code: 'DOC_FORBIDDEN',
        reason: 'managed',
      });
    }
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
  });

  it('is refused once the appointed manager holds the document', async () => {
    world.policy = { adminMayAppointManagers: true };
    const { appoint } = await orphaned();
    join('carol');
    expect((await appoint('admin', 'bob')).status).toBe(200);
    expect((await appoint('admin', 'carol')).body.reason).toBe('managed');
  });

  it('is refused while a manager membership cannot be checked', async () => {
    world.policy = { adminMayAppointManagers: true };
    const { env, id, appoint } = await orphaned();
    world.onMembership = async (_workspace, user) =>
      user === 'alice' ? new Response('', { status: 500 }) : undefined;
    const refused = await appoint('admin', 'bob');
    expect(refused.status).toBe(503);
    expect(refused.body.reason).toBe('workspace_membership_unknown');
    world.onMembership = undefined;
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
  });

  it('cannot go around a former manager who has just rejoined', async () => {
    world.policy = { adminMayAppointManagers: true };
    const { env, id, appoint } = await orphaned();
    join('carol');
    // A refused attempt leaves "alice is not a member" in the lookup cache.
    expect((await appoint('admin', 'alice')).body.code).toBe('DOC_BAD_REQUEST');
    join('alice');
    expect((await appoint('admin', 'bob')).body.reason).toBe('managed');
    // Rejoining gives nothing back by itself; only they can be appointed.
    expect((await call(env, 'alice', 'GET', `/v1/documents/${id}`)).status).toBe(404);
    expect((await appoint('admin', 'alice')).status).toBe(200);
    expect((await call(env, 'alice', 'GET', `/v1/documents/${id}`)).body.role).toBe('manager');
  });

  it('lets an Admin who rejoined as the former manager appoint another member', async () => {
    world.policy = { adminMayAppointManagers: true };
    const { env } = setup();
    join('admin', { admin: true });
    join('bob');
    const id = await create(env, 'admin', { workspaceId: WORKSPACE });
    leave('admin');
    nextMinute();
    join('admin', { admin: true });
    nextMinute();
    const appoint = (userId: string) =>
      call(env, 'admin', 'POST', `/v1/documents/${id}/managers`, { userId, confirm: true });
    const own = await appoint('admin');
    expect([own.status, own.body.reason]).toEqual([403, 'self']);
    expect((await appoint('bob')).status).toBe(200);
  });

  it('is off while AgentKit sends no policy', async () => {
    const { appoint } = await orphaned();
    expect((await appoint('admin', 'bob')).body).toMatchObject({
      code: 'DOC_FORBIDDEN',
      reason: 'policy',
    });
  });

  it('recovers an orphaned document without the Admin reading it', async () => {
    world.policy = { adminMayAppointManagers: true };
    const { env, id, appoint } = await orphaned();
    const appointed = await appoint('admin', 'bob');
    expect(appointed.status, JSON.stringify(appointed.body)).toBe(200);
    expect(appointed.body).toMatchObject({ access: 'metadata', document: { documentId: id } });
    expect(JSON.stringify(appointed.body)).not.toContain(SECRET_TITLE);
    const seen = await call(env, 'admin', 'GET', `/v1/documents/${id}`);
    expect(seen.body.access).toBe('metadata');
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).body.role).toBe('manager');
    const trail = await call(env, 'bob', 'GET', `/v1/documents/${id}/audit?limit=1`);
    expect(trail.body.events[0]).toMatchObject({ action: 'manager.appoint', target: 'bob' });
  });

  it('refuses the Admin themself, non-members, unconfirmed and agent requests', async () => {
    world.policy = { adminMayAppointManagers: true };
    const { env, id, appoint } = await orphaned();
    expect((await appoint('admin', 'admin')).body).toMatchObject({
      code: 'DOC_FORBIDDEN',
      reason: 'self',
    });
    expect((await appoint('admin', 'mallory')).body.code).toBe('DOC_BAD_REQUEST');
    expect((await appoint('admin', 'alice')).body.code).toBe('DOC_BAD_REQUEST');
    expect((await appoint('admin', 'bob', {})).body.code).toBe('DOC_BAD_REQUEST');
    const oauth = { bearer: await oauthToken('admin') };
    expect((await appoint(oauth, 'bob')).body).toMatchObject({
      code: 'DOC_FORBIDDEN',
      reason: 'agent_not_allowed',
    });
    expect((await call(env, 'bob', 'GET', `/v1/documents/${id}`)).status).toBe(404);
  });

  it('is refused by the policy to an agent tool and without the share grant', () => {
    const document = {
      owner: { kind: 'workspace' as const, workspaceId: WORKSPACE },
      visibility: 'restricted' as const,
    };
    const policy = parseMembership({
      schemaVersion: 1,
      member: true,
      roles: ['member', 'admin'],
      memberSince: '2026-01-01T00:00:00Z',
      policy: { adminMayAppointManagers: true },
    });
    const ask = (surface: 'rest' | 'mcp', share: boolean) =>
      authorizeDocument({ userId: 'admin', surface, share }, 'appoint', document, policy);
    expect(ask('mcp', true)).toMatchObject({ reason: 'agent_not_allowed' });
    expect(ask('rest', false)).toMatchObject({ reason: 'scope' });
    expect(ask('rest', true)).toMatchObject({ ok: true, access: 'metadata' });
  });

  it('is for Admins only, and only inside a Workspace', async () => {
    world.policy = { adminMayAppointManagers: true };
    const { env, appoint } = await orphaned();
    expect((await appoint('bob', 'admin')).status).toBe(404);
    expect((await appoint('mallory', 'bob')).status).toBe(404);
    const personal = await create(env, 'bob');
    const refused = await call(env, 'admin', 'POST', `/v1/documents/${personal}/managers`, {
      userId: 'bob',
      confirm: true,
    });
    expect(refused.status).toBe(404);
  });
});
