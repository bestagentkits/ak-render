import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../../src/cli.js';
import { designsFromEnv } from '../../src/mcp/mcp-canvas-tool.js';
import { handleMcpLine } from '../../src/mcp/mcp-stdio-transport.js';
import { type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace;
beforeEach(() => {
  ws = workspace();
  // The command line finds its state under the home folder.
  vi.stubEnv('HOME', ws.home);
  vi.stubEnv('USERPROFILE', ws.home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  ws.close();
});

async function cli(verb: string, ...args: string[]) {
  let out = '';
  let err = '';
  const code = await run(['canvas', verb, ...args], {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
  });
  return { code, err, answer: out === '' ? undefined : JSON.parse(out) };
}

async function mcp(method: string, params: unknown, designs = true) {
  const context = {
    cwd: ws.root,
    home: ws.home,
    ...(designs ? { designs: { service: ws.service } } : {}),
  };
  const line = await handleMcpLine(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    context,
  );
  return JSON.parse(line as string).result;
}

const call = async (args: Record<string, unknown>) => {
  const result = await mcp('tools/call', { name: 'canvas', arguments: args });
  return { isError: result.isError === true, answer: JSON.parse(result.content[0].text) };
};

const file = () => join(ws.root, 'cards.akdesign');

describe('canvas over MCP and the command line', () => {
  it('lists the tool only when a designs folder was approved', async () => {
    const names = async (designs: boolean) =>
      ((await mcp('tools/list', {}, designs)).tools as Array<{ name: string }>).map((t) => t.name);
    expect(await names(true)).toContain('canvas');
    expect(await names(false)).not.toContain('canvas');
    const warnings: string[] = [];
    expect(
      designsFromEnv({ AK_RENDER_DESIGNS_DIR: 'gone' }, ws.root, ws.home, (l) => warnings.push(l)),
    ).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(designsFromEnv({}, ws.root, ws.home, () => {})).toBeUndefined();
  });

  it('offers no way to make a grant', async () => {
    const tool = ((await mcp('tools/list', {})).tools as Array<{ name: string }>).find(
      (entry) => entry.name === 'canvas',
    ) as unknown as { inputSchema: { properties: { action: { enum: string[] } } } };
    expect(tool.inputSchema.properties.action.enum).not.toContain('grant');
    const { isError } = await call({ action: 'grant', file: 'cards.akdesign' });
    expect(isError).toBe(true);
  });

  it('keeps a locked mixed batch atomic through both CLI and MCP', async () => {
    const original = readFileSync(file());
    const grant = await cli('grant', file(), '--ids', 'card', '--allow', 'content,geometry');
    expect(grant.code).toBe(0);
    const revision = ws.revision();
    const ops = [
      { type: 'set', id: 'title', props: { text: 'Updated' } },
      { type: 'set', id: 'rule', props: { width: 10 } },
    ];
    const refused = await cli(
      'preview',
      file(),
      '--revision',
      revision,
      '--args',
      JSON.stringify({ ops }),
    );
    expect(refused.code).toBe(1);
    expect(refused.answer).toMatchObject({
      ok: false,
      code: 'DOC_FORBIDDEN',
      rejected: [{ objectId: 'rule', reason: 'locked', aspect: 'geometry' }],
    });
    expect(refused.answer).not.toHaveProperty('proposalId');
    expect(readFileSync(file())).toEqual(original);
    const viaMcp = await call({
      action: 'preview',
      file: 'cards.akdesign',
      baseRevision: revision,
      ops,
    });
    expect(viaMcp.answer).toEqual(refused.answer);
    expect(readFileSync(file())).toEqual(original);
  });

  it('rejects a confirmed proposal after the designer adds a lock', async () => {
    const grant = await cli('grant', file(), '--ids', 'card', '--allow', 'content');
    expect(grant.code).toBe(0);
    const baseRevision = ws.revision();
    const preview = await call({
      action: 'preview',
      file: 'cards.akdesign',
      baseRevision,
      ops: [{ type: 'set', id: 'title', props: { text: 'Updated' } }],
    });
    expect(preview.answer.ok).toBe(true);
    const proposalId = preview.answer.proposalId as string;
    const doc = ws.read();
    const title = doc.nodes.title;
    if (!title) throw new Error('Missing fixture title');
    ws.write({ ...doc, nodes: { ...doc.nodes, title: { ...title, locks: { content: true } } } });
    const locked = ws.text();
    const conflict = { ok: false, code: 'DOC_CONFLICT', head: ws.revision() };
    const result = await cli(
      'apply',
      file(),
      '--proposal',
      proposalId,
      '--revision',
      baseRevision,
      '--yes',
    );
    expect(result.code).toBe(1);
    expect(result.answer).toMatchObject(conflict);
    expect(ws.text()).toBe(locked);
    const viaMcp = await call({
      action: 'apply',
      file: 'cards.akdesign',
      proposalId,
      baseRevision,
      confirm: true,
    });
    expect(viaMcp.answer).toMatchObject(conflict);
    expect(ws.text()).toBe(locked);
  });

  it('gives the same answers, from grant to apply', async () => {
    const granted = await cli('grant', file(), '--ids', 'card', '--allow', 'content');
    expect(granted).toMatchObject({ code: 0, answer: { ok: true } });
    expect(granted.answer.grant).not.toHaveProperty('file');

    const fromCli = await cli('inspect', file());
    const fromMcp = await call({ action: 'inspect', file: 'cards.akdesign' });
    expect(fromCli.answer).toEqual(fromMcp.answer);

    const revision = fromMcp.answer.revision as string;
    const ops = [{ type: 'set', id: 'title', props: { text: 'From either side' } }];
    const previewCli = await cli(
      'preview',
      file(),
      '--revision',
      revision,
      '--args',
      JSON.stringify({ ops }),
    );
    const previewMcp = await call({
      action: 'preview',
      file: 'cards.akdesign',
      baseRevision: revision,
      ops,
    });
    expect(previewCli.answer).toEqual(previewMcp.answer);

    const refusedOps = [{ type: 'set', id: 'note', props: { text: 'no' } }];
    const refusedCli = await cli(
      'preview',
      file(),
      '--revision',
      revision,
      '--args',
      JSON.stringify({ ops: refusedOps }),
    );
    expect(refusedCli.code).toBe(1);
    expect(refusedCli.answer).toEqual(
      (
        await call({
          action: 'preview',
          file: 'cards.akdesign',
          baseRevision: revision,
          ops: refusedOps,
        })
      ).answer,
    );

    const id = previewCli.answer.proposalId as string;
    const unconfirmed = await cli('apply', file(), '--proposal', id, '--revision', revision);
    expect(unconfirmed).toMatchObject({ code: 1, answer: { code: 'DOC_FORBIDDEN' } });
    const applied = await cli('apply', file(), '--proposal', id, '--revision', revision, '--yes');
    expect(applied).toMatchObject({ code: 0, answer: { ok: true } });
    expect(
      await call({
        action: 'apply',
        file: 'cards.akdesign',
        proposalId: id,
        baseRevision: revision,
        confirm: true,
      }),
    ).toMatchObject({ answer: { replay: true, revision: applied.answer.revision } });
  });

  it('takes the idempotency key from its own flag', async () => {
    await cli('grant', file(), '--ids', 'card', '--allow', 'content');
    const { revision } = (await cli('inspect', file())).answer;
    const propose = async (text: string) => {
      const ops = [{ type: 'set', id: 'title', props: { text } }];
      const args = JSON.stringify({ ops });
      return (await cli('preview', file(), '--revision', revision, '--args', args)).answer
        .proposalId as string;
    };
    const apply = (proposal: string) =>
      cli(
        'apply',
        file(),
        '--proposal',
        proposal,
        '--revision',
        revision,
        '--yes',
        '--idempotency-key',
        'retitle',
      );
    const [first, second] = [await propose('First'), await propose('Second')];
    expect((await apply(first)).answer).toMatchObject({ ok: true });
    expect((await apply(second)).answer).toMatchObject({ code: 'DOC_BAD_REQUEST' });
  });

  it('ends a grant, and keeps nothing on a dry run', async () => {
    const dry = await cli('grant', file(), '--ids', 'card', '--dry-run');
    expect(dry.answer).toMatchObject({ ok: true, dryRun: true });
    expect((await cli('grants', file())).answer.grants).toEqual([]);
    const made = await cli('grant', file(), '--ids', 'card');
    const id = made.answer.grant.id as string;
    expect((await cli('revoke', file(), '--grant', id)).answer).toMatchObject({ revoked: true });
    expect((await cli('grants', file())).answer.grants).toEqual([]);
  });

  it('says what is wrong with a command line', async () => {
    for (const [verb, ...args] of [
      ['grant', file()],
      ['grant', file(), '--ids', 'nothing-here'],
    ])
      expect((await cli(verb as string, ...args)).code).toBe(1);
    expect((await cli('inspect', file(), '--args', 'not json')).code).toBe(2);
    expect((await cli('inspect', file(), '--bogus')).code).toBe(2);
    expect((await cli('preview')).code).toBe(2);
    expect((await cli('inspect', join(ws.root, 'gone.akdesign'))).code).toBe(1);
  });

  it('exports to a new file in the folder without putting its bytes in the reply', async () => {
    const out = { action: 'export', file: 'cards.akdesign', format: 'yaml', out: 'cards.yaml' };
    const dry = await call({ ...out, dryRun: true });
    expect(dry.answer).toMatchObject({ ok: true, dryRun: true });
    expect(existsSync(join(ws.root, 'cards.yaml'))).toBe(false);
    const { answer } = await call(out);
    expect(answer).toMatchObject({ ok: true, out: 'cards.yaml', format: 'yaml' });
    expect(readFileSync(join(ws.root, 'cards.yaml'), 'utf8')).toContain('Spring sale');
    expect(JSON.stringify(answer)).not.toContain('Spring sale');
    expect((await call(out)).isError).toBe(true);
    for (const bad of ['../out.yaml', '.hidden.yaml', 'no-folder/out.yaml'])
      expect((await call({ ...out, out: bad })).isError).toBe(true);
  });

  it('exports one frame as SVG', async () => {
    const { answer } = await call({
      action: 'export',
      file: 'cards.akdesign',
      format: 'svg',
      frame: 'board',
      out: 'board.svg',
    });
    expect(answer).toMatchObject({ ok: true, out: 'board.svg', frame: 'board' });
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(4096);
    expect(existsSync(join(ws.root, 'board.svg'))).toBe(true);
  });
});

describe('the command line says what to do', () => {
  it('accepts --profile on every verb and changes nothing', async () => {
    const verbs = ['grant', 'grants', 'revoke', 'list', 'create', 'inspect', 'selection'];
    verbs.push('query', 'preview', 'variants', 'apply', 'diff', 'audit');
    for (const verb of verbs) {
      const plain = await cli(verb);
      const profiled = await cli(verb, '--profile');
      expect(profiled.err).not.toContain('--profiler');
      expect([verb, profiled.code]).toEqual([verb, plain.code]);
    }
  });

  it('answers a missing folder as a refusal', async () => {
    const answer = await cli('inspect', join(ws.root, 'no-folder', 'x.akdesign'));
    expect(answer).toMatchObject({ code: 1, answer: { ok: false, code: 'DOC_NOT_FOUND' } });
  });

  it('narrows an audit with --under and prints the usage of a verb', async () => {
    expect(await cli('audit', file(), '--under', 'card')).toMatchObject({ code: 0 });
    let out = '';
    const code = await run(['canvas', 'audit', '--help'], {
      stdout: (text) => {
        out += text;
      },
      stderr: () => {},
    });
    expect({ code, out }).toMatchObject({ code: 0, out: expect.stringContaining('--under') });
    expect(out).toContain('--args-file');
  });

  it('lets a person revoke a one-time grant that has ended', async () => {
    const id = ws.grant(['card'], { once: true });
    const next = ws.read();
    next.name = 'Moved on';
    ws.write(next);
    expect((await cli('grants', file())).answer.grants).toEqual([]);
    expect((await cli('revoke', file(), '--grant', id)).answer).toMatchObject({ revoked: true });
  });

  it('names MCP arguments, not command line flags, in an export refusal', async () => {
    const out = { action: 'export', file: 'cards.akdesign', format: 'yaml', out: 'c.yaml' };
    await call(out);
    const { answer } = await call(out);
    expect(answer.message).not.toContain('--');
  });
});
