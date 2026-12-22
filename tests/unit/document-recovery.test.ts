/**
 * What a writer is told and can do when a save cannot go as planned: a layout
 * that could not be kept is reported with where the old file went.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';

const ANCHORED = `version: 1
meta:
  title: Anchored # keep this note
blocks:
  - type: text
    id: first
    text: &shared Same words.
  - type: text
    id: second
    text: *shared
`;

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-recovery-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
  writeFileSync(join(root, 'notes.yaml'), ANCHORED);
});

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;

const call = (args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run({
    documentId: 'notes.yaml',
    ...args,
  });

const edit = (baseRevision: number, value: string) => ({
  action: 'patch',
  baseRevision,
  ops: [{ op: 'replace', path: '/blocks/@first/text', value }],
});

describe('a layout that cannot be kept', () => {
  it('is reported with the backup of the old file', async () => {
    const reply = await call(edit(1, 'New words.'));
    expect(reply).toMatchObject({ ok: true, layout: { preserved: false } });
    const { backup } = reply.layout;
    expect(backup).toMatch(/^\.ak-docs\/notes\.yaml\/backup\/[0-9a-f]{16}\.yaml$/u);
    expect(readFileSync(join(root, backup), 'utf8')).toBe(ANCHORED);
    expect(reply.layout.message).toContain(backup);
  });

  it('is warned about on the command line', async () => {
    let stderr = '';
    const code = await run(
      [
        'document',
        'patch',
        'notes.yaml',
        JSON.stringify(edit(1, 'x').ops),
        '--base',
        '1',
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
    expect(code).toBe(0);
    expect(stderr).toMatch(/warning: .*\.ak-docs\/notes\.yaml\/backup\//u);
  });

  it('is not mentioned when the layout was kept', async () => {
    writeFileSync(
      join(root, 'notes.yaml'),
      ANCHORED.replace('&shared ', '').replace('*shared', 'Other.'),
    );
    const reply = await call(edit(1, 'New words.'));
    expect(reply.ok).toBe(true);
    expect(reply.layout).toBeUndefined();
  });
});
