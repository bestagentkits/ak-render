/** Who may read and write a hosted document, seen through the Cloud Docs client. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../apps/cloud/src/bindings.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { createCloudDocumentStore } from '../../src/cloud/cloud-document-store.js';
import { createCloudDocumentsClient } from '../../src/cloud/cloud-documents-client.js';
import {
  call,
  clock,
  join,
  leave,
  nextMinute,
  oauthToken,
  resetWorld,
  setup,
  tokenOf,
  type User,
  WORKSPACE,
  world,
} from './support/cloud-document-world.js';
import { ORIGIN } from './support/cloud-worker-harness.js';

// Real compiles and the real Worker: slow runners need more than the default.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const PERSON = { kind: 'person' } as const;
const note = (text: string) => ({
  version: 1,
  meta: { title: 'Plan' },
  blocks: [{ type: 'text', id: 'intro', text }],
});

beforeEach(resetWorld);
afterEach(() => vi.unstubAllGlobals());

const storeFor = (env: Env, token: string, workspaceId?: string) =>
  createCloudDocumentStore(
    createCloudDocumentsClient({
      baseUrl: ORIGIN,
      token,
      fetch: async (url, init) => handleRequest(new Request(url, init), env, clock.now),
    }),
    workspaceId === undefined ? {} : { workspaceId },
  );

const device = (env: Env, user: User) => storeFor(env, tokenOf(user), WORKSPACE);

async function made(env: Env) {
  join('alice');
  join('bob');
  const result = await device(env, 'alice').create(note('first'));
  if (!result.ok) throw new Error(result.message);
  return result.document.id;
}

const wireId = async (env: Env) => {
  const page = await call(env, 'alice', 'GET', `/v1/documents?workspaceId=${WORKSPACE}`);
  return page.body.documents[0].documentId as string;
};

describe('Workspace access', () => {
  it('keeps a new Workspace document restricted', async () => {
    const { env } = setup();
    const id = await made(env);
    expect(await device(env, 'bob').list()).toEqual([]);
    expect(await device(env, 'bob').load(id)).toMatchObject({
      ok: false,
      code: 'DOCUMENT_NOT_FOUND',
    });
  });

  it('ends a granted editor’s access in mid-edit and writes nothing', async () => {
    const { env } = setup();
    const id = await made(env);
    const wire = await wireId(env);
    const granted = await call(env, 'alice', 'POST', `/v1/documents/${wire}/grants`, {
      userId: 'bob',
      role: 'editor',
      confirm: true,
    });
    expect(granted.status, JSON.stringify(granted.body)).toBeLessThan(300);
    const bob = device(env, 'bob');
    await bob.load(id);

    leave('bob');
    nextMinute();
    expect(
      await bob.save({ id, spec: note('from bob'), baseRevision: '1', actor: PERSON }),
    ).toMatchObject({ ok: false, code: 'DOCUMENT_NOT_FOUND' });
    expect(await device(env, 'alice').load(id)).toMatchObject({
      ok: true,
      document: { revision: { id: '1' } },
    });
  });

  it('asks to try again while membership is unknown, and never answers with no documents', async () => {
    const { env } = setup();
    await made(env);
    nextMinute();
    world.membershipDown = true;
    await expect(device(env, 'alice').list()).rejects.toMatchObject({
      code: 'DOC_UNAVAILABLE',
      message: expect.stringMatching(/try again/iu),
    });
  });

  it('accepts a delegated access token and hides another person’s document from it', async () => {
    const { env } = setup();
    const own = await storeFor(env, tokenOf('alice')).create(note('first'));
    if (!own.ok) throw new Error(own.message);
    const id = own.document.id;
    const delegated = storeFor(env, await oauthToken('alice'));
    expect(await delegated.load(id)).toMatchObject({ ok: true, document: { id } });
    expect(await storeFor(env, await oauthToken('mallory')).load(id)).toMatchObject({
      ok: false,
      code: 'DOCUMENT_NOT_FOUND',
    });
  });
});
