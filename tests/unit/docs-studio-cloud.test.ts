/**
 * Docs Studio over Cloud Docs, against the real documents Worker: what the
 * app's routes answer for a stale save, ended access, an outage and exports,
 * and that a folder of files never touches the network.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { createCloudBackend } from '../../src/studio/docs/docs-cloud-backend.js';
import { DOCS_STUDIO_JS } from '../../src/studio/docs/docs-studio-client.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { cloudWorker, TOKEN } from './support/cloud-docs-harness.js';

// Real compiles and the real Worker: slow runners need more than the default.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** The browser's side of the tests; the worker harness stubs the global. */
const browser = globalThis.fetch;

let bundle: string;
beforeAll(async () => {
  bundle = await buildEditorCompiler();
}, 60_000);

let studio: DocsStudio | undefined;
afterEach(async () => {
  await studio?.close();
  studio = undefined;
  vi.unstubAllGlobals();
});

const spec = (text: string) => ({
  version: 1,
  meta: { title: 'Shared notes' },
  blocks: [
    { type: 'text', id: 'intro', text },
    { type: 'text', id: 'body', text: 'kept' },
  ],
});

/** An app client: every answer is checked for the bearer. */
function app(running: DocsStudio) {
  const session = running.url.split('/')[4] as string;
  const read = async (path: string, init?: RequestInit) => {
    const response = await browser(`${running.url}${path}`, init);
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
    return { status: response.status, headers: response.headers, text };
  };
  return {
    read,
    get: async (path: string) => {
      const answer = await read(path);
      return { status: answer.status, body: JSON.parse(answer.text) };
    },
    post: async (route: string, body: unknown) => {
      const answer = await read(route, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ak-docs': session },
        body: JSON.stringify(body),
      });
      return { status: answer.status, body: JSON.parse(answer.text) };
    },
  };
}

async function open() {
  const worker = cloudWorker();
  const other = worker.device();
  const made = await other.create(spec('first'));
  if (!made.ok) throw new Error(made.message);
  studio = await startDocsStudio({
    editorCompiler: bundle,
    backend: createCloudBackend({
      draftScope: 'tests',
      store: worker.device(),
      editorCompiler: bundle,
    }),
  });
  return { worker, other, id: made.document.id, app: app(studio) };
}

describe('Docs Studio over Cloud', () => {
  it('lists and opens a document in the editor, without the bearer anywhere', async () => {
    const { id, app } = await open();
    const listed = await app.get('api/documents');
    expect(listed.body).toMatchObject({
      documents: [{ id, title: 'Shared notes', status: 'clean', revision: { id: '1' } }],
    });
    expect((await app.get(`api/document?id=${id}`)).body).toMatchObject({
      path: 'cloud',
      revision: { id: '1' },
    });
    const page = await app.read(`page/${id}`);
    expect(page.text).toContain('id="ak-edit-host"');
    expect(page.text).toContain('"base":"1"');
    expect(page.text).toContain(`"id":"${id}"`);
    expect(page.text).toContain('"remote":true');
    // The draft keeps one address across sessions and restarts.
    expect(page.text).toContain(`history.replaceState(null,'',"/drafts/cloud/page/${id}")`);
    expect((await app.read(`page/${id}?lang=vi`)).text).toContain('<html lang="vi"');
    expect((await app.read('')).text).toContain('<body class="cloud">');
    await app.read('app.js');
  });

  it('answers a stale save with a conflict and both differences, then resolves it', async () => {
    const { other, id, app } = await open();
    await other.save({
      id,
      spec: spec('theirs'),
      baseRevision: '1',
      actor: { kind: 'person' },
    });
    const mine = {
      ...spec('first'),
      blocks: [spec('first').blocks[0], { type: 'text', id: 'body', text: 'mine' }],
    };
    const stale = await app.post('api/save', { id, spec: mine, base: '1' });
    expect(stale.body).toMatchObject({ status: 'conflict', head: '2' });
    const both = await app.post('api/conflict', { id, spec: mine, base: '1', head: '2' });
    expect(both.body.theirs.blocks).toMatchObject([{ id: 'intro' }]);
    expect(both.body.mine.blocks).toMatchObject([{ id: 'body', excerpt: 'mine' }]);
    expect((await app.get(`api/history?id=${id}`)).body.revisions).toHaveLength(2);

    const copy = await app.post('api/copy', { id, spec: mine });
    expect(copy.body).toMatchObject({ status: 'saved' });
    expect(copy.body.id).not.toBe(id);

    expect((await app.post('api/save', { id, spec: mine, base: '2' })).body).toMatchObject({
      status: 'saved',
      revision: '3',
    });
    expect((await app.get(`api/diff?id=${id}&revision=2`)).body.same).toBe(false);
    expect((await app.post('api/restore', { id, revision: '2', base: '3' })).body).toMatchObject({
      status: 'saved',
      revision: '4',
    });
    expect((await app.read(`api/view?id=${id}&revision=2`)).text).toContain('theirs');
  });

  it('exports a published page and an editable one with the chosen history', async () => {
    const { other, id, app } = await open();
    await other.save({
      id,
      spec: spec('second'),
      baseRevision: '1',
      actor: { kind: 'agent' },
    });
    const published = await app.read(`api/export?id=${id}&kind=published`);
    expect(published.headers.get('content-disposition')).toContain('shared-notes-published.html');
    expect(published.text).not.toContain('ak-edit-source');
    expect(published.text).not.toContain(id.slice(4));
    const plain = await app.read(`api/export?id=${id}&kind=editable`);
    expect(plain.text).toContain('ak-edit-source');
    expect(plain.text).not.toContain('id="ak-edit-host"');
    const full = await app.read(`api/export?id=${id}&kind=editable&history=all`);
    expect(full.status).toBe(200);
    expect(full.text.length).toBeGreaterThan(plain.text.length);
  });

  it('keeps the text in the editor when Cloud is unreachable, then saves once', async () => {
    const { worker, id, app } = await open();
    worker.network.fault = 'lost';
    const failed = await app.post('api/save', { id, spec: spec('offline'), base: '1' });
    expect(failed.status).toBe(502);
    expect(failed.body).toMatchObject({
      status: 'error',
      code: 'NETWORK',
      message: expect.stringContaining('text is not lost'),
    });
    worker.network.fault = undefined;
    expect(
      (await app.post('api/save', { id, spec: spec('offline'), base: '1' })).body,
    ).toMatchObject({ status: 'saved', revision: '2' });
    expect((await app.get(`api/history?id=${id}`)).body.revisions).toHaveLength(2);
  });

  it('says access ended at the next call and serves no copy', async () => {
    const { worker, id, app } = await open();
    await app.read(`page/${id}`);
    worker.signOut();
    const save = await app.post('api/save', { id, spec: spec('late'), base: '1' });
    expect(save.body).toMatchObject({
      status: 'error',
      code: 'DOC_NOT_FOUND',
    });
    for (const path of [`page/${id}`, `api/view?id=${id}`, `api/export?id=${id}&kind=published`]) {
      const answer = await app.get(path);
      expect(answer.status).toBe(404);
      expect(JSON.stringify(answer.body)).not.toContain('first');
    }
    expect((await app.get(`api/document?id=${id}`)).status).toBe(404);
  });

  it('keeps the session, Host and Origin checks and takes no file actions', async () => {
    const { id, app } = await open();
    const running = studio as DocsStudio;
    const foreign = await browser(`${running.url}api/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(foreign.status).toBe(403);
    const origin = await browser(`${running.url}api/documents`, {
      headers: { origin: 'https://evil.test' },
    });
    expect(origin.status).toBe(403);
    const host = await new Promise<number>((resolve) => {
      request(`${running.url}api/documents`, { headers: { host: 'evil.test' } }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      }).end();
    });
    expect(host).toBe(421);
    for (const route of ['api/create', 'api/import', 'api/rename']) {
      expect((await app.post(route, { id, path: 'a.yaml' })).status).toBe(400);
    }
    expect(DOCS_STUDIO_JS).toContain('api/conflict');
    expect(() => new Function(DOCS_STUDIO_JS)).not.toThrow();
  });

  it('makes no request at all for a folder of files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ak-docs-local-'));
    const outbound = vi.fn(async () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', outbound);
    try {
      studio = await startDocsStudio({ root, editorCompiler: bundle });
      const local = app(studio);
      const made = await local.post('api/create', { path: 'a.yaml', title: 'Local' });
      const { id } = made.body;
      await local.read(`page/${id}`);
      const info = await local.get(`api/document?id=${id}`);
      await local.post('api/save', { id, spec: spec('local'), base: info.body.revision.id });
      await local.read(`api/export?id=${id}&kind=published`);
      expect(outbound).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
