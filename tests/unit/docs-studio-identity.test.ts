/**
 * The studio writes only the document that was opened. A store that answers an
 * id with another document must be refused, never written through.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

const answers = vi.hoisted(() => new Map<string, string>());

vi.mock('../../src/document/file-store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/document/file-store.js')>();
  const other = (id: string) => answers.get(id) ?? id;
  return {
    ...real,
    createFileDocumentStore: (options: Parameters<typeof real.createFileDocumentStore>[0]) => {
      const store = real.createFileDocumentStore(options);
      const mixedUp: typeof store = {
        ...store,
        find: (id) => store.find(other(id)),
        load: (id, loadOptions) => store.load(other(id), loadOptions),
        save: (request) => store.save({ ...request, id: other(request.id) }),
        rename: (id, path) => store.rename(other(id), path),
        revisions: (id, listOptions) => store.revisions(other(id), listOptions),
        recoverHistory: (id, request) => store.recoverHistory(other(id), request),
      };
      return mixedUp;
    },
  };
});

const page = (title: string) =>
  `version: 1\nmeta: { title: ${title} }\nblocks:\n  - { type: text, id: body, text: ${title} body }\n`;

describe('a store that answers with another document', () => {
  let root: string;
  let studio: DocsStudio;
  let id: string;
  let otherBase: string;

  const get = (route: string) => fetch(`${studio.url}${route}`);
  const post = async (route: string, body: Record<string, unknown>) => {
    const reply = await fetch(`${studio.url}${route}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ak-docs': studio.url.split('/').at(-2) as string,
      },
      body: JSON.stringify(body),
    });
    return (await reply.json()) as { status: string; code?: string };
  };
  const document = async (reference: string) =>
    (await (await get(`api/document?id=${reference}`)).json()) as {
      id: string;
      revision: { id: string };
    };
  const files = () => ['a.yaml', 'b.yaml'].map((name) => readFileSync(join(root, name), 'utf8'));
  const draftId = async (documentId: string, path: string) => {
    const html = await (await get(`page/${documentId}?path=${path}`)).text();
    return /id="ak-edit-document">\{"id":"([^"]+)"/.exec(html)?.[1];
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'ak-docs-identity-'));
    writeFileSync(join(root, 'a.yaml'), page('First'));
    writeFileSync(join(root, 'b.yaml'), page('Second'));
    studio = await startDocsStudio({ root, editorCompiler: await buildEditorCompiler() });
    const list = (await (await get('api/documents')).json()) as {
      documents: { id: string; path: string }[];
    };
    const [a, b] = list.documents;
    for (const found of [a, b]) await get(`page/${found?.id}?path=${found?.path}`);
    id = (a as { id: string }).id;
    otherBase = (await document((b as { id: string }).id)).revision.id;
  }, 60_000);
  afterAll(async () => {
    await studio.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('keys the drafts of the framed page by path as well as id', async () => {
    const first = await draftId(id, 'a.yaml');
    expect(first).toMatch(/^doc-[0-9a-f]{32}$/);
    expect(first).not.toBe(id);
    expect((await get(`page/${id}?path=b.yaml`)).ok).toBe(false);
  });

  it('refuses every write and writes neither file', async () => {
    const list = (await (await get('api/documents')).json()) as { documents: { id: string }[] };
    answers.set(id, list.documents[1]?.id as string);
    const before = files();
    const spec = { version: 1, meta: { title: 'Mine' }, blocks: [{ type: 'text', text: 'mine' }] };
    const common = { id, opened: 'a.yaml', base: otherBase, overwrite: true };
    for (const [route, body] of [
      ['api/save', { ...common, spec }],
      ['api/copy', { ...common, spec }],
      ['api/restore', { ...common, revision: otherBase }],
      ['api/rename', { ...common, path: 'moved.yaml' }],
      ['api/recover', common],
    ] as const) {
      expect(await post(route, body), route).toMatchObject({
        status: 'error',
        code: 'WRONG_DOCUMENT',
      });
    }
    expect((await get(`page/${id}?path=a.yaml`)).status).toBe(409);
    expect((await get(`api/export?id=${id}&path=a.yaml&kind=published`)).status).toBe(409);
    expect(files()).toEqual(before);
    answers.clear();
  });

  it('refuses a write that does not say which document was opened', async () => {
    const reply = await fetch(`${studio.url}api/rename`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ak-docs': studio.url.split('/').at(-2) as string,
      },
      body: JSON.stringify({ id, path: 'moved.yaml' }),
    });
    expect(reply.status).toBe(400);
  });
});
