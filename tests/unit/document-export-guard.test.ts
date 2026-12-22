/** An export writes a new file. It never replaces a document or its history. */

import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { handleMcpMessage } from '../../src/mcp-server.js';

const spec = (title: string) =>
  `# ${title}\nversion: 1\nmeta:\n  title: ${title}\nblocks:\n  - type: text\n    text: Body.\n`;

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-export-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(join(root, 'nested'), { recursive: true });
  writeFileSync(join(root, 'report.yaml'), spec('Report'));
  writeFileSync(join(root, 'nested/other.yaml'), spec('Other'));
});

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;

const exportTo = (out: string): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run({
    action: 'export',
    documentId: 'report.yaml',
    out,
    confirm: true,
  });

/** Every file under the root with its bytes. */
function bytes(): Record<string, string> {
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  return Object.fromEntries(
    entries
      .filter((entry) => entry.isFile() && entry.name !== 'lock')
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path, readFileSync(path, 'utf8')];
      }),
  );
}

describe('export over a document', () => {
  it.each(['report.yaml', './report.yaml', 'nested/other.yaml'])(
    'is refused for %s, confirmed or not',
    async (out) => {
      await exportTo('first.html');
      const before = bytes();
      expect(await exportTo(out)).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
      expect(bytes()).toEqual(before);
    },
  );

  it('is refused through another name of the same file', async () => {
    linkSync(join(root, 'report.yaml'), join(root, 'alias.html'));
    expect(await exportTo('alias.html')).toMatchObject({ code: 'DOC_FORBIDDEN' });
    expect(readFileSync(join(root, 'report.yaml'), 'utf8')).toBe(spec('Report'));
  });

  it('is refused into the history folder, by name or through a link', async () => {
    await exportTo('first.html');
    symlinkSync(join(root, '.ak-docs'), join(root, 'history'), 'dir');
    const before = bytes();
    for (const out of ['.ak-docs/x.html', 'history/x.html', 'nested/.ak-docs/x.html']) {
      expect(await exportTo(out)).toMatchObject({ code: 'DOC_FORBIDDEN' });
    }
    expect(bytes()).toEqual(before);
    expect(existsSync(join(root, 'nested/.ak-docs'))).toBe(false);
  });

  it('is refused on the command line and over MCP', async () => {
    let stderr = '';
    const code = await run(
      [
        'document',
        'export',
        'report.yaml',
        '--out',
        'nested/other.yaml',
        '--confirm',
        '--root',
        root,
      ],
      {
        stdout: () => {},
        stderr: (text) => {
          stderr += text;
        },
      },
    );
    expect(code).toBe(1);
    expect(stderr).toContain('DOC_FORBIDDEN');
    const workspace = createDocumentWorkspace({ root, actor: { kind: 'agent' } });
    const reply = (await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'document',
          arguments: {
            action: 'export',
            documentId: 'report.yaml',
            out: 'report.yaml',
            confirm: true,
          },
        },
      },
      { documents: { workspace } } as never,
    )) as Reply;
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain('DOC_FORBIDDEN');
    expect(readFileSync(join(root, 'nested/other.yaml'), 'utf8')).toBe(spec('Other'));
  });

  it('still replaces an earlier reading copy once confirmed', async () => {
    expect(await exportTo('first.html')).toMatchObject({ ok: true });
    expect(await exportTo('first.html')).toMatchObject({ ok: true });
  });
});
