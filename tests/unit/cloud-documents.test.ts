/**
 * Persistent documents (ADR 0006) through the Worker's real routing, auth and
 * rate limits, with in-memory Durable Object namespaces running the real
 * `DocumentObject` and `DocumentOwnerObject`, and an in-memory R2 bucket for
 * spec bodies.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../apps/cloud/src/bindings.js';
import {
  DOCUMENT_ID_PATTERN,
  DOCUMENT_LIMITS,
  newDocumentId,
} from '../../apps/cloud/src/document-contract.js';
import { documentDiff } from '../../apps/cloud/src/document-diff.js';
import { DocumentObject } from '../../apps/cloud/src/document-object.js';
import { DocumentOwnerObject } from '../../apps/cloud/src/document-owner-object.js';
import { authorizeDocument } from '../../apps/cloud/src/document-policy.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { REMOTE_TOOLS } from '../../apps/cloud/src/remote-mcp-endpoint.js';
import type { JsonValue } from '../../src/json.js';
import { patch } from '../../src/spec/patch.js';
import { FakeNamespace } from './support/cloud-live-harness.js';
import {
  activeEntitlements,
  FakeR2,
  harness,
  ORIGIN,
  TOKEN,
} from './support/cloud-worker-harness.js';

const OTHER_TOKEN = 'other-tenant-bearer-token';
const LICENSE_TOKEN = 'license-only-bearer-token';
// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely typed JSON answers.
type Answer = Record<string, any>;

const clock = { now: new Date('2026-12-20T12:00:00.000Z') };

const block = (id: string, text = `Block ${id}`) => ({ type: 'text', id, text });
const spec = (...blocks: object[]) => ({ title: 'Quarterly notes', blocks });

function setup(options: { enabled?: boolean; bound?: boolean } = {}) {
  const h = harness();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      const body = auth.endsWith(OTHER_TOKEN)
        ? activeEntitlements('user-2')
        : auth.endsWith(LICENSE_TOKEN)
          ? { ...activeEntitlements(), userId: null }
          : activeEntitlements('user-1');
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  const documents = new FakeNamespace(
    () => h.env,
    (state, env) => new DocumentObject(state, env, () => clock.now),
  );
  const owners = new FakeNamespace(
    () => h.env,
    (state, env) => new DocumentOwnerObject(state, env, () => clock.now),
  );
  const bodies = new FakeR2();
  if (options.enabled !== false) h.env.DOCUMENTS_ENABLED = '1';
  if (options.bound !== false) {
    h.env.DOCUMENTS = documents;
    h.env.DOCUMENT_OWNERS = owners;
    h.env.DOCUMENT_BODIES = bodies;
  }
  return { ...h, documents, owners, bodies };
}

async function call(
  env: Env,
  method: string,
  path: string,
  body?: unknown,
  token: string | null = TOKEN,
) {
  const response = await handleRequest(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
    clock.now,
  );
  return { status: response.status, body: (await response.json()) as Answer };
}

async function create(
  env: Env,
  value: object = spec(block('intro'), block('body')),
  token = TOKEN,
) {
  const created = await call(
    env,
    'POST',
    '/v1/documents',
    { spec: value, summary: 'First draft' },
    token,
  );
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.document.documentId as string;
}

async function mcp(env: Env, args: Record<string, unknown>, token: string | null = TOKEN) {
  const response = await handleRequest(
    new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'document', arguments: args },
      }),
    }),
    env,
    clock.now,
  );
  const body = (await response.json()) as {
    result?: { isError?: boolean; content: { text: string }[] };
    error?: unknown;
  };
  const text = body.result?.content[0]?.text ?? JSON.stringify(body.error);
  return { isError: body.result?.isError === true, value: JSON.parse(text) as Answer };
}

async function listTools(env: Env): Promise<string[]> {
  const response = await handleRequest(
    new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }),
    env,
    clock.now,
  );
  const body = (await response.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((tool) => tool.name);
}

/** Fill the owner's document quota directly rather than create a hundred documents. */
async function fillOwnerQuota(owners: FakeNamespace<DocumentOwnerObject>, template: object) {
  const index = [...owners.objects.values()][0];
  const stored = (await index?.storage.get<{ documents: Record<string, object> }>('index')) ?? {
    documents: {},
  };
  for (let n = 0; n < DOCUMENT_LIMITS.documentsPerOwner; n += 1) {
    stored.documents[`doc_fill${n}`] = { ...template, documentId: `doc_fill${n}`, storedBytes: 0 };
  }
  await index?.storage.put('index', stored);
}

beforeEach(() => {
  clock.now = new Date('2026-12-20T12:00:00.000Z');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('documents: feature flag', () => {
  it('is a plain 404 and an unlisted tool without DOCUMENTS_ENABLED (production)', async () => {
    const { env, fetchMock } = setup({ enabled: false });
    for (const [method, path] of [
      ['POST', '/v1/documents'],
      ['GET', '/v1/documents'],
      ['GET', `/v1/documents/${newDocumentId()}`],
    ] as const) {
      const answer = await call(
        env,
        method,
        path,
        method === 'POST' ? { spec: spec(block('a')) } : undefined,
      );
      expect(answer).toEqual({
        status: 404,
        body: { code: 'NOT_FOUND', message: 'no such route' },
      });
    }
    expect(await listTools(env)).toEqual(REMOTE_TOOLS.map((tool) => tool.name));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists the document tool and answers DOC_UNAVAILABLE when enabled but unbound', async () => {
    const { env } = setup({ bound: false });
    expect(await listTools(env)).toContain('document');
    const answer = await call(env, 'GET', '/v1/documents');
    expect(answer.status).toBe(503);
    expect(answer.body.code).toBe('DOC_UNAVAILABLE');
    const tool = await mcp(env, { action: 'list' });
    expect(tool.isError).toBe(true);
    expect(tool.value.code).toBe('DOC_UNAVAILABLE');
  });

  it('reports the flagged surface hash at /v1/version, matching the committed manifest', async () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../schema/mcp-capabilities.json', import.meta.url), 'utf8'),
    ) as { surfaces: Record<string, { hash: string }> };
    const version = async (env: Env) =>
      (await (await handleRequest(new Request(`${ORIGIN}/v1/version`), env)).json()) as Record<
        string,
        unknown
      >;
    expect((await version(setup().env)).toolManifestHash).toBe(
      manifest.surfaces.remoteDocuments?.hash,
    );
    expect((await version(setup({ enabled: false }).env)).toolManifestHash).toBe(
      manifest.surfaces.remote?.hash,
    );
  });

  it('needs a bearer on every route and tool action', async () => {
    const { env } = setup();
    expect((await call(env, 'GET', '/v1/documents', undefined, null)).status).toBe(401);
    expect(
      (await call(env, 'POST', '/v1/documents', { spec: spec(block('a')) }, null)).status,
    ).toBe(401);
    const tool = await mcp(env, { action: 'list' }, null);
    expect(tool.value.code).toBe('UNAUTHENTICATED');
  });
});

describe('documents: create, read, list', () => {
  it('creates revision 1, stores a content-addressed body, and re-opens it from another session', async () => {
    const { env, bodies, documents } = setup();
    const id = await create(env);
    expect(id).toMatch(DOCUMENT_ID_PATTERN);
    expect([...bodies.objects.keys()]).toEqual([
      expect.stringMatching(new RegExp(`^doc/${id}/spec/[0-9a-f]{64}\\.json$`, 'u')),
    ]);

    // A new object instance over the same storage, as after an eviction.
    documents.evict(id);
    const got = await call(env, 'GET', `/v1/documents/${id}?spec=1`);
    expect(got.status).toBe(200);
    expect(got.body.document).toMatchObject({
      documentId: id,
      title: 'Quarterly notes',
      headRevision: 1,
      owner: { kind: 'personal' },
    });
    expect(got.body.document.owner).toEqual({ kind: 'personal' });
    expect(got.body.revision).toMatchObject({
      revision: 1,
      baseRevision: 0,
      kind: 'edit',
      summary: 'First draft',
      actor: { via: 'user', client: 'rest' },
    });
    expect(got.body.revision.actor.userId).toBeUndefined();
    expect(got.body.outline).toEqual([
      { key: 'intro', type: 'text' },
      { key: 'body', type: 'text' },
    ]);
    expect(got.body.spec).toEqual(spec(block('intro'), block('body')));

    // MCP sees the same document (another client, same account).
    const viaMcp = await mcp(env, { action: 'get', documentId: id });
    expect(viaMcp.isError).toBe(false);
    expect(viaMcp.value.document.headRevision).toBe(1);
    expect(viaMcp.value.spec).toBeUndefined();
  });

  it('refuses a spec that does not validate, and stores nothing', async () => {
    const { env, bodies } = setup();
    const answer = await call(env, 'POST', '/v1/documents', {
      spec: { blocks: [{ type: 'nope' }] },
    });
    expect(answer.status).toBe(422);
    expect(answer.body.code).toBe('DOC_REJECTED');
    expect(answer.body.diagnostics.length).toBeGreaterThan(0);
    expect(bodies.objects.size).toBe(0);
    expect((await call(env, 'GET', '/v1/documents')).body.documents).toEqual([]);
  });

  it('lists metadata only, newest first, with a cursor', async () => {
    const { env } = setup();
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      clock.now = new Date(Date.parse('2026-12-20T12:00:00.000Z') + index * 1000);
      ids.push(await create(env, spec(block(`b${index}`))));
    }
    const first = await call(env, 'GET', '/v1/documents?limit=2');
    expect(first.body.documents.map((doc: { documentId: string }) => doc.documentId)).toEqual([
      ids[4],
      ids[3],
    ]);
    expect(first.body.documents[0]).not.toHaveProperty('spec');
    const second = await call(
      env,
      'GET',
      `/v1/documents?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`,
    );
    expect(second.body.documents.map((doc: { documentId: string }) => doc.documentId)).toEqual([
      ids[2],
      ids[1],
    ]);
    const third = await call(
      env,
      'GET',
      `/v1/documents?limit=2&cursor=${encodeURIComponent(second.body.nextCursor)}`,
    );
    expect(third.body.documents.map((doc: { documentId: string }) => doc.documentId)).toEqual([
      ids[0],
    ]);
    expect(third.body.nextCursor).toBeUndefined();
  });

  it('replays a create with the same idempotencyKey and refuses a different request under it', async () => {
    const { env } = setup();
    const body = { spec: spec(block('a')), idempotencyKey: 'create-1' };
    const first = await call(env, 'POST', '/v1/documents', body);
    const again = await call(env, 'POST', '/v1/documents', body);
    expect(again.body.document.documentId).toBe(first.body.document.documentId);
    expect((await call(env, 'GET', '/v1/documents')).body.documents).toHaveLength(1);
    const other = await call(env, 'POST', '/v1/documents', {
      spec: spec(block('b')),
      idempotencyKey: 'create-1',
    });
    expect(other.status).toBe(400);
    expect(other.body.code).toBe('DOC_BAD_REQUEST');
  });

  it('still applies the owner quota when a create that failed is replayed under its key', async () => {
    const { env, owners, bodies } = setup();
    const existing = await create(env);
    const put = vi.spyOn(bodies, 'put').mockRejectedValueOnce(new Error('R2 is down'));
    const body = { spec: spec(block('retry')), idempotencyKey: 'create-retry' };
    const failed = await call(env, 'POST', '/v1/documents', body);
    expect(failed.status).toBe(503);
    expect(failed.body.code).toBe('DOC_UNAVAILABLE');
    put.mockRestore();

    const index = [...owners.objects.values()][0];
    const stored = await index?.storage.get<{ documents: Record<string, object> }>('index');
    await fillOwnerQuota(owners, stored?.documents[existing] ?? {});
    const replayed = await call(env, 'POST', '/v1/documents', body);
    expect(replayed.status).toBe(429);
    expect(replayed.body.code).toBe('DOC_QUOTA');
  });

  it('commits a replay of a failed create as one listed document', async () => {
    const { env, bodies } = setup();
    const put = vi.spyOn(bodies, 'put').mockRejectedValueOnce(new Error('R2 is down'));
    const body = { spec: spec(block('retry')), idempotencyKey: 'create-retry' };
    expect((await call(env, 'POST', '/v1/documents', body)).status).toBe(503);
    put.mockRestore();
    const replayed = await call(env, 'POST', '/v1/documents', body);
    expect(replayed.status).toBe(201);
    const listed = (await call(env, 'GET', '/v1/documents')).body.documents;
    expect(listed.map((entry: { documentId: string }) => entry.documentId)).toEqual([
      replayed.body.document.documentId,
    ]);
  });
});

describe('documents: owner scoping', () => {
  it('answers another tenant exactly like a missing document, on REST and MCP', async () => {
    const { env } = setup();
    const id = await create(env);
    const missing = await call(
      env,
      'GET',
      `/v1/documents/${newDocumentId()}`,
      undefined,
      OTHER_TOKEN,
    );
    for (const [method, path, body] of [
      ['GET', `/v1/documents/${id}`, undefined],
      ['GET', `/v1/documents/${id}/revisions`, undefined],
      ['GET', `/v1/documents/${id}/diff`, undefined],
      ['GET', `/v1/documents/${id}/export`, undefined],
      ['POST', `/v1/documents/${id}/revisions`, { baseRevision: 1, ops: [] }],
      ['POST', `/v1/documents/${id}/restore`, { baseRevision: 1, revision: 1 }],
      ['DELETE', `/v1/documents/${id}`, undefined],
      ['POST', `/v1/documents/${id}/undelete`, {}],
    ] as const) {
      const answer = await call(env, method, path, body, OTHER_TOKEN);
      expect(answer, `${method} ${path}`).toEqual(missing);
    }
    expect(missing).toEqual({
      status: 404,
      body: { ok: false, code: 'DOC_NOT_FOUND', message: 'no such document' },
    });
    expect(
      (await call(env, 'GET', '/v1/documents', undefined, OTHER_TOKEN)).body.documents,
    ).toEqual([]);
    for (const action of ['get', 'history', 'diff', 'export']) {
      const tool = await mcp(env, { action, documentId: id }, OTHER_TOKEN);
      expect(tool.isError, action).toBe(true);
      expect(tool.value.code, action).toBe('DOC_NOT_FOUND');
    }
    const write = await mcp(
      env,
      { action: 'patch', documentId: id, baseRevision: 1, ops: [] },
      OTHER_TOKEN,
    );
    expect(write.value.code).toBe('DOC_NOT_FOUND');
    // The owner's document is untouched.
    expect((await call(env, 'GET', `/v1/documents/${id}`)).body.document.headRevision).toBe(1);
  });

  it('refuses a license-only principal before any lookup', async () => {
    const { env, documents, owners } = setup();
    for (const [method, path] of [
      ['GET', '/v1/documents'],
      ['POST', '/v1/documents'],
      ['GET', `/v1/documents/${newDocumentId()}`],
      ['GET', '/v1/documents/not-an-id'],
    ] as const) {
      const answer = await call(
        env,
        method,
        path,
        method === 'POST' ? { spec: spec(block('a')) } : undefined,
        LICENSE_TOKEN,
      );
      expect(answer.status, path).toBe(403);
      expect(answer.body.code).toBe('DOC_FORBIDDEN');
    }
    expect(documents.objects.size).toBe(0);
    expect(owners.objects.size).toBe(0);
  });

  it('keeps the policy in one function: free tier and missing users are forbidden, strangers see nothing', () => {
    const doc = {
      owner: { kind: 'personal' as const, userId: 'user-1' },
      visibility: 'restricted' as const,
    };
    const as = (userId?: string, tier?: 'free') => ({
      surface: 'rest' as const,
      ...(userId === undefined ? {} : { userId }),
      ...(tier === undefined ? {} : { tier }),
    });
    expect(authorizeDocument(as(), 'list')).toMatchObject({ code: 'DOC_FORBIDDEN' });
    expect(authorizeDocument(as('user-1', 'free'), 'create')).toMatchObject({
      code: 'DOC_FORBIDDEN',
    });
    expect(authorizeDocument(as('user-1'), 'write', doc)).toEqual({
      ok: true,
      userId: 'user-1',
      role: 'manager',
      access: 'content',
    });
    expect(authorizeDocument(as('user-2'), 'read', doc)).toMatchObject({ code: 'DOC_NOT_FOUND' });
    expect(authorizeDocument(as('user-1'), 'read')).toMatchObject({ code: 'DOC_NOT_FOUND' });
  });
});

describe('documents: revisions, conflicts, Undo', () => {
  it('patches by block id at baseRevision and refuses a stale base with the changed blocks', async () => {
    const { env } = setup();
    const id = await create(env);
    const first = await call(env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@intro/text', value: 'Agent A' }],
      summary: 'A edits intro',
    });
    expect(first.status).toBe(201);
    expect(first.body.revision).toMatchObject({
      revision: 2,
      baseRevision: 1,
      changedBlocks: ['intro'],
      changedFrame: false,
    });

    // A second agent still at revision 1.
    const stale = await mcp(env, {
      action: 'patch',
      documentId: id,
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@body/text', value: 'Agent B' }],
    });
    expect(stale.isError).toBe(true);
    expect(stale.value).toMatchObject({
      ok: false,
      code: 'DOC_CONFLICT',
      currentRevision: 2,
      changedBlocks: ['intro'],
    });

    // It re-reads and re-applies; both edits survive.
    const retried = await mcp(env, {
      action: 'patch',
      documentId: id,
      baseRevision: stale.value.currentRevision,
      ops: [{ op: 'replace', path: '/blocks/@body/text', value: 'Agent B' }],
    });
    expect(retried.isError).toBe(false);
    expect(retried.value.revision).toMatchObject({
      revision: 3,
      actor: { via: 'agent', client: 'mcp' },
    });
    const head = await call(env, 'GET', `/v1/documents/${id}?spec=1`);
    expect(head.body.spec).toEqual(spec(block('intro', 'Agent A'), block('body', 'Agent B')));
  });

  it('commits exactly one of two concurrent writes at the same base', async () => {
    const { env } = setup();
    const id = await create(env);
    const write = (text: string) =>
      call(env, 'POST', `/v1/documents/${id}/revisions`, {
        baseRevision: 1,
        ops: [{ op: 'replace', path: '/blocks/@intro/text', value: text }],
      });
    const answers = await Promise.all([write('one'), write('two'), write('three')]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409]);
    expect((await call(env, 'GET', `/v1/documents/${id}`)).body.document.headRevision).toBe(2);
  });

  it('refuses an invalid patch with diagnostics and moves nothing', async () => {
    const { env } = setup();
    const id = await create(env);
    const missing = await call(env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@nope/text', value: 'x' }],
    });
    expect(missing.status).toBe(422);
    expect(missing.body).toMatchObject({ code: 'DOC_REJECTED' });
    expect(missing.body.diagnostics[0].message).toMatch(/no block has id "nope"/u);
    const invalid = await call(env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      ops: [{ op: 'add', path: '/blocks/-', value: { type: 'nope' } }],
    });
    expect(invalid.body.code).toBe('DOC_REJECTED');
    expect((await call(env, 'GET', `/v1/documents/${id}`)).body.document.headRevision).toBe(1);
  });

  it('replays a write by idempotencyKey without a second revision', async () => {
    const { env } = setup();
    const id = await create(env);
    const body = {
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@intro/text', value: 'Once' }],
      idempotencyKey: 'write-1',
    };
    const first = await call(env, 'POST', `/v1/documents/${id}/revisions`, body);
    const again = await call(env, 'POST', `/v1/documents/${id}/revisions`, body);
    expect(again).toEqual(first);
    expect((await call(env, 'GET', `/v1/documents/${id}`)).body.document.headRevision).toBe(2);
  });

  it('compares revisions, restores one and undoes, always by appending', async () => {
    const { env, bodies } = setup();
    const id = await create(env);
    await call(env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      ops: [
        { op: 'replace', path: '/blocks/@intro/text', value: 'Changed' },
        { op: 'add', path: '/blocks/-', value: block('extra') },
      ],
    });
    const diff = await call(env, 'GET', `/v1/documents/${id}/diff?from=1&to=2`);
    expect(diff.body).toMatchObject({
      from: 1,
      to: 2,
      changedBlocks: ['intro', 'extra'],
      changedFrame: false,
    });
    expect(diff.body.ops).toEqual([
      { op: 'replace', path: '/blocks/@intro', value: block('intro', 'Changed') },
      { op: 'add', path: '/blocks/2', value: block('extra') },
    ]);
    expect(JSON.stringify(diff.body)).not.toContain('<');

    const restored = await call(env, 'POST', `/v1/documents/${id}/restore`, {
      baseRevision: 2,
      revision: 1,
    });
    expect(restored.status).toBe(201);
    expect(restored.body.revision).toMatchObject({ revision: 3, kind: 'restore', restoredFrom: 1 });
    const bodiesAfterRestore = bodies.objects.size;
    expect(bodiesAfterRestore).toBe(2);

    // Undo the restore: back to revision 2's content, as revision 4.
    const undone = await mcp(env, { action: 'undo', documentId: id, baseRevision: 3 });
    expect(undone.value.revision).toMatchObject({
      revision: 4,
      kind: 'restore',
      restoredFrom: 2,
      summary: 'Undo revision 3',
    });
    expect(bodies.objects.size).toBe(bodiesAfterRestore);
    const head = await call(env, 'GET', `/v1/documents/${id}?spec=1`);
    expect(head.body.spec).toEqual(spec(block('intro', 'Changed'), block('body'), block('extra')));

    const history = await call(env, 'GET', `/v1/documents/${id}/revisions?limit=3`);
    expect(history.body.revisions.map((entry: { revision: number }) => entry.revision)).toEqual([
      4, 3, 2,
    ]);
    const older = await call(
      env,
      'GET',
      `/v1/documents/${id}/revisions?cursor=${history.body.nextCursor}`,
    );
    expect(older.body.revisions.map((entry: { revision: number }) => entry.revision)).toEqual([1]);
    expect(older.body.nextCursor).toBeUndefined();
    const old = await call(env, 'GET', `/v1/documents/${id}?revision=1&spec=1`);
    expect(old.body.spec).toEqual(spec(block('intro'), block('body')));
  });

  it('appends no revision for a write that changes nothing', async () => {
    const { env } = setup();
    const id = await create(env);
    const same = await call(env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      spec: spec(block('intro'), block('body')),
    });
    expect(same.body).toMatchObject({ ok: true, unchanged: true });
    expect((await call(env, 'GET', `/v1/documents/${id}`)).body.document.headRevision).toBe(1);
  });
});

describe('documents: export and import', () => {
  it('exports a bundle that compiles locally and imports as a new document with its history', async () => {
    const { env } = setup();
    const id = await create(env);
    await call(env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@body/text', value: 'Second' }],
      summary: 'Edit body',
    });
    const exported = await call(env, 'GET', `/v1/documents/${id}/export`);
    const bundle = exported.body.bundle;
    expect(bundle.schema).toBe('ak-render.document-export/v1');
    expect(bundle.revisions.map((entry: { revision: number }) => entry.revision)).toEqual([1, 2]);
    expect(JSON.stringify(bundle)).not.toContain('user-1');
    // Any revision is a plain Page Spec: the local validator accepts it with no service.
    for (const body of Object.values(bundle.bodies)) expect(patch(body, []).ok).toBe(true);

    const imported = await call(env, 'POST', '/v1/documents/import', { bundle });
    expect(imported.status).toBe(201);
    const copy = imported.body.document.documentId as string;
    expect(copy).not.toBe(id);
    const history = await call(env, 'GET', `/v1/documents/${copy}/revisions`);
    expect(history.body.revisions).toMatchObject([
      { revision: 2, kind: 'import', summary: 'Edit body' },
      { revision: 1, kind: 'import', summary: 'First draft' },
    ]);
  });

  it('refuses a bundle whose body does not match its hash', async () => {
    const { env } = setup();
    const id = await create(env);
    const { bundle } = (await call(env, 'GET', `/v1/documents/${id}/export`)).body;
    const [hash] = Object.keys(bundle.bodies);
    bundle.bodies[hash as string] = spec(block('tampered'));
    const answer = await call(env, 'POST', '/v1/documents/import', { bundle });
    expect(answer.status).toBe(422);
    expect(answer.body.code).toBe('DOC_REJECTED');
  });

  async function exportedBundle(env: Env) {
    const id = await create(env);
    await call(env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@body/text', value: 'Second' }],
      summary: 'Edit body',
    });
    return { id, bundle: (await call(env, 'GET', `/v1/documents/${id}/export`)).body.bundle };
  }

  it('refuses a revision that names an inherited property instead of a body', async () => {
    const { env } = setup();
    const { bundle } = await exportedBundle(env);
    bundle.revisions[0].specHash = 'constructor';
    const answer = await call(env, 'POST', '/v1/documents/import', { bundle });
    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('DOC_BAD_REQUEST');
    expect(answer.body.message).toContain('revisions[0]');
  });

  it('refuses a revision summary that is too long or not a string', async () => {
    const { env } = setup();
    const { bundle } = await exportedBundle(env);
    for (const summary of ['x'.repeat(DOCUMENT_LIMITS.summaryChars + 1), 42]) {
      bundle.revisions[1].summary = summary;
      const answer = await call(env, 'POST', '/v1/documents/import', { bundle });
      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe('DOC_BAD_REQUEST');
      expect(answer.body.message).toContain('revisions[1]');
    }
  });

  it('deletes the bodies it wrote when a later body fails, leaving nothing under the new id', async () => {
    const { env, bodies } = setup();
    const { id, bundle } = await exportedBundle(env);
    const before = [...bodies.objects.keys()];
    expect(before.every((key) => key.startsWith(`doc/${id}/`))).toBe(true);
    const original = bodies.put.bind(bodies);
    let puts = 0;
    const put = vi.spyOn(bodies, 'put').mockImplementation(async (...args) => {
      puts += 1;
      if (puts === 2) throw new Error('R2 is down');
      return original(...args);
    });
    const answer = await call(env, 'POST', '/v1/documents/import', { bundle });
    put.mockRestore();
    expect(answer.status).toBe(503);
    expect(answer.body.code).toBe('DOC_UNAVAILABLE');
    expect(puts).toBe(2);
    expect([...bodies.objects.keys()]).toEqual(before);
    expect((await call(env, 'GET', '/v1/documents')).body.documents).toHaveLength(1);
  });
});

describe('documents: quotas and retention', () => {
  it('caps documents per owner and spec size', async () => {
    const { env, owners } = setup();
    const id = await create(env);
    const index = [...owners.objects.values()][0];
    const stored = await index?.storage.get<{ documents: Record<string, object> }>('index');
    await fillOwnerQuota(owners, stored?.documents[id] ?? {});
    const refused = await call(env, 'POST', '/v1/documents', { spec: spec(block('one-more')) });
    expect(refused.status).toBe(429);
    expect(refused.body.code).toBe('DOC_QUOTA');

    const big = spec(block('big', 'x'.repeat(DOCUMENT_LIMITS.specBytes)));
    const tooLarge = await call(env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      spec: big,
    });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body.code).toBe('DOC_QUOTA');
  });

  it('soft-deletes, undeletes inside the window, and purges bodies after 30 days', async () => {
    const { env, documents, bodies } = setup();
    const id = await create(env);
    const deleted = await call(env, 'DELETE', `/v1/documents/${id}`);
    expect(deleted.status).toBe(200);
    expect((await call(env, 'GET', `/v1/documents/${id}`)).body.code).toBe('DOC_NOT_FOUND');
    expect((await call(env, 'GET', '/v1/documents')).body.documents).toEqual([]);
    expect((await call(env, 'GET', '/v1/documents?deleted=true')).body.documents).toHaveLength(1);

    expect((await call(env, 'POST', `/v1/documents/${id}/undelete`, {})).status).toBe(200);
    expect((await call(env, 'GET', `/v1/documents/${id}`)).status).toBe(200);

    await call(env, 'DELETE', `/v1/documents/${id}`);
    const entry = documents.objects.get(id);
    clock.now = new Date(clock.now.getTime() + 10 * 86_400_000);
    await entry?.object.alarm();
    expect(bodies.objects.size).toBe(1);
    clock.now = new Date(clock.now.getTime() + 21 * 86_400_000);
    await entry?.object.alarm();
    expect(bodies.objects.size).toBe(0);
    expect(entry?.storage.data.size).toBe(0);
    expect((await call(env, 'GET', '/v1/documents?deleted=true')).body.documents).toEqual([]);
    expect((await call(env, 'POST', `/v1/documents/${id}/undelete`, {})).body.code).toBe(
      'DOC_NOT_FOUND',
    );
  });
});

describe('documents: block-level diff', () => {
  const cases: [string, JsonValue, JsonValue][] = [
    [
      'reorder',
      spec(block('a'), block('b'), block('c')) as JsonValue,
      spec(block('c'), block('a'), block('b')) as JsonValue,
    ],
    [
      'remove and add',
      spec(block('a'), block('b')) as JsonValue,
      spec(block('b'), block('d')) as JsonValue,
    ],
    [
      'frame',
      spec(block('a')) as JsonValue,
      { ...spec(block('a')), title: 'Renamed', theme: 'editorial' } as JsonValue,
    ],
    [
      'id-less blocks',
      { title: 'T', blocks: [{ type: 'text', text: 'x' }] },
      { title: 'T', blocks: [{ type: 'text', text: 'y' }] },
    ],
  ];
  it('adds a new block with exactly one op, no replace after it', () => {
    const from = spec(block('a')) as JsonValue;
    const to = spec(block('a'), block('b')) as JsonValue;
    expect(documentDiff(from, to)).toEqual([{ op: 'add', path: '/blocks/1', value: block('b') }]);
  });

  for (const [name, from, to] of cases) {
    it(`produces a patch that reproduces the target exactly (${name})`, () => {
      const ops = documentDiff(from, to);
      const applied = patch(from, ops);
      expect(applied.applied).toBe(true);
      expect(applied.spec).toEqual(to);
    });
  }
});

describe('targeted reads, nested changes and selective restore', () => {
  const section = (...blocks: object[]) => ({ type: 'section', id: 's', title: 'S', blocks });
  const chart = {
    type: 'chart',
    id: 'sales-chart',
    kind: 'bar',
    title: 'Sales',
    dataRef: 'sales',
    x: { field: 'month' },
    y: { field: 'value' },
  };
  const first = {
    title: 'Notes',
    datasets: { sales: [{ month: 'Jan', value: 1 }] },
    blocks: [section(block('a'), block('b'), chart), block('tail')],
  };
  const edit = (env: Env, id: string, ...ops: object[]) =>
    call(env, 'POST', `/v1/documents/${id}/revisions`, { baseRevision: 1, ops });
  const set = (id: string, value: string) => ({
    op: 'replace',
    path: `/blocks/@${id}/text`,
    value,
  });

  it('reads only the named blocks and their datasets', async () => {
    const h = setup();
    const id = await create(h.env, first);
    const read = await mcp(h.env, { action: 'get', documentId: id, blocks: ['sales-chart', '#1'] });
    expect(read.value.blocks).toEqual([chart, block('tail')]);
    expect(read.value.datasets).toEqual(first.datasets);
    expect(read.value.outline).toBeUndefined();
    const rest = await call(h.env, 'GET', `/v1/documents/${id}?blocks=a`);
    expect(rest.body.blocks).toEqual([block('a')]);
    expect(rest.body.datasets).toBeUndefined();
    const missing = await call(h.env, 'GET', `/v1/documents/${id}?blocks=zzz`);
    expect(missing).toMatchObject({ status: 404, body: { code: 'DOC_NOT_FOUND' } });
  });

  it('names nested blocks in diff and conflict, beside the top-level ones', async () => {
    const h = setup();
    const id = await create(h.env, first);
    await edit(h.env, id, set('b', 'changed'));
    const diff = await mcp(h.env, { action: 'diff', documentId: id });
    expect(diff.value.changedBlocks).toEqual(['s']);
    expect(diff.value.blocks).toEqual([
      { id: 'b', type: 'text', kind: 'changed', fields: ['text'] },
    ]);
    const stale = await edit(h.env, id, set('a', 'late'));
    expect(stale.body).toMatchObject({
      code: 'DOC_CONFLICT',
      changedBlocks: ['s'],
      changedNested: ['b'],
    });
  });

  it('restores only the named blocks as a new revision', async () => {
    const h = setup();
    const id = await create(h.env, first);
    await edit(h.env, id, set('b', 'changed b'), set('tail', 'changed tail'));
    const args = { action: 'restore', documentId: id, revision: 1, blocks: ['b'] };

    const stale = await mcp(h.env, { ...args, baseRevision: 1 });
    expect(stale.value.code).toBe('DOC_CONFLICT');
    const unknown = await mcp(h.env, { ...args, blocks: ['zzz'], baseRevision: 2 });
    expect(unknown.value.code).toBe('DOC_NOT_FOUND');
    const undo = await mcp(h.env, {
      action: 'undo',
      documentId: id,
      blocks: ['b'],
      baseRevision: 2,
    });
    expect(undo.isError).toBe(true);

    const done = await mcp(h.env, { ...args, baseRevision: 2 });
    expect(done.value.revision).toMatchObject({
      revision: 3,
      kind: 'restore',
      restoredFrom: 1,
      changedBlocks: ['s'],
    });
    const head = await call(h.env, 'GET', `/v1/documents/${id}?spec=1`);
    expect(head.body.spec.blocks).toEqual([first.blocks[0], block('tail', 'changed tail')]);
  });

  it('keeps a deck lock when restoring one object', async () => {
    const h = setup();
    const object = (name: string, value: string, locks?: string[]) => ({
      id: name,
      type: 'text',
      slot: name === 'head' ? 'title' : 'body',
      text: value,
      ...(locks ? { locks } : {}),
    });
    const deck = (title: object, body: object) => ({
      kind: 'deck',
      version: 1,
      meta: { title: 'Talk' },
      slides: [{ id: 'one', layout: 'title-content', objects: [title, body] }],
    });
    const id = await create(h.env, deck(object('head', 'Old'), object('main', 'Old body')));
    const saved = await call(h.env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      spec: deck(object('head', 'New', ['content']), object('main', 'New body')),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const restore = (name: string) =>
      call(h.env, 'POST', `/v1/documents/${id}/restore`, {
        baseRevision: 2,
        revision: 1,
        blocks: [name],
      });
    expect((await restore('head')).body.code).toBe('DOC_REJECTED');
    expect((await restore('main')).status).toBe(201);
  });

  it('restores the id-less block that revision names by id or #n', async () => {
    const h = setup();
    const plain = (...values: string[]) => ({
      title: 'Notes',
      blocks: values.map((value) => ({ type: 'text', text: value })),
    });
    const texts = ['alpha one two three', 'beta four five six', 'gamma seven eight'];
    const id = await create(h.env, plain(...texts));
    const first = await mcp(h.env, { action: 'get', documentId: id, blocks: ['#1'] });
    const edited = [
      'brand new intro',
      'alpha one two three EDIT',
      'beta four five six EDIT',
      'gamma seven eight',
    ];
    await call(h.env, 'POST', `/v1/documents/${id}/revisions`, {
      baseRevision: 1,
      spec: plain(...edited),
    });
    const restore = (key: string, baseRevision: number) =>
      call(h.env, 'POST', `/v1/documents/${id}/restore`, {
        baseRevision,
        revision: 1,
        blocks: [key],
      });
    expect((await restore('#1', 2)).status).toBe(201);
    // The same block by its id: already restored, so nothing changes.
    expect((await restore(first.value.blocks[0].id, 3)).body.unchanged).toBe(true);
    const read = await call(h.env, 'GET', `/v1/documents/${id}?spec=1`);
    expect(read.body.spec.blocks).toEqual(
      plain(edited[0] as string, edited[1] as string, texts[1] as string, edited[3] as string)
        .blocks,
    );
  });
});
