/** Exercise the Worker routes, authorization, R2 and Durable Objects in process. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as file } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { canvasCloud } from '../../src/canvas/studio/studio-cloud.js';
import { startCanvasCloudStudio } from '../../src/canvas/studio/studio-server.js';
import { run } from '../../src/cli.js';
import { createCloudDocumentsClient } from '../../src/cloud/cloud-documents-client.js';
import { emptyDesign, parseDesign, serializeDesign } from '../../src/design/index.js';
import type { JsonValue } from '../../src/json.js';
import { cloudDeck } from './support/cloud-deck.js';
import {
  call,
  clock,
  create,
  grant,
  join,
  later,
  leave,
  mcp,
  oauthToken,
  resetWorld,
  setup,
  spec,
  tokenOf,
  WORKSPACE,
  world,
} from './support/cloud-document-world.js';
import { ORIGIN } from './support/cloud-worker-harness.js';

const loopback = globalThis.fetch;
beforeEach(resetWorld);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function drawing() {
  const doc = emptyDesign('project-1', 'Bảng màu');
  doc.children = ['left', 'right'];
  for (const [i, id] of doc.children.entries())
    doc.nodes[id] = {
      id,
      type: 'shape',
      shape: 'rectangle',
      x: i * 150,
      y: 0,
      width: 100,
      height: 100,
      fills: [{ kind: 'solid', color: '#4433cc' }],
    };
  return doc;
}

function layerOf(doc: ReturnType<typeof drawing>, id: string) {
  const node = doc.nodes[id];
  if (!node) throw new Error('missing test layer');
  return node;
}

const source = (doc: ReturnType<typeof drawing>) => doc as unknown as JsonValue;

function people(workspaceId?: string) {
  const { env } = setup();
  for (const id of ['alice', 'bob', 'carol'] as const) join(id);
  join('admin', { admin: true });
  const offline = new Set<string>();
  const device = (
    id: 'alice' | 'bob' | 'carol' | 'admin',
    workspace: string | undefined = workspaceId,
  ) => {
    const client = createCloudDocumentsClient({
      baseUrl: ORIGIN,
      token: tokenOf(id),
      fetch: async (url, init) => {
        if (offline.has(id)) throw new Error('offline');
        return handleRequest(new Request(url, init), env, clock.now);
      },
    });
    return client.scoped(workspace, true);
  };
  return {
    env,
    offline,
    alice: device('alice'),
    bob: device('bob'),
    carol: device('carol'),
    admin: device('admin'),
    device,
  };
}

describe('Canvas documents over the real Cloud Docs service', () => {
  it('requires an explicit upload, keeps kind, and refuses agent routes, foreign scopes and source links', async () => {
    const { env, alice, bob, device, admin } = people(WORKSPACE);
    const design = drawing();
    expect((await call(env, 'alice', 'POST', '/v1/documents', { spec: design })).status).toBe(403);
    expect(
      (
        await call(env, { bearer: await oauthToken('alice') }, 'POST', '/v1/documents', {
          spec: design,
          canvas: true,
        })
      ).status,
    ).toBe(403);
    const made = await alice.create({ spec: source(design), idempotencyKey: 'create' });
    const id = made.document.documentId;
    expect(made.document).toMatchObject({
      canvas: true,
      owner: { kind: 'workspace', workspaceId: WORKSPACE },
      visibility: 'restricted',
      title: 'Bảng màu',
    });
    expect((await admin.get(id, { spec: true })).spec).toBeUndefined();
    await expect(admin.presence(id)).rejects.toThrow();
    await expect(bob.get(id, { spec: true })).rejects.toThrow();
    await expect(device('alice', 'team-2').get(id)).rejects.toThrow();
    expect((await mcp(env, 'alice', { action: 'get', documentId: id, includeSpec: true })).ok).toBe(
      false,
    );
    expect(
      (await call(env, 'alice', 'POST', `/v1/documents/${id}/shares`, { confirm: true })).status,
    ).toBe(403);
    await expect(
      alice.write(id, { spec: spec(), baseRevision: 1, idempotencyKey: 'page' }),
    ).rejects.toThrow();
    await expect(
      alice.write(id, {
        spec: source({ ...design, id: 'other' }),
        baseRevision: 1,
        idempotencyKey: 'id',
      }),
    ).rejects.toThrow();
    const personal = createCloudDocumentsClient({
      baseUrl: ORIGIN,
      token: tokenOf('alice'),
      fetch: async (url, init) => handleRequest(new Request(url, init), env, clock.now),
    }).scoped(undefined, true);
    const mine = await personal.create({ spec: source(design), idempotencyKey: 'only-me' });
    expect((await personal.list()).documents.map((row) => row.documentId)).toContain(
      mine.document.documentId,
    );
    expect(await mcp(env, 'alice', { action: 'list' })).toMatchObject({ ok: true, documents: [] });
    const page = await create(env, 'alice');
    await expect(device('alice', WORKSPACE).presence(page)).rejects.toThrow();
  });

  it.each(['left', 'right'])(
    'retains both edits to %s through disconnect and stale retries',
    async (layer) => {
      const { alice, bob, offline } = people();
      const original = drawing();
      const {
        document: { documentId: id },
      } = await alice.create({ spec: source(original), idempotencyKey: 'new' });
      await alice.grant(id, 'bob', 'editor');
      const mine = drawing();
      layerOf(mine, 'left').x = 21;
      const theirs = parseDesign(JSON.stringify((await bob.get(id, { spec: true })).spec));
      if (!theirs.ok) throw new Error('open');
      layerOf(theirs.document, layer).x = 45;
      const pending = { spec: source(theirs.document), baseRevision: 1, idempotencyKey: 'offline' };
      offline.add('bob');
      await expect(bob.write(id, pending)).rejects.toMatchObject({ code: 'NETWORK' });
      await alice.write(id, { spec: source(mine), baseRevision: 1, idempotencyKey: 'mine' });
      offline.delete('bob');
      expect(await bob.presence(id)).toMatchObject({ headRevision: 2, role: 'editor' });
      await expect(bob.write(id, pending)).rejects.toMatchObject({
        code: 'DOC_CONFLICT',
        details: { currentRevision: 2, changedBlocks: ['left'] },
      });
      expect((await bob.get(id, { spec: true })).spec).toEqual(mine);
      expect((await bob.get(id, { spec: true, revision: 1 })).spec).toEqual(original);
      const copy = serializeDesign(theirs.document);
      expect(JSON.parse(copy).nodes[layer].x).toBe(45);
      const restored = await bob.restore(id, {
        baseRevision: 2,
        revision: 1,
        idempotencyKey: 'human-choice',
      });
      expect(restored.revision).toMatchObject({ revision: 3, restoredFrom: 1 });
      expect((await bob.history(id)).revisions.map((r) => r.revision)).toEqual([3, 2, 1]);
      expect((await bob.export(id)).revisions).toHaveLength(3);
    },
  );

  it.each(['left', 'right'])(
    'serializes simultaneous saves even when the second layer is %s',
    async (layer) => {
      const { alice, bob } = people();
      const {
        document: { documentId: id },
      } = await alice.create({ spec: source(drawing()), idempotencyKey: 'new' });
      await alice.grant(id, 'bob', 'editor');
      const first = drawing(),
        second = drawing();
      layerOf(first, 'left').x = 22;
      layerOf(second, layer).x = 99;
      const outcomes = await Promise.allSettled([
        alice.write(id, { spec: source(first), baseRevision: 1, idempotencyKey: 'save' }),
        bob.write(id, { spec: source(second), baseRevision: 1, idempotencyKey: 'save' }),
      ]);
      expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'DOC_CONFLICT', details: { currentRevision: 2 } },
      });
      const winner = outcomes[0]?.status === 'fulfilled' ? first : second;
      expect((await alice.get(id, { spec: true })).spec).toEqual(winner);
      expect((await bob.history(id)).revisions).toHaveLength(2);
    },
  );

  it('rechecks role, membership and revision on every heartbeat, layer comment and save', async () => {
    const { env, alice, bob, carol } = people(WORKSPACE);
    world.policy = { viewerExport: false };
    const {
      document: { documentId: id },
    } = await alice.create({ spec: source(drawing()), idempotencyKey: 'create' });
    await alice.grant(id, 'bob', 'reviewer');
    await alice.grant(id, 'carol', 'viewer');
    expect(await alice.presence(id)).toMatchObject({ online: 1 });
    expect(await bob.presence(id)).toMatchObject({ online: 2, role: 'reviewer' });
    expect((await carol.get(id, { spec: true })).canExport).toBe(false);
    await expect(carol.export(id)).rejects.toMatchObject({ code: 'DOC_FORBIDDEN' });
    const comment = {
      baseRevision: 1,
      layerId: 'left',
      text: 'Dịch sang phải',
      idempotencyKey: 'post',
    };
    await bob.comment(id, comment);
    await bob.comment(id, comment);
    expect(await carol.layerReviews(id)).toMatchObject([
      { author: 'bob', layerId: 'left', text: comment.text, revision: 1 },
    ]);
    await expect(carol.comment(id, comment)).rejects.toMatchObject({ code: 'DOC_FORBIDDEN' });
    await expect(
      bob.comment(id, { ...comment, layerId: 'absent', idempotencyKey: 'absent' }),
    ).rejects.toThrow();
    await expect(
      bob.comment(id, { ...comment, text: 'x'.repeat(1001), idempotencyKey: 'long' }),
    ).rejects.toThrow();
    const update = {
      spec: source({ ...drawing(), name: 'Review' }),
      baseRevision: 1,
      idempotencyKey: 'update',
    };
    await expect(bob.write(id, update)).rejects.toThrow();
    await alice.grant(id, 'bob', 'editor');
    await bob.write(id, update);
    await expect(bob.comment(id, { ...comment, idempotencyKey: 'stale' })).rejects.toMatchObject({
      code: 'DOC_CONFLICT',
    });
    await alice.revoke(id, 'bob');
    for (const request of [
      () => bob.presence(id),
      () => bob.get(id, { spec: true }),
      () => bob.layerReviews(id),
      () => bob.history(id),
      () => bob.write(id, update),
    ])
      await expect(request()).rejects.toMatchObject({ code: 'DOC_NOT_FOUND' });
    expect((await alice.presence(id)).online).toBe(1);
    await carol.presence(id);
    later(31_000);
    expect((await alice.presence(id)).online).toBe(1);
    leave('carol');
    later(61_000);
    await expect(carol.presence(id)).rejects.toThrow();
    expect((await grant(env, 'alice', id, 'bob', 'viewer')).status).toBe(200);
  });

  it('protects locks on replace, explicit unlock and restoring a snapshot', async () => {
    const { alice } = people();
    const doc = drawing();
    const {
      document: { documentId: id },
    } = await alice.create({ spec: source(doc), idempotencyKey: 'create' });
    layerOf(doc, 'left').locks = { geometry: true };
    await alice.write(id, { spec: source(doc), baseRevision: 1, idempotencyKey: 'locked' });
    await expect(
      alice.restore(id, { baseRevision: 2, revision: 1, idempotencyKey: 'restore' }),
    ).rejects.toThrow();
    const edited = drawing();
    layerOf(edited, 'left').x = 80;
    const attempted = {
      baseRevision: 2,
      spec: source(edited),
      unlocked: ['left'],
      idempotencyKey: 'edit',
    };
    await expect(alice.write(id, attempted)).rejects.toMatchObject({ code: 'DOC_REJECTED' });
    expect((await alice.get(id, { spec: true })).spec).toEqual(doc);
    await alice.write(id, { ...attempted, spec: source(drawing()), idempotencyKey: 'unlock' });
    await alice.write(id, { ...attempted, baseRevision: 3, idempotencyKey: 'edit-later' });
    expect((await alice.get(id, { spec: true })).spec).toEqual(edited);
  });
});

describe('Canvas CLI and loopback Studio over the same Worker', () => {
  it('binds every CLI operation to an explicit scope and type, asks before sharing and never overwrites a copy', async () => {
    const { env, bob } = people(WORKSPACE);
    const temp = mkdtempSync(file(tmpdir(), 'canvas-cloud-'));
    try {
      const auth = globalThis.fetch;
      let calls = 0;
      vi.stubEnv('AK_RENDER_ACCESS_TOKEN', tokenOf('alice'));
      vi.stubEnv('AK_RENDER_CLOUD_URL', ORIGIN);
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        if (!req.url.startsWith(`${ORIGIN}/v1/documents`)) return auth(input, init);
        calls++;
        return handleRequest(req, env, clock.now);
      });
      const cli = async (code: number, ...args: string[]) => {
        let out = '',
          err = '';
        const actual = await run(['canvas', 'cloud', ...args, '--json'], {
          stdout: (value) => {
            out += value;
          },
          stderr: (value) => {
            err += value;
          },
        });
        expect((out + err).includes(tokenOf('alice'))).toBe(false);
        expect(actual, args.slice(0, 2).join(' ')).toBe(code);
        return code === 0 ? JSON.parse(out) : undefined;
      };
      const original = drawing();
      const src = file(temp, 'start.akdesign'),
        dst = file(temp, 'copy.akdesign');
      writeFileSync(src, serializeDesign(original));
      const workspace = ['--workspace', WORKSPACE];
      for (const invalid of [
        ['push', src, '--dry-run'],
        ['push', src, '--typo'],
        ['push', src, '--new', '--to', 'other', '--base', '1'],
        ['push', src, '--base', '1'],
        ['push', src, '--to', 'other'],
        ['push', src, '--out', dst],
        ['pull', 'id', '--out', dst, '--revision', '-1'],
        ['pull', 'id'],
        ['studio', 'id', '--port', '65536'],
        ['grant', 'id', 'bob', 'owner', '--yes'],
        ['grant', 'id', 'bob', 'viewer'],
        ['revoke', 'id', 'bob'],
        ['list', '--workspace', '..'],
      ])
        await cli(2, ...invalid);
      expect(calls).toBe(0);
      const { id } = await cli(0, 'push', src, ...workspace);
      expect(await cli(0, 'push', src, ...workspace)).toEqual({ id, revision: 1 });
      const personal = (await cli(0, 'push', src)).id;
      expect(personal).not.toBe(id);
      expect((await cli(0, 'push', src, '--new')).id).not.toBe(personal);
      const page = await create(env, 'alice', { workspaceId: WORKSPACE });
      const deck = await create(env, 'alice', { workspaceId: WORKSPACE, spec: cloudDeck() });
      expect((await cli(0, 'list', ...workspace)).documents).toEqual([
        { id, title: original.name, revision: 1 },
      ]);
      const scopes: [string, string[]][] = [
        [personal, workspace],
        [id, []],
        [page, workspace],
        [deck, workspace],
      ];
      const beforeSharing = calls;
      await cli(2, 'grant', id, 'bob', 'editor', ...workspace);
      expect(calls).toBe(beforeSharing);
      await cli(0, 'grant', id, 'bob', 'editor', '--yes', ...workspace);
      const beforeRevoking = calls;
      await cli(2, 'revoke', id, 'bob', ...workspace);
      expect(calls).toBe(beforeRevoking);
      for (const [other, scope] of scopes) {
        await cli(1, 'pull', other, '--out', dst, ...scope);
        await cli(1, 'push', src, '--to', other, '--base', '1', ...scope);
        await cli(1, 'grant', other, 'bob', 'viewer', '--yes', ...scope);
        await cli(1, 'revoke', other, 'bob', '--yes', ...scope);
      }
      expect((await bob.presence(id)).role).toBe('editor');
      writeFileSync(src, serializeDesign({ ...original, name: 'Revision two' }));
      expect(await cli(0, 'push', src, ...workspace, '--to', id, '--base', '1')).toEqual({
        id,
        revision: 2,
      });
      await cli(0, 'pull', id, ...workspace, '--revision', '1', '--out', dst);
      await cli(1, 'pull', id, ...workspace, '--out', dst);
      expect(readFileSync(dst, 'utf8')).toBe(serializeDesign(original));
      await cli(0, 'revoke', id, 'bob', '--yes', ...workspace);
      await expect(bob.presence(id)).rejects.toThrow();
    } finally {
      rmSync(temp, { force: true, recursive: true });
    }
  });

  it('keeps credentials, paths and grants off the page, and protects snapshots even after opening', async () => {
    const { env, alice, bob } = people();
    const {
      document: { documentId: id },
    } = await alice.create({ spec: source(drawing()), idempotencyKey: 'new' });
    await alice.grant(id, 'bob', 'editor');
    const session = canvasCloud(
      {
        baseUrl: ORIGIN,
        token: tokenOf('bob'),
        fetch: async (url, init) => handleRequest(new Request(url, init), env, clock.now),
      },
      id,
    );
    const studio = await startCanvasCloudStudio(session);
    try {
      const name = `${id}.akdesign`;
      const api = async (path: string, body?: object) => {
        const res = await loopback(
          new URL(`api/${path}`, studio.url),
          body
            ? {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  'x-ak-studio': new URL(studio.url).pathname.split('/')[2] ?? '',
                },
                body: JSON.stringify(body),
              }
            : {},
        );
        const text = await res.text();
        expect(text.includes(tokenOf('bob')) || text.includes(ORIGIN)).toBe(false);
        return { status: res.status, answer: JSON.parse(text) };
      };
      expect((await api('files')).answer).toMatchObject({ files: [name], cloud: true });
      expect((await api('doc?file=local.akdesign')).status).toBeGreaterThanOrEqual(400);
      const opened = (await api(`doc?file=${name}`)).answer;
      expect(opened.cloud).toMatchObject({ revision: 1, role: 'editor', canExport: true });
      const save = {
        file: name,
        cloudBase: 1,
        baseRevision: opened.revision,
        document: serializeDesign({ ...drawing(), name: 'From Studio' }),
      };
      for (const op of ['save-as', 'grant', 'publish'])
        expect((await api(op, save)).status).toBeGreaterThanOrEqual(400);
      expect((await api('save', { ...save, commands: [] })).status).toBeGreaterThanOrEqual(400);
      for (let i = 0; i < 2; i++)
        expect((await api('save', save)).answer).toMatchObject({ saved: { cloudRevision: 2 } });
      expect((await api('comment', { cloudBase: 2, layerId: 'right', text: 'OK' })).status).toBe(
        200,
      );
      expect((await alice.layerReviews(id))[0]?.text).toBe('OK');
      expect((await api('history', {})).answer.revisions).toHaveLength(2);
      const snapshot = { revision: 1 };
      expect(JSON.parse((await api('snapshot', snapshot)).answer.source)).toEqual(drawing());
      expect((await api('restore', { ...snapshot, cloudBase: 2 })).status).toBeGreaterThanOrEqual(
        400,
      );
      expect(
        (await api('restore', { ...snapshot, cloudBase: 2, confirm: true })).answer.revision,
      ).toBe(3);
      await alice.revoke(id, 'bob');
      for (const path of ['snapshot', 'presence', 'reviews', 'save'])
        expect((await api(path, path === 'save' ? save : snapshot)).status).toBe(404);
      await expect(bob.get(id)).rejects.toThrow();
    } finally {
      await studio.close();
    }
  });
});
