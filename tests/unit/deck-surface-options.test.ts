/** Each deck surface names only options it takes, says what a copy holds and bounds its replies. */

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { runDocumentCommand } from '../../src/cli-document.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { LOCAL_DOCUMENT_TOOL } from '../../src/mcp/mcp-document-tool.js';
import { handleMcpMessage } from '../../src/mcp-server.js';

const deck = (objects: object[], extra: object = {}) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Talk' },
  slides: [{ id: 'a', layout: 'title-content', objects, ...extra }],
});
const title = (text: string) => ({ id: 'a-title', type: 'text', slot: 'title', text });
const tooLong = deck([title('Too much '.repeat(400))]);

let root = '';
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-deck-surface-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// biome-ignore lint/suspicious/noExplicitAny: replies are read loosely.
type Reply = any;
const mcp = async (name: string, args: Record<string, unknown>) => {
  const answer = (await handleMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { cwd: root, home: root },
  )) as Reply;
  const raw = answer.result.content[0].text as string;
  return { failed: answer.result.isError === true, raw, body: JSON.parse(raw) as Reply };
};
const documentTool = async (args: Record<string, unknown>): Promise<Reply> => {
  const documents = { workspace: createDocumentWorkspace({ root, actor: { kind: 'agent' } }) };
  const answer = (await LOCAL_DOCUMENT_TOOL.run(args, { documents } as never)) as Reply;
  return JSON.parse(answer.content[0].text);
};
const cli = async (...argv: string[]) => {
  let stdout = '';
  let stderr = '';
  const io = {
    stdout: (text: string) => {
      stdout += text;
    },
    stderr: (text: string) => {
      stderr += text;
    },
  };
  const [head, ...rest] = argv;
  const code =
    head === 'document'
      ? await runDocumentCommand([...rest, '--root', root], io)
      : await run(argv, io);
  return { code, stdout, stderr };
};

describe('a deck that does not fit', () => {
  it('has the option in the schema of every MCP tool that takes it', async () => {
    const listed = (await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { cwd: root, home: root },
    )) as Reply;
    for (const name of ['validate', 'render']) {
      const found = listed.result.tools.find((tool: Reply) => tool.name === name);
      expect(found.inputSchema.properties).toHaveProperty('allowOverflow');
    }
  });

  it('is refused by MCP naming its own option, which then works', async () => {
    const out = join(root, 'a.html');
    for (const [name, args] of [
      ['validate', { spec: tooLong }],
      ['render', { spec: tooLong, out }],
    ] as const) {
      const refused = await mcp(name, args);
      expect(refused.failed).toBe(true);
      expect(refused.raw).not.toContain('--allow-overflow');
      expect(refused.raw).toMatch(/needs [\d.]+ (of|units of height)/u);
      if (name === 'render') expect(refused.raw).toContain('allowOverflow: true');
      expect((await mcp(name, { ...args, allowOverflow: true })).failed).toBe(false);
    }
    expect(existsSync(out)).toBe(true);
  });

  it('is exported by the document tool only when allowed, saying what is cut', async () => {
    writeFileSync(join(root, 'talk.json'), JSON.stringify(tooLong));
    const ask = { action: 'export', documentId: 'talk.json', out: 'a.html', confirm: true };
    const refused = await documentTool(ask);
    expect(refused.message).toContain('pass allowOverflow: true');
    expect(refused.diagnostics[0].message).toMatch(/needs [\d.]+ (of|units of height)/u);
    expect(await documentTool({ ...ask, allowOverflow: true })).toMatchObject({ ok: true });

    const line = ['document', 'export', 'talk.json', '--out', 'b.html', '--confirm'];
    const said = await cli(...line);
    expect(said.stderr).toContain('pass --allow-overflow');
    expect(said.stderr).toMatch(/needs [\d.]+ (of|units of height)/u);
    expect((await cli(...line, '--allow-overflow')).code).toBe(0);
  });

  it('is refused by the command line naming the flag', async () => {
    const file = join(root, 'talk.json');
    writeFileSync(file, JSON.stringify(tooLong));
    expect((await cli(file, '--out', join(root, 'a.html'))).stderr).toContain(
      'pass --allow-overflow',
    );
  });
});

describe('a deck spec export', () => {
  it('says which private fields it holds, and nothing when it holds none', async () => {
    writeFileSync(
      join(root, 'talk.json'),
      JSON.stringify(
        deck([title('One')], { notes: 'do not say', sources: [{ ref: 'r.md' }], hidden: true }),
      ),
    );
    const ask = { action: 'export', documentId: 'talk.json', out: 'copy.yaml' };
    const held = await documentTool(ask);
    expect(held.privateFields).toEqual(['speaker notes', 'sources', 'hidden slides']);
    expect(held.note).toContain('speaker notes, sources, hidden slides');
    expect(readFileSync(join(root, 'copy.yaml'), 'utf8')).toContain('do not say');

    const said = await cli('document', 'export', 'talk.json', '--out', 'other.json');
    expect(said.stderr).toContain('private fields: speaker notes');

    writeFileSync(join(root, 'bare.json'), JSON.stringify(deck([title('One')])));
    const bare = await documentTool({ ...ask, documentId: 'bare.json', out: 'bare.yaml' });
    expect(bare).toMatchObject({ ok: true });
    expect(bare).not.toHaveProperty('note');
  });
});

describe('MCP diagnostics', () => {
  const bad = Array.from({ length: 2000 }, () => ({ type: 'nonsense' }));

  it.each([
    [
      'a deck',
      {
        ...deck([]),
        slides: Array.from({ length: 50 }, () => ({
          layout: 'title-content',
          objects: bad.slice(0, 40),
        })),
      },
    ],
    ['a page', { version: 1, meta: { title: 'P' }, blocks: bad.slice(0, 400) }],
  ])('are capped for %s, with a count of the rest', async (_name, spec) => {
    for (const [name, args] of [
      ['validate', { spec }],
      ['render', { spec, out: join(root, 'a.html') }],
    ] as const) {
      const reply = await mcp(name, args);
      expect(reply.failed).toBe(true);
      expect(reply.raw.length).toBeLessThan(40_000);
      expect(reply.body.diagnostics.length).toBeLessThanOrEqual(20);
      if (reply.body.diagnostics.length === 20) {
        expect(reply.body.moreDiagnostics).toBeGreaterThan(0);
      }
    }
    expect((await mcp('validate', { spec })).body.moreDiagnostics).toBeGreaterThan(300);
  });
});
