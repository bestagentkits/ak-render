import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { run } from '../../src/cli.js';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { createFileDocumentStore } from '../../src/index.js';
import { DOCS_STUDIO_JS } from '../../src/studio/docs/docs-studio-client.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

let root: string;
let bundle: string;
beforeAll(async () => {
  bundle = await buildEditorCompiler();
}, 60_000);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ak-docs-studio-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function cli(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await run(['docs', ...argv], {
    stdout: (text: string) => {
      stdout += text;
    },
    stderr: (text: string) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}
const json = async (...argv: string[]) => {
  const result = await cli(...argv, '--root', root, '--json');
  return { code: result.code, ...JSON.parse(result.stdout) };
};

describe('ak-render docs', () => {
  it('creates, lists, shows history, restores and exports', async () => {
    expect(await json('create', 'report.yaml', '--title', 'Quarterly')).toMatchObject({ code: 0 });
    const listed = await json('list', '--query', 'quarterly');
    expect(listed.documents).toMatchObject([{ path: 'report.yaml', status: 'clean' }]);
    const first = (await json('history', 'report.yaml')).revisions[0].id;

    const file = join(root, 'report.yaml');
    writeFileSync(file, `# note\n${readFileSync(file, 'utf8').replace('Start writing', 'Done')}`);
    const restored = await json('restore', 'report.yaml', first);
    expect(restored).toMatchObject({ code: 0, preserved: true });
    expect(readFileSync(file, 'utf8')).toContain('# note');
    expect(readFileSync(file, 'utf8')).toContain('Start writing');

    const out = join(root, 'out.html');
    expect(await json('export', 'report.yaml', '--out', out)).toMatchObject({ kind: 'published' });
    expect(readFileSync(out, 'utf8')).not.toContain('ak-edit-source');
  });

  it('refuses with a code and the next command', async () => {
    expect(await json('history', 'absent.yaml')).toMatchObject({
      code: 'DOCUMENT_NOT_FOUND',
      remediation: { command: expect.stringContaining('docs list') },
    });
    expect((await cli('create', '../x.yaml', '--root', root)).code).not.toBe(0);
    expect((await cli('nonsense')).code).toBe(2);
    expect((await cli('export', 'a.yaml', '--history', 'all', '--out', 'x')).code).toBe(2);
    expect((await cli('--help')).stdout).toContain('docs import');
  });

  it('imports an editable page with its history', async () => {
    const source = mkdtempSync(join(tmpdir(), 'ak-docs-source-'));
    try {
      const store = createFileDocumentStore({ root: source });
      const made = await store.create({
        path: 'a.yaml',
        spec: { version: 1, meta: { title: 'One' }, blocks: [{ type: 'text', text: 'first' }] },
        actor: { kind: 'person', name: 'Lan' },
        message: 'draft one',
      });
      if (!made.ok) throw new Error(made.message);
      await store.save({
        id: made.document.id,
        spec: { version: 1, meta: { title: 'Two' }, blocks: [{ type: 'text', text: 'second' }] },
        baseRevision: made.document.revision.id,
        actor: { kind: 'agent', name: 'bot' },
        message: 'draft two',
      });
      const { compileEditableDocument, loadDocument } = await import(
        '../../src/studio/docs/docs-actions.js'
      );
      const html = await compileEditableDocument(
        store,
        await loadDocument(store, made.document.id),
        { history: 'all', editorCompiler: bundle },
      );
      writeFileSync(join(root, 'page.html'), html);
      const imported = await json('import', join(root, 'page.html'), 'copy.yaml');
      expect(imported).toMatchObject({ code: 0, revisions: 2, rejected: 0 });
      const history = (await json('history', 'copy.yaml')).revisions;
      expect(history.map((r: { message: string }) => r.message)).toEqual([
        'draft two',
        'draft one',
      ]);
      expect(history[1].actor).toEqual({ kind: 'person', name: 'Lan' });
      expect(parse(readFileSync(join(root, 'copy.yaml'), 'utf8')).meta.title).toBe('Two');

      const plain = compileEditable(
        { version: 1, meta: { title: 'P' }, blocks: [{ type: 'text', text: 'x' }] },
        { editorCompiler: bundle },
      ).html;
      writeFileSync(join(root, 'plain.html'), plain.replace('ak-edit-source', 'other'));
      expect(await json('import', join(root, 'plain.html'))).toMatchObject({
        code: 'SPEC_PARSE_ERROR',
      });
    } finally {
      rmSync(source, { recursive: true, force: true });
    }
  });
});

describe('Docs Studio server', () => {
  let studio: DocsStudio | undefined;
  afterAll(() => studio?.close());

  const call = (
    url: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
      (resolve, reject) => {
        const req = request(
          url,
          { method: options.method ?? 'GET', headers: options.headers ?? {} },
          (res) => {
            let body = '';
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
            );
          },
        );
        req.on('error', reject);
        req.end(options.body);
      },
    );

  it('serves only its own loopback session', async () => {
    writeFileSync(
      join(root, 'a.yaml'),
      'version: 1\nmeta: { title: A }\nblocks:\n  - { type: text, text: hi }\n',
    );
    studio = await startDocsStudio({ root, editorCompiler: bundle });
    const { url, port } = studio;
    const session = new URL(url).pathname.split('/')[2] as string;
    const page = await call(url);
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect(() => new Function(DOCS_STUDIO_JS)).not.toThrow();

    expect((await call(url.replace(session, '0'.repeat(32)))).status).toBe(404);
    expect((await call(url, { headers: { host: `evil.test:${port}` } })).status).toBe(421);
    expect((await call(url, { headers: { origin: 'http://evil.test' } })).status).toBe(403);
    expect((await call(`${url}../../a.yaml`)).status).toBe(404);

    const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
      call(`${url}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ak-docs': session, ...headers },
        body: JSON.stringify(body),
      });
    expect((await post('api/create', { path: 'b.yaml' }, { 'x-ak-docs': '' })).status).toBe(403);
    expect((await post('api/create', {}, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post('api/create', { path: '../b.yaml' })).status).toBe(400);
    expect((await post('api/create', { path: 'a.yaml' })).status).toBe(409);

    const listed = JSON.parse((await call(`${url}api/documents`)).body);
    const id = listed.documents[0].id as string;
    const editor = await call(`${url}page/${id}?path=a.yaml`);
    expect(editor.body).toContain('id="ak-edit-host"');
    const stale = await post('api/save', {
      id,
      opened: 'a.yaml',
      base: 'r-0000',
      spec: { version: 1, meta: { title: 'B' }, blocks: [{ type: 'text', text: 'x' }] },
    });
    expect(JSON.parse(stale.body).status).toBe('conflict');
    expect(readFileSync(join(root, 'a.yaml'), 'utf8')).toContain('title: A');
  });
});

// Reading through a link can leave the folder, or wait for ever on a pipe.
it.skipIf(process.platform === 'win32')(
  'hashes a document file, never what a link leads to',
  async () => {
    await json('create', 'report.yaml', '--title', 'Quarterly');
    const studio = await startDocsStudio({ root, editorCompiler: bundle });
    try {
      const read = async (route: string) => (await fetch(`${studio.url}${route}`)).json();
      const { documents } = (await read('api/documents')) as { documents: { id: string }[] };
      const route = `api/document?id=${documents[0]?.id}&content=1`;
      expect(await read(route)).toHaveProperty('content');
      const file = join(root, 'report.yaml');
      const elsewhere = join(root, 'elsewhere.txt');
      writeFileSync(elsewhere, readFileSync(file));
      rmSync(file);
      symlinkSync(elsewhere, file);
      expect(await read(route)).not.toHaveProperty('content');
    } finally {
      await studio.close();
    }
  },
);
