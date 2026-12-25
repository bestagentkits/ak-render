import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { compile, type JsonValue, materializeIds, patch, patchSpecText } from '../../src/index.js';
import { LOCAL_TOOLS } from '../../src/mcp/mcp-local-tools.js';
import { PATCH_TOOL } from '../../src/mcp/mcp-tool-definitions.js';
import { asLf, ENDINGS } from './line-endings.js';

function spec(): JsonValue {
  return {
    version: 1,
    meta: { title: 'Ổn định' },
    blocks: [
      { type: 'text', text: 'Một' },
      { type: 'section', title: 'Hai', blocks: [{ type: 'text', text: 'Con' }] },
      { type: 'code', id: 'snippet', text: 'echo 1' },
      { type: 'button', label: 'Copy', on: { click: [{ action: 'copy', target: 'snippet' }] } },
    ],
  };
}

describe('patch with stableIds', () => {
  it('writes derived ids first, so a structural edit renumbers nothing', () => {
    const before = materializeIds(spec());
    const section = before.ids.find(({ pointer }) => pointer === '/blocks/1')?.id;
    const moved = patch(
      spec(),
      [
        { op: 'move', from: '/blocks/2', path: '/blocks/0' },
        { op: 'move', from: '/blocks/1', path: `/blocks/@${section}/blocks/0` },
      ],
      {
        stableIds: true,
      },
    );
    expect(moved.ok).toBe(true);
    const leading = moved.changes.filter((change) => change.op === 'add');
    expect(leading.map((change) => change.path)).toEqual([
      '/blocks/0/id',
      '/blocks/1/id',
      '/blocks/1/blocks/0/id',
      '/blocks/3/id',
    ]);
    const idsBefore = new Set(before.ids.map(({ id }) => id));
    const idsAfter = JSON.stringify(moved.spec).match(/"id":"([^"]+)"/gu) ?? [];
    expect(idsAfter.map((entry) => entry.slice(6, -1)).sort()).toEqual([...idsBefore].sort());
  });

  it('gives a copied block fresh ids and keeps the original page unchanged without edits', () => {
    const copied = patch(spec(), [{ op: 'copy', from: '/blocks/2', path: '/blocks/-' }], {
      stableIds: true,
    });
    expect(copied.ok).toBe(true);
    expect((copied.spec as { blocks: { id: string }[] }).blocks.at(-1)?.id).toBe('snippet-copy');
    const plain = patch(spec(), [{ op: 'copy', from: '/blocks/2', path: '/blocks/-' }]);
    expect(plain.ok).toBe(false);
    const idsOnly = patch(spec(), [], { stableIds: true });
    expect(compile(idsOnly.spec).html).toBe(compile(spec()).html);
  });

  it('refuses a delete that leaves a target naming no block', () => {
    const removed = patch(spec(), [{ op: 'remove', path: '/blocks/@snippet' }], {
      stableIds: true,
    });
    expect(removed.ok).toBe(false);
    expect(removed.diagnostics.map((diagnostic) => diagnostic.path)).toContain(
      '$.blocks[2].on.click[0].target',
    );
  });

  it.each(ENDINGS)('keeps YAML comments when it writes the ids into text with %s', (_, eol) => {
    const yaml = [
      'version: 1',
      'meta: { title: Ổn định }',
      'blocks:',
      '  # the opening line',
      '  - type: text',
      '    text: Một',
      '  - type: text',
      '    text: Hai',
      '',
    ].join(eol);
    const moved = patchSpecText(yaml, [{ op: 'move', from: '/blocks/0', path: '/blocks/1' }], {
      stableIds: true,
    });
    expect(moved.ok).toBe(true);
    expect(moved.preserved).toBe(true);
    expect(asLf(moved.text, eol)).toContain('# the opening line');
    expect(moved.text).toMatch(/id: n-[a-z0-9]{10}/u);
  });

  it('is on the CLI patch command and the MCP patch tool', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stable-ids-'));
    const file = join(dir, 'page.json');
    writeFileSync(file, `${JSON.stringify(spec(), null, 2)}\n`);
    let out = '';
    const code = await run(
      [
        'patch',
        file,
        '[{"op":"copy","from":"/blocks/2","path":"/blocks/-"}]',
        '--stable-ids',
        '--json',
      ],
      { stdout: (text: string) => (out += text), stderr: () => undefined },
    );
    expect(code).toBe(0);
    expect(JSON.parse(out).written).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('"snippet-copy"');

    const reply = PATCH_TOOL.run(
      { spec: spec(), ops: [{ op: 'remove', path: '/blocks/2' }], stableIds: true },
      undefined,
    ) as { isError?: boolean };
    expect(reply.isError).toBe(true);
  });
});

describe('patch with stableIds keeps the operation cap', () => {
  // Every op is the caller's own, though each looks like a leading id write.
  const ops = (count: number) =>
    Array.from({ length: count }, () => ({ op: 'add', path: '/blocks/0/id', value: 'x' }));
  const yaml = 'version: 1\nmeta:\n  title: Cap\nblocks:\n  - type: text\n    text: Một\n';

  it.each([false, true])(
    'refuses 261 caller ops (stableIds: %s), as data and as text',
    (stable) => {
      const options = stable ? { stableIds: true } : {};
      for (const result of [
        patch(spec(), ops(261), options),
        patchSpecText(yaml, ops(261), options),
      ]) {
        expect(result.applied).toBe(false);
        expect(result.diagnostics[0]?.message).toBe(
          'a patch holds at most 256 operations, received 261',
        );
      }
    },
  );

  it('counts only the caller ops, never the generated id writes', () => {
    const result = patchSpecText(yaml, ops(256), { stableIds: true });
    expect(result.applied).toBe(true);
    // The generated id write for the one block comes on top of the 256 ops.
    expect(result.changes).toHaveLength(257);
  });

  it.each([false, true])('refuses 261 ops through the MCP patch tool (stableIds: %s)', (stable) => {
    const args = (spec: unknown) => ({
      spec,
      ops: ops(261),
      ...(stable ? { stableIds: true } : {}),
    });
    for (const reply of [
      PATCH_TOOL.run(args(spec()), undefined),
      PATCH_TOOL.run(args(yaml), undefined),
    ]) {
      const { isError, content } = reply as { isError?: boolean; content: { text: string }[] };
      expect(isError).toBe(true);
      expect(content[0]?.text).toContain('at most 256 operations, received 261');
    }
  });

  it.each([false, true])(
    'refuses 261 ops through the local file patch (stableIds: %s)',
    async (stable) => {
      const dir = mkdtempSync(join(tmpdir(), 'ak-patch-cap-'));
      writeFileSync(join(dir, 'page.yaml'), yaml);
      const tool = LOCAL_TOOLS.find((candidate) => candidate.name === 'patch');
      const reply = (await tool?.run(
        { file: 'page.yaml', ops: ops(261), ...(stable ? { stableIds: true } : {}) },
        { cwd: dir } as never,
      )) as { isError?: boolean; content: { text: string }[] };
      expect(reply.isError).toBe(true);
      expect(reply.content[0]?.text).toContain('received 261');
      expect(readFileSync(join(dir, 'page.yaml'), 'utf8')).toBe(yaml);
    },
  );
});
