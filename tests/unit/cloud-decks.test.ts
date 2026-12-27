import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../apps/cloud/src/bindings.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { runDocsCloudCommand } from '../../src/cli-docs-cloud.js';
import { createCloudDocumentStore, localId } from '../../src/cloud/cloud-document-store.js';
import { createCloudDocumentsClient } from '../../src/cloud/cloud-documents-client.js';
import { createCloudBackend } from '../../src/studio/docs/docs-cloud-backend.js';
import { cloudDeck, PRIVATE_DOT, PUBLIC_DOT } from './support/cloud-deck.js';
import { cloudWorker, ORIGIN, TOKEN } from './support/cloud-docs-harness.js';
import {
  call,
  clock,
  create,
  grant,
  join,
  nextMinute,
  resetWorld,
  setup,
  share,
  tokenOf,
  type User,
  WORKSPACE,
  world,
} from './support/cloud-document-world.js';

beforeEach(resetWorld);
afterEach(() => vi.unstubAllGlobals());

const device = (env: Env, user: User, workspaceId?: string) =>
  createCloudDocumentStore(
    createCloudDocumentsClient({
      baseUrl: ORIGIN,
      token: tokenOf(user),
      fetch: async (url, init) => handleRequest(new Request(url, init), env, clock.now),
    }),
    workspaceId === undefined ? {} : { workspaceId },
  );

const person = { kind: 'person' } as const;

describe('Cloud decks on the documents Worker', () => {
  it('checks the same role on review, write, history, restore and a read after revocation', async () => {
    const { env } = setup();
    const wire = await create(env, 'alice', { spec: cloudDeck() });
    const id = localId(wire);
    const owner = device(env, 'alice');
    const other = device(env, 'bob');
    expect(await owner.find(id)).toMatchObject({ role: 'manager', deck: true });
    const studio = createCloudBackend({ store: other, draftScope: 'bob' });
    const query = new URLSearchParams({ id });
    const save = () =>
      other.save({ id, spec: cloudDeck('changed'), baseRevision: '1', actor: person });
    await grant(env, 'alice', wire, 'bob', 'viewer');
    expect(await studio.get('api/document', query)).toMatchObject({
      json: { readOnly: true, editable: false, role: 'viewer' },
    });
    await expect(other.review(id, '1', 'start', 'no')).rejects.toMatchObject({ status: 403 });
    await expect(save()).rejects.toMatchObject({ status: 403 });
    await grant(env, 'alice', wire, 'bob', 'reviewer');
    expect(await studio.page(id, ORIGIN, 'en')).not.toContain('PRIVATE-SLIDE');
    await expect(
      studio.get('api/export', new URLSearchParams({ id, kind: 'editable' })),
    ).rejects.toMatchObject({ status: 403 });
    await expect(other.review(id, '1', 'missing', 'no')).rejects.toMatchObject({ status: 400 });
    await other.review(id, '1', 'start', 'PRIVATE-COMMENT');
    expect(await owner.reviews(id)).toEqual([
      expect.objectContaining({
        author: 'bob',
        revision: 1,
        slideId: 'start',
        text: 'PRIVATE-COMMENT',
      }),
    ]);
    expect(await owner.find(id)).toMatchObject({ head: 1 });
    await expect(save()).rejects.toMatchObject({ status: 403 });
    await expect(other.restore(id, { revision: '1', baseRevision: '1' })).rejects.toMatchObject({
      status: 403,
    });
    await grant(env, 'alice', wire, 'bob', 'editor');
    expect(await studio.get('api/document', query)).toMatchObject({
      json: { readOnly: false, editable: true, role: 'editor' },
    });
    expect(await save()).toMatchObject({ ok: true, document: { revision: { id: '2' } } });
    await expect(other.review(id, '1', 'start', 'stale')).rejects.toMatchObject({
      code: 'DOC_CONFLICT',
    });
    expect(await save()).toMatchObject({
      code: 'REVISION_CONFLICT',
      changedBlocks: expect.arrayContaining(['start']),
    });
    expect(await other.restore(id, { revision: '1', baseRevision: '2' })).toMatchObject({
      ok: true,
      document: { revision: { id: '3' } },
    });
    await call(env, 'alice', 'DELETE', `/v1/documents/${wire}/grants/bob`);
    expect(await other.find(id)).toBeUndefined();
    expect(await other.revisions(id)).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
    await expect(other.reviews(id)).rejects.toMatchObject({ status: 404 });
    await expect(other.review(id, '3', 'start', 'revoked')).rejects.toMatchObject({ status: 404 });
    await expect(studio.page(id, ORIGIN, 'en')).rejects.toMatchObject({ status: 404 });
  });

  it('returns a clean audience artifact for a link without granting document access', async () => {
    const { env } = setup();
    const wire = await create(env, 'alice', { spec: cloudDeck() });
    await device(env, 'alice').review(localId(wire), '1', 'start', 'PRIVATE-COMMENT');
    const link = await share(env, 'alice', wire);
    expect(link).toMatch(/^deck-[0-9a-f]{32}$/u);
    const result = await call(env, 'carol', 'GET', `/v1/documents/${wire}/shares/${link}`);
    expect(result.status).toBe(200);
    expect(Object.keys(result.body).sort()).toEqual(['expiresAt', 'html', 'ok']);
    expect(result.body.html).toContain(PUBLIC_DOT);
    for (const hidden of ['PRIVATE-', PRIVATE_DOT, wire, 'ak-edit-host'])
      expect(result.body.html).not.toContain(hidden);
    expect((await call(env, 'carol', 'GET', `/v1/documents/${wire}?spec=1`)).status).toBe(404);
    expect((await call(env, 'carol', 'GET', `/v1/documents/${wire}/reviews`)).status).toBe(404);
    await call(env, 'alice', 'DELETE', `/v1/documents/${wire}/shares/${link}`);
    expect((await call(env, 'carol', 'GET', `/v1/documents/${wire}/shares/${link}`)).status).toBe(
      404,
    );
  });

  it('restricts direct IDs to the selected Workspace and honors the viewer export policy', async () => {
    const { env } = setup();
    world.policy = { viewerExport: false };
    const second = 'team-2';
    join('alice');
    join('bob');
    join('alice', { workspace: second });
    const wire = await create(env, 'alice', { spec: cloudDeck(), workspaceId: WORKSPACE });
    const id = localId(wire);
    const wrong = device(env, 'alice', second);
    expect(await wrong.find(id)).toBeUndefined();
    expect(await wrong.load(id)).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
    expect(
      await wrong.save({ id, spec: cloudDeck('cross'), actor: person, baseRevision: '1' }),
    ).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
    await expect(wrong.reviews(id)).rejects.toMatchObject({ status: 404 });
    await expect(wrong.exportBundle(id)).rejects.toMatchObject({ status: 404 });
    expect(await grant(env, 'alice', wire, 'bob', 'reviewer')).toMatchObject({ status: 200 });
    const reviewer = device(env, 'bob', WORKSPACE);
    await reviewer.review(id, '1', 'start', 'Private');
    expect(await reviewer.find(id)).toMatchObject({ canExport: false });
    await expect(reviewer.exportBundle(id)).rejects.toMatchObject({ status: 403 });
    world.policy = { viewerExport: true };
    nextMinute();
    expect(await reviewer.find(id)).toMatchObject({ role: 'reviewer', canExport: true });
    expect((await reviewer.exportBundle(id)).document.headRevision).toBe(1);
  });

  it('keeps a lost reply idempotent without putting comments into the revision history', async () => {
    const worker = cloudWorker();
    const owner = worker.device();
    const made = await owner.create(cloudDeck());
    if (!made.ok) throw new Error(made.message);
    const id = made.document.id;
    worker.network.fault = 'lost';
    await expect(owner.review(id, '1', 'start', 'One time')).rejects.toMatchObject({
      code: 'NETWORK',
    });
    worker.network.fault = undefined;
    await owner.review(id, '1', 'start', 'One time');
    expect(await owner.reviews(id)).toHaveLength(1);
    expect(JSON.stringify(await owner.exportBundle(id))).not.toContain('One time');
    await expect(owner.review(id, '1', 'start', 'x'.repeat(1001))).rejects.toMatchObject({
      status: 400,
    });
  });

  it('refuses an empty audience or a missing asset on creation and replacement', async () => {
    const { env } = setup();
    const wire = await create(env, 'alice', { spec: cloudDeck() });
    const hidden = cloudDeck();
    for (const slide of hidden.slides) slide.hidden = true;
    const missing = { ...cloudDeck(), assets: {} };
    for (const spec of [hidden, missing]) {
      const made = await call(env, 'alice', 'POST', '/v1/documents', { spec });
      expect(made.body).toMatchObject({ code: 'DOC_REJECTED' });
      const saved = await call(env, 'alice', 'POST', `/v1/documents/${wire}/revisions`, {
        baseRevision: 1,
        spec,
      });
      expect(saved.body).toMatchObject({ code: 'DOC_REJECTED' });
    }
    expect(await device(env, 'alice').find(localId(wire))).toMatchObject({ head: 1 });
  });

  it('rejects whole replacements that drop a lock, change kind or refer to a local asset', async () => {
    const { env } = setup();
    const wire = await create(env, 'alice', { spec: cloudDeck() });
    const push = (spec: unknown) =>
      call(env, 'alice', 'POST', `/v1/documents/${wire}/revisions`, { spec, baseRevision: 1 });
    const unlocked = JSON.parse(JSON.stringify(cloudDeck()));
    delete unlocked.slides[0].objects[0].locks;
    expect((await push(unlocked)).body).toMatchObject({ code: 'DOC_REJECTED' });
    expect((await push({ version: 1, meta: { title: 'Wrong' }, blocks: [] })).body).toMatchObject({
      code: 'DOC_REJECTED',
    });
    const files = JSON.parse(JSON.stringify(cloudDeck()));
    files.slides[2].objects[1] = {
      id: 'widget',
      type: 'block',
      slot: 'body',
      block: { type: 'point-cloud-3d', src: 'data/points.csv', summary: 'Private' },
    };
    expect((await push(files)).body).toMatchObject({ code: 'DOC_REJECTED' });
    expect(await device(env, 'alice').find(localId(wire))).toMatchObject({ head: 1 });
  });

  it('uploads only an explicit push and makes the same deck available to pull, diff and export', async () => {
    const worker = cloudWorker();
    const dir = mkdtempSync(path(tmpdir(), 'ak-deck-'));
    const command = async (...args: string[]) => {
      let stdout = '';
      let stderr = '';
      const exit = await runDocsCloudCommand(
        [...args, '--json'],
        {
          stdout: (value: string) => {
            stdout += value;
          },
          stderr: (value: string) => {
            stderr += value;
          },
        },
        {
          variables: { AK_RENDER_CLOUD_URL: ORIGIN, AK_RENDER_API_KEY: TOKEN },
          fetch: worker.fetch,
        },
      );
      expect(stdout + stderr).not.toContain(TOKEN);
      return { exit, ...JSON.parse(stdout) };
    };
    try {
      const file = path(dir, 'source.json');
      const spec = JSON.parse(JSON.stringify(cloudDeck()));
      spec.slides[2].objects[1] = {
        id: 'widget',
        type: 'block',
        slot: 'body',
        block: { type: 'point-cloud-3d', src: 'data/points.csv', summary: 'Private' },
      };
      writeFileSync(file, JSON.stringify(spec));
      expect(await command('push', file)).toMatchObject({ exit: 1, code: 'LOCAL_ASSETS' });
      expect(worker.sent).toEqual([]);
      writeFileSync(file, JSON.stringify(cloudDeck()));
      const { id } = await command('push', file);
      writeFileSync(file, JSON.stringify(cloudDeck('new')));
      expect(await command('push', file, '--to', id, '--base', '1')).toMatchObject({ exit: 0 });
      expect(await command('diff', id, '1')).toMatchObject({
        diff: { same: false, blocks: [expect.objectContaining({ id: 'start' })] },
      });
      const pulled = path(dir, 'copy.json');
      expect(await command('pull', id, '--out', pulled)).toMatchObject({ exit: 0 });
      expect(JSON.parse(readFileSync(pulled, 'utf8'))).toEqual(cloudDeck('new'));
      const out = path(dir, 'public.html');
      expect(await command('export', id, '--out', out)).toMatchObject({ exit: 0 });
      expect(readFileSync(out, 'utf8')).not.toContain(PRIVATE_DOT);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
