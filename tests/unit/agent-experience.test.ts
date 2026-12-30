import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { handleMcpMessage, type McpContext } from '../../src/mcp-server.js';
import { searchCatalog } from '../../src/registry/catalog-search.js';
import { describeBatch } from '../../src/registry/describe-many.js';
import { repair } from '../../src/spec/repair.js';
import { validate } from '../../src/spec/validate.js';

const workspace = mkdtempSync(join(tmpdir(), 'ak-render-ax-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));
const context: McpContext = { cwd: workspace, home: workspace };

const page = (blocks: string) => `version: 1\nmeta: {title: Guesses}\nblocks:\n${blocks}`;

const DECK = `kind: deck
version: 1
meta: { title: Plan }
slides:
  - layout: title-content
    objects:
      - { type: text, slot: title, text: Three things }
      - { type: text, slot: body, items: [One, Two, Three] }
`;

const BROKEN = page(`  # the launch dates
  - type: timeline
    items:
      - {time: 2024, title: Start}
`);

interface Reply {
  isError?: boolean;
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
}

async function call(name: string, args: Record<string, unknown>): Promise<Reply> {
  const response = await handleMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    context,
  );
  return response?.result as Reply;
}

const textOf = (reply: Reply) => reply.content[0]?.text ?? '';

function save(name: string, content: string): string {
  const file = join(workspace, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

function cli(args: string[]) {
  let out = '';
  let err = '';
  const code = run(args, {
    stdout: (text: string) => {
      out += text;
    },
    stderr: (text: string) => {
      err += text;
    },
  });
  return { code, out, err };
}

describe('common wrong guesses', () => {
  it.each([
    ['timeline', 'items:\n      - {time: "2024", title: Start}', 'time', 'when'],
    [
      'timeline',
      'items:\n      - {when: "2024", title: Start, description: Go}',
      'description',
      'text',
    ],
    ['checklist', 'items:\n      - {text: Ship, checked: true}', 'checked', 'done'],
    ['section', 'title: Part\n    children:\n      - {type: text, text: Hi}', 'children', 'blocks'],
  ])('renames a wrong %s key safely', (type, body, from, to) => {
    const result = repair(page(`  - type: ${type}\n    ${body}\n`));
    expect(result.ok).toBe(true);
    expect(result.text).toContain(`${to}:`);
    expect(result.text).not.toContain(`${from}:`);
  });

  it('quotes a number as it was written and keeps comments', () => {
    const result = repair(
      page(`  # keep me
  - type: text
    text: 1.50
`),
    );
    expect(result.ok).toBe(true);
    expect(result.text).toContain('text: "1.50"');
    expect(result.text).toContain('# keep me');
  });

  it('renames a key and quotes its number in one repair', () => {
    const result = repair(BROKEN);
    expect(result.ok).toBe(true);
    expect(result.changes.map((change) => change.rule)).toEqual([
      'property/alias',
      'string/from-number',
    ]);
    expect(result.text).toContain('when: "2024"');
    expect(result.text).toContain('# the launch dates');
  });

  it('reads a lone string in an object list as its text', () => {
    const result = repair(page('  - type: checklist\n    items:\n      - Ship it\n'));
    expect(result.ok).toBe(true);
    expect(result.spec).toMatchObject({ blocks: [{ items: [{ text: 'Ship it' }] }] });
  });

  it('leaves a choice between two wrong names to the author', () => {
    const result = repair(
      page('  - type: timeline\n    items:\n      - {time: "1", date: "2", title: T}\n'),
    );
    expect(result.changed).toBe(false);
  });

  it('says to quote a value a comma split in a flow map', () => {
    const result = validate(
      page('  - type: checklist\n    items:\n      - { text: Yes, two months free. }\n'),
    );
    expect(result.diagnostics.map((item) => item.message).join('\n')).toContain(
      'quote the whole value: text: "Yes, two months free."',
    );
  });
});

describe('discovery', () => {
  it.each(['funnel', 'heatmap', 'donut'])('finds the chart block for "%s"', (kind) => {
    expect(searchCatalog(kind)[0]).toMatchObject({ type: 'chart', use: `kind: ${kind}` });
  });

  it('points a deck search at describe deck', () => {
    expect(searchCatalog('investor update deck')[0]).toMatchObject({
      type: 'deck',
      use: 'describe deck',
    });
  });

  it('names the blocks slot and the series fields in the compact form', () => {
    const text = JSON.stringify(describeBatch(['grid', 'chart'], { compact: true }));
    expect(text).toContain('"slots":["blocks: any');
    expect(text).toContain('series: [{label, values: [number]}] or {field}');
  });

  it('describes the rest of a batch with an unknown type in it', () => {
    const described = describeBatch(['kpi', 'KPIS', 'investment-report'], { compact: true });
    expect(described[0]).toMatchObject({ type: 'kpi' });
    expect(described[1]).toMatchObject({ type: 'KPIS', closest: expect.arrayContaining(['kpi']) });
    expect(JSON.stringify(described[2])).toContain('compose');
  });

  it('suggests the command for a mistyped one', () => {
    const result = cli(['valdiate', 'page.yaml']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('did you mean "validate"?');
  });
});

describe('local MCP file argument', () => {
  it('repairs a spec file in place and returns no spec', async () => {
    const file = save('repair.yaml', BROKEN);
    const reply = await call('repair', { file: 'repair.yaml' });
    expect(reply.isError).toBeUndefined();
    const result = JSON.parse(textOf(reply));
    expect(result).toMatchObject({ ok: true, written: true });
    expect(result).not.toHaveProperty('spec');
    expect(readFileSync(file, 'utf8')).toContain('when: "2024"');
    expect(readFileSync(file, 'utf8')).toContain('# the launch dates');
  });

  it('leaves alone a file that is not a spec, and one outside the directory', async () => {
    const manifest = '{ "name": "x", "version": "1.0.0" }\n';
    const file = save('package.json', manifest);
    expect((await call('repair', { file: 'package.json' })).isError).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(manifest);
    const elsewhere = mkdtempSync(join(tmpdir(), 'ak-render-ax-out-'));
    writeFileSync(join(elsewhere, 'x.yaml'), BROKEN);
    const outside = await call('repair', { file: join(elsewhere, 'x.yaml') });
    expect(textOf(outside)).toContain('outside');
    expect(readFileSync(join(elsewhere, 'x.yaml'), 'utf8')).toBe(BROKEN);
    rmSync(elsewhere, { recursive: true, force: true });
    expect((await call('repair', { file: 'repair.yaml', spec: BROKEN })).isError).toBe(true);
  });

  it('audits and publishes a spec file', async () => {
    save('ok.yaml', page('  - type: text\n    text: hello\n'));
    for (const name of ['audit-ui', 'audit-motion']) {
      expect((await call(name, { file: 'ok.yaml' })).isError, name).toBeUndefined();
    }
    const published = await call('publish', { file: 'ok.yaml', out: 'ok.html' });
    expect(JSON.parse(textOf(published))).toMatchObject({ ok: true });
    const both = await call('publish', { file: 'ok.yaml', intent: 'news-digest', out: 'x.html' });
    expect(textOf(both)).toContain('not both');
  });
});

describe('local MCP export', () => {
  it('writes an editable PowerPoint of a deck file', async () => {
    save('deck.yaml', DECK);
    const reply = await call('export', { file: 'deck.yaml', format: 'pptx', out: 'out/deck.pptx' });
    expect(JSON.parse(textOf(reply))).toMatchObject({ ok: true, format: 'pptx' });
    expect(readFileSync(join(workspace, 'out/deck.pptx')).subarray(0, 2).toString()).toBe('PK');
  });

  it.each([
    [{ format: 'pptx', out: 'a.pptx' }, 'deck'],
    [{ format: 'pdf', out: 'a.png' }, '"out" must end in .pdf'],
    [{ format: 'gif', out: 'a.gif' }, '"format" must be one of'],
    [{ format: 'pdf', out: 'a.pdf', show: true }, '"show" only applies to format png'],
    [{ format: 'png', out: 'a.png', slides: [1] }, '"slides" picks slides of a deck'],
    [{ format: 'png', out: 'a.png', width: 10 }, '"width" must be a number'],
    [{ format: 'png', out: 'a.png', allowFallback: true }, '"allowFallback" only applies'],
  ])('refuses %j before opening a browser', async (args, message) => {
    const reply = await call('export', { spec: page('  - type: text\n    text: hi\n'), ...args });
    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toContain(message);
  });
});

describe('server instructions', () => {
  it('names the skill only to a client that can read it', async () => {
    const legacy = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {} },
      },
      context,
    );
    expect(JSON.stringify(legacy?.result)).not.toContain('skill://');
  });
});
