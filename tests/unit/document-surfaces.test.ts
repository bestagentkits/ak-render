/**
 * `ak-render document` and the local MCP `document` tool on one real folder:
 * the same guarded edits, confined paths, and approval before anything a
 * person wrote is replaced or sent out.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { documentsFromEnv } from '../../src/mcp/mcp-document-tool.js';
import { LOCAL_TOOLS, type McpContext } from '../../src/mcp/mcp-local-tools.js';
import { handleMcpMessage } from '../../src/mcp-server.js';

const SPEC = `version: 1
meta:
  title: Quarterly report
blocks:
  - type: hero
    id: intro
    title: Quarterly report
  - type: text
    id: conclusion
    text: Draft conclusion.
`;

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-document-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
  writeFileSync(join(root, 'report.yaml'), SPEC);
});

const context = (): McpContext => {
  const documents = documentsFromEnv({ AK_RENDER_DOCUMENTS_DIR: root }, scratch, scratch, () => {});
  if (documents === undefined) throw new Error('documents are off');
  return { cwd: root, home: scratch, documents };
};

// biome-ignore lint/suspicious/noExplicitAny: parsed JSON replies, asserted field by field.
type Reply = Record<string, any>;

async function tool(args: Record<string, unknown>): Promise<Reply> {
  const reply = await handleMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'document', arguments: args } },
    context(),
  );
  const result = reply?.result as { content: { text: string }[] };
  const body = result.content[0]?.text ?? '';
  expect(body).not.toContain('<!DOCTYPE');
  return JSON.parse(body) as Reply;
}

async function cli(...args: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await run(['document', ...args, '--root', root], {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

const patchText = (value: string) =>
  JSON.stringify([{ op: 'replace', path: '/blocks/@conclusion/text', value }]);
const retitle = [{ op: 'replace', path: '/blocks/@intro/title', value: 'FY26' }];

describe('CLI and MCP on the same folder', () => {
  it('refuses a stale agent edit after a CLI edit, then applies it on the new head', async () => {
    const outline = await tool({ action: 'get', documentId: 'report.yaml' });
    const id = outline.document.documentId as string;
    expect(outline.outline.map((b: { key: string }) => b.key)).toEqual(['intro', 'conclusion']);

    const person = await cli('patch', id, patchText('Approved by Lan.'), '--base', '1');
    expect(person.code).toBe(0);

    const stale = await tool({ action: 'patch', documentId: id, baseRevision: 1, ops: retitle });
    expect(stale).toMatchObject({ code: 'DOC_CONFLICT', changedBlocks: ['conclusion'] });

    const applied = await tool({ action: 'patch', documentId: id, baseRevision: 2, ops: retitle });
    expect(applied.revision.revision).toBe(3);
    const file = readFileSync(join(root, 'report.yaml'), 'utf8');
    expect(file).toContain('Approved by Lan.');
    expect(file).toContain('FY26');
    const history = await tool({ action: 'history', documentId: id });
    expect(history.headRevision).toBe(3);
  });

  it('prints the next command after a CLI conflict', async () => {
    await cli('patch', 'report.yaml', patchText('One.'), '--base', '1');
    const stale = await cli('patch', 'report.yaml', patchText('Two.'), '--base', '1');
    expect(stale.code).toBe(1);
    expect(stale.stderr).toMatch(/DOC_CONFLICT[\s\S]*next: ak-render document read \S+ --block/u);
  });

  it('creates and lists documents', async () => {
    const created = await tool({ action: 'create', spec: SPEC, documentId: 'second' });
    expect(created.document.headRevision).toBe(1);
    const listed = await tool({ action: 'list' });
    expect(listed.documents.map((d: { path: string }) => d.path)).toContain('second.yaml');
  });
});

describe('approval and confinement', () => {
  it('needs confirm to restore, overwrite or export a reading copy', async () => {
    await tool({
      action: 'patch',
      documentId: 'report.yaml',
      baseRevision: 1,
      ops: retitle,
    });
    const restore = { action: 'restore', documentId: 'report.yaml', baseRevision: 2, revision: 1 };
    expect(await tool(restore)).toMatchObject({ code: 'DOC_FORBIDDEN' });
    const overwrite = { action: 'export', documentId: 'report.yaml', out: 'report.yaml' };
    expect(await tool(overwrite)).toMatchObject({ code: 'DOC_FORBIDDEN' });
    const share = { action: 'export', documentId: 'report.yaml', out: 'share/report.html' };
    expect(await tool(share)).toMatchObject({ code: 'DOC_FORBIDDEN' });
    expect(readFileSync(join(root, 'report.yaml'), 'utf8')).toContain('FY26');

    const shared = await tool({ ...share, confirm: true });
    expect(shared).toMatchObject({ ok: true, revision: 2, out: 'share/report.html' });
    const html = readFileSync(join(root, 'share/report.html'), 'utf8');
    expect(html).toContain('FY26');
    expect(html).not.toContain('ak-doc-revision');

    expect(await tool({ ...restore, confirm: true })).toMatchObject({ ok: true });
    expect(readFileSync(join(root, 'report.yaml'), 'utf8')).not.toContain('FY26');
  });

  it('exports a new spec copy without confirm', async () => {
    const copy = await tool({ action: 'export', documentId: 'report.yaml', out: 'copy.json' });
    expect(copy.ok).toBe(true);
    expect(JSON.parse(readFileSync(join(root, 'copy.json'), 'utf8')).meta.title).toBe(
      'Quarterly report',
    );
  });

  it('refuses paths that leave the folder or hide in it', async () => {
    symlinkSync(scratch, join(root, 'out'));
    for (const out of ['../escape.yaml', '/tmp/x.yaml', '.ak-docs/x.json', 'out/x.yaml']) {
      const reply = await tool({
        action: 'export',
        documentId: 'report.yaml',
        out,
        confirm: true,
      });
      expect(reply.code, out).toBe('DOC_FORBIDDEN');
    }
    expect((await tool({ action: 'get', documentId: '../x' })).ok).toBe(false);
  });

  it('replays a keyed write from a new process', async () => {
    const call = {
      action: 'patch',
      documentId: 'report.yaml',
      baseRevision: 1,
      ops: retitle,
      idempotencyKey: 'once',
    };
    const first = await tool(call);
    const { replay, ...again } = (await tool(call)) as Record<string, unknown>;
    expect(replay).toBe(true);
    expect(again).toEqual(first);
    expect((await tool({ action: 'history', documentId: 'report.yaml' })).headRevision).toBe(2);
  });
});

describe('listing', () => {
  it('offers document only with an approved directory', async () => {
    const names = async (ctx: McpContext) => {
      const reply = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx);
      const result = reply?.result as { tools: { name: string }[] } | undefined;
      return result?.tools.map((t) => t.name);
    };
    expect(await names({ cwd: root, home: scratch })).toEqual(LOCAL_TOOLS.map((t) => t.name));
    expect(await names(context())).toContain('document');
    expect(
      documentsFromEnv({ AK_RENDER_DOCUMENTS_DIR: 'nowhere' }, scratch, scratch, () => {}),
    ).toBeUndefined();
  });
});
