/**
 * The Cloud Docs client and store against the real documents Worker: two
 * devices, stale saves, retries, refusals, the config rules and the
 * `docs cloud` commands.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkCloudUrl, cloudConfigFromEnv } from '../../src/cloud/cloud-config.js';
import { createCloudDocumentStore } from '../../src/cloud/cloud-document-store.js';
import { createCloudDocumentsClient } from '../../src/cloud/cloud-documents-client.js';
import { diffSpecs } from '../../src/document/block-diff.js';
import { reportSpec } from './document-fixtures.js';
import { cloudWorker, ORIGIN, TOKEN } from './support/cloud-docs-harness.js';

// Real compiles and the real Worker: slow runners need more than the default.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

afterEach(() => vi.unstubAllGlobals());

const PERSON = { kind: 'person' } as const;
const note = (text: string, extra = 'kept') => ({
  version: 1,
  meta: { title: 'Notes' },
  blocks: [
    { type: 'text', id: 'intro', text },
    { type: 'text', id: 'body', text: extra },
  ],
});

async function seeded() {
  const worker = cloudWorker();
  const a = worker.device();
  const b = worker.device();
  const made = await a.create(note('first'));
  if (!made.ok) throw new Error(made.message);
  return { worker, a, b, id: made.document.id };
}

describe('Cloud Docs store', () => {
  it('maps ids and revisions and loads what was saved', async () => {
    const worker = cloudWorker();
    const store = worker.device();
    const made = await store.create(reportSpec());
    expect(made).toMatchObject({ ok: true, unchanged: false });
    if (!made.ok) return;
    expect(made.document.id).toMatch(/^doc-[0-9a-z]{26}$/u);
    expect(made.document.revision).toMatchObject({ id: '1', parent: null, actor: PERSON });
    expect(made.document.revision.hash).toMatch(/^sha256:/u);
    const loaded = await store.load(made.document.id);
    expect(loaded.ok && diffSpecs(loaded.document.spec, made.document.spec).same).toBe(true);
    expect(await store.list('báo cáo')).toMatchObject([{ id: made.document.id, head: 1 }]);
    expect(await store.load('doc-00000000000000000000000000')).toMatchObject({
      ok: false,
      code: 'DOCUMENT_NOT_FOUND',
    });
    expect(await store.load('../../v1/render')).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
  });

  it('keeps both sides of a stale save and lets each be resolved', async () => {
    const { a, b, id } = await seeded();
    const save = (store: typeof a, spec: unknown, base: string) =>
      store.save({ id, spec, baseRevision: base, actor: PERSON });

    expect(await save(b, note('from B'), '1')).toMatchObject({ ok: true });
    const stale = await save(a, note('first', 'from A'), '1');
    expect(stale).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
      head: { id: '2' },
      changedBlocks: ['intro'],
    });
    const head = await a.load(id);
    expect(head.ok && JSON.stringify(head.document.spec)).toContain('from B');

    // Save as a copy: two documents, both texts.
    const copy = await a.copy(id, note('first', 'from A'));
    expect(copy.ok && copy.document.id).not.toBe(id);
    expect(await a.list()).toHaveLength(2);

    // Replace the head: a new revision, and theirs stays in history.
    expect(await save(a, note('first', 'from A'), '2')).toMatchObject({ ok: true });
    const theirs = await a.load(id, { revision: '2' });
    expect(theirs.ok && JSON.stringify(theirs.document.spec)).toContain('from B');
    expect(await a.restore(id, { revision: '2', baseRevision: '3' })).toMatchObject({ ok: true });
    const listed = await a.revisions(id);
    expect(listed.ok && listed.revisions.map((item) => item.id)).toEqual(['4', '3', '2', '1']);
    const older = await a.revisions(id, { before: '3' });
    expect(older.ok && older.revisions.map((item) => item.id)).toEqual(['2', '1']);
    expect((await a.exportBundle(id)).revisions).toHaveLength(4);
  });

  it('retries an action with the same key, offline or with the answer lost', async () => {
    const { worker, a, id } = await seeded();
    const request = { id, spec: note('offline edit'), baseRevision: '1', actor: PERSON };
    const keys = () =>
      worker.sent
        .filter((item) => item.method === 'POST' && item.url.endsWith('/revisions'))
        .map((item) => JSON.parse(item.body as string).idempotencyKey as string);

    worker.network.fault = 'offline';
    await expect(a.save(request)).rejects.toMatchObject({ code: 'NETWORK' });
    worker.network.fault = 'lost';
    await expect(a.save(request)).rejects.toMatchObject({ code: 'NETWORK' });
    worker.network.fault = undefined;
    expect(await a.save(request)).toMatchObject({
      ok: true,
      document: { revision: { id: '2' } },
    });
    expect(new Set(keys()).size).toBe(1);
    const listed = await a.revisions(id);
    expect(listed.ok && listed.revisions).toHaveLength(2);

    // The next action is a new one.
    await a.save({ ...request, spec: note('again'), baseRevision: '2' });
    expect(new Set(keys()).size).toBe(2);
    // The same content is a successful save without a revision.
    expect(await a.save({ ...request, spec: note('again'), baseRevision: '3' })).toMatchObject({
      ok: true,
      unchanged: true,
    });
  });

  it('refuses an oversized document without sending it, in the store and in the client', async () => {
    const { worker, a, id } = await seeded();
    const before = worker.sent.length;
    const large = note('x'.repeat(1_100_000));
    expect(await a.save({ id, spec: large, baseRevision: '1', actor: PERSON })).toMatchObject({
      ok: false,
      code: 'INVALID_DOCUMENT',
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('limit is 1000000') }),
      ]),
    });
    await expect(
      worker.client().create({ spec: large, idempotencyKey: 'large' }),
    ).rejects.toMatchObject({ code: 'DOC_QUOTA', message: expect.stringContaining('1024 KB') });
    expect(worker.sent.length).toBe(before);
  });

  it('ends at the next call when access ends, without telling missing from forbidden', async () => {
    const { worker, a, id } = await seeded();
    worker.signOut();
    expect(
      await a.save({ id, spec: note('late'), baseRevision: '1', actor: PERSON }),
    ).toMatchObject({
      ok: false,
      code: 'DOCUMENT_NOT_FOUND',
      message: expect.stringContaining('access ended'),
    });
    expect(await a.load(id)).toMatchObject({ ok: false, code: 'DOCUMENT_NOT_FOUND' });
    expect(await a.copy(id, note('late'))).toMatchObject({ ok: false });
    expect(await a.find(id)).toBeUndefined();
  });

  it('never puts the token in an error, and follows no redirect', async () => {
    const seen: RequestInit[] = [];
    const answers = (response: () => Response) =>
      createCloudDocumentsClient({
        baseUrl: ORIGIN,
        token: TOKEN,
        fetch: async (_url, init) => {
          seen.push(init);
          return response();
        },
      });
    const cases: [() => Response, string][] = [
      [
        () => new Response('', { status: 302, headers: { location: 'https://elsewhere.test' } }),
        'REDIRECT',
      ],
      [
        () => Response.json({ code: 'DOC_REJECTED', message: `bad ${TOKEN}` }, { status: 422 }),
        'DOC_REJECTED',
      ],
      [() => Response.json({ code: 'RATE_LIMITED' }, { status: 429 }), 'RATE_LIMITED'],
      [() => new Response('<html>', { status: 503 }), 'DOC_UNAVAILABLE'],
      [() => Response.json({ ok: true, document: { documentId: '../x' } }), 'BAD_RESPONSE'],
    ];
    for (const [response, code] of cases) {
      const error = await answers(response)
        .get('doc_00000000000000000000000000')
        .catch((caught: Error) => caught);
      expect(error).toMatchObject({ code });
      expect((error as Error).message).not.toContain(TOKEN);
    }
    expect(seen.every((init) => init.redirect === 'manual')).toBe(true);
  });

  it('takes the address and token from the environment and only over https', () => {
    for (const url of ['http://render.example.test', 'ftp://x', `https://u:${TOKEN}@x.test`, 'x']) {
      expect(() => checkCloudUrl(url)).toThrow(/Cloud URL/u);
      expect(() => checkCloudUrl(url)).not.toThrow(new RegExp(TOKEN, 'u'));
    }
    expect(checkCloudUrl('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787');
    expect(() => cloudConfigFromEnv({})).toThrow(/AK_RENDER_CLOUD_URL/u);
    expect(() =>
      cloudConfigFromEnv({ AK_RENDER_CLOUD_URL: ORIGIN, AK_RENDER_API_KEY: 'a b' }),
    ).toThrow(/header/u);
    expect(
      cloudConfigFromEnv({ AK_RENDER_CLOUD_URL: ORIGIN, AK_RENDER_API_KEY: 'k' }),
    ).toMatchObject({ token: 'k' });
  });
});

describe('Cloud Docs listing when the service cannot answer', () => {
  const row = {
    documentId: `doc_${'a'.repeat(26)}`,
    title: 'First page',
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
    headRevision: 1,
  };

  /** A service whose second page cannot check the caller's membership. */
  const failingStore = (retryAfter?: string) =>
    createCloudDocumentStore(
      createCloudDocumentsClient({
        baseUrl: ORIGIN,
        token: TOKEN,
        fetch: async (url) =>
          url.includes('cursor=next')
            ? Response.json(
                {
                  ok: false,
                  code: 'DOC_UNAVAILABLE',
                  message: 'membership cannot be checked right now',
                },
                {
                  status: 503,
                  ...(retryAfter === undefined ? {} : { headers: { 'retry-after': retryAfter } }),
                },
              )
            : Response.json({ ok: true, documents: [row], nextCursor: 'next' }),
      }),
      { workspaceId: 'team-1' },
    );

  it('says to try again instead of answering part of the list or none', async () => {
    await expect(failingStore().list()).rejects.toMatchObject({
      code: 'DOC_UNAVAILABLE',
      status: 503,
      transient: true,
      message: expect.stringMatching(/try again/iu),
    });
    await expect(failingStore('30').list()).rejects.toMatchObject({
      details: { retryAfterSeconds: 30 },
      message: expect.stringContaining('30 seconds'),
    });
  });

  it('refuses a listing it cannot finish', async () => {
    const endless = createCloudDocumentStore(
      createCloudDocumentsClient({
        baseUrl: ORIGIN,
        token: TOKEN,
        fetch: async () => Response.json({ ok: true, documents: [row], nextCursor: 'again' }),
      }),
    );
    await expect(endless.list()).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });
});
