import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { deck } from '../../src/index.js';
import { handleMcpMessage } from '../../src/mcp-server.js';

const report = readFileSync(
  new URL('../../fixtures/decks/long-report.md', import.meta.url),
  'utf8',
);

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-deck-agent-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const room = () => mkdtempSync(join(scratch, 'w-'));

const outline = (content: Record<string, unknown> = {}) => {
  const result = composeDeckOutline({ report, durationMinutes: 20, ...content });
  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  return result.spec as unknown as {
    slides: {
      id: string;
      duration: number;
      section?: string;
      notes?: string;
      sources?: { ref: string }[];
    }[];
  };
};

describe('deck outline from a long report', () => {
  it('adds up to the requested time, with notes and source references', () => {
    const { slides } = outline({ reportRef: 'reports/growth.md' });
    expect(slides.reduce((total, s) => total + s.duration, 0)).toBe(1200);
    const talk = slides.filter((s) => s.section !== undefined);
    expect(new Set(talk.map((s) => s.section))).toEqual(
      new Set(['Regional growth review', 'Where we are', 'What we learned', 'Plan', 'Risks']),
    );
    expect(talk.every((s) => s.notes !== undefined && s.notes !== '')).toBe(true);
    const where = talk.find((s) => s.section === 'Where we are');
    expect(where?.sources?.[0]?.ref).toBe('reports/growth.md#where-we-are');
  });

  it('is repeatable and keeps every duration exact', () => {
    expect(outline()).toEqual(outline());
    for (const durationMinutes of [1, 7, 45.5, 180]) {
      const { slides } = outline({ durationMinutes });
      expect(slides.reduce((total, s) => total + s.duration, 0)).toBe(durationMinutes * 60);
      expect(slides.every((s) => s.duration >= 1)).toBe(true);
    }
  });

  it('reads a Page Spec and points at its block ids', () => {
    const page = {
      version: 1,
      meta: { title: 'Quarter', lang: 'vi' },
      blocks: [
        { type: 'section', id: 'revenue', title: 'Doanh thu', blocks: [] },
        { type: 'text', text: 'Doanh thu tăng mỗi quý.' },
      ],
    };
    const { slides } = outline({ report: page });
    expect(slides.find((s) => s.section === 'Doanh thu')?.sources?.[0]?.ref).toBe('report#revenue');
  });

  const noteText = (report: unknown) =>
    outline({ report })
      .slides.flatMap((s) => (s.notes === undefined ? [] : [s.notes]))
      .join('\n');
  const story = (title: string) => ({ type: 'story', title });

  it('reads the stories of an editorial layout, region by region', () => {
    const notes = noteText({
      version: 1,
      meta: { title: 'Daily' },
      blocks: [
        {
          type: 'editorial-layout',
          lead: [story('Lead story')],
          secondary: [story('Second story')],
          aside: [story('Rail story')],
        },
      ],
    });
    expect(notes).toBe('Lead story\nSecond story\nRail story');
  });

  it.each([
    ['sidebar-layout', 'sidebar'],
    ['main-aside', 'aside'],
    ['rail-layout', 'rail'],
  ])('reads the blocks beside a %s after its main blocks', (type, slot) => {
    const notes = noteText({
      version: 1,
      meta: { title: 'T' },
      blocks: [
        {
          type,
          blocks: [{ type: 'text', text: 'Main words.' }],
          [slot]: [{ type: 'text', text: 'Side words.' }],
        },
      ],
    });
    expect(notes).toBe('Main words.\nSide words.');
  });

  it('reads the blocks inside an item after the words of that item', () => {
    const inside = (text: string) => [{ type: 'text', text }];
    const notes = noteText({
      version: 1,
      meta: { title: 'T' },
      blocks: [
        {
          type: 'tabs',
          items: [
            { title: 'First tab', blocks: inside('Inside first.') },
            { title: 'Second tab', blocks: inside('Inside second.') },
          ],
        },
      ],
    });
    expect(notes).toBe('First tab\nInside first.\nSecond tab\nInside second.');
  });

  it('takes the deck language from the locale of a Page Spec', () => {
    const { spec } = composeDeckOutline({
      report: {
        version: 1,
        meta: { title: 'Bản tin', locale: 'vi' },
        blocks: [{ type: 'text', text: 'Doanh thu tăng mỗi quý.' }],
      },
    });
    expect(spec?.meta).toMatchObject({ lang: 'vi' });
    expect(JSON.stringify(spec)).toContain('Nội dung');
  });

  it.each(['vi_VN', 'EN', ''])('ignores the malformed page locale %j', (locale) => {
    const result = composeDeckOutline({
      report: {
        version: 1,
        meta: { title: 'Q3', locale },
        blocks: [{ type: 'text', text: 'Up.' }],
      },
    });
    expect(result.ok).toBe(true);
    expect(result.spec?.meta).not.toHaveProperty('lang');
  });

  it.each([
    [{ report: '' }, 'content.report'],
    [{ report, durationMinutes: 0 }, 'content.durationMinutes'],
    [{ report, reportRef: '../secret.md' }, 'content.reportRef'],
    [{ report, reportRef: 'https://example.com/a' }, 'content.reportRef'],
    [{ report, extra: true }, 'content'],
  ])('refuses %j', (content, path) => {
    const result = composeDeckOutline(content);
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.path).toBe(path);
  });
});

/** A small deck with a chart, a locked title and private notes. */
const quarterly = () => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Quarterly' },
  slides: [
    {
      id: 'numbers',
      layout: 'chart',
      notes: 'PRIVATE NOTE',
      objects: [
        { id: 'numbers-title', type: 'text', slot: 'title', text: 'Revenue', locks: ['content'] },
        {
          id: 'numbers-chart',
          type: 'chart',
          slot: 'chart',
          chart: 'column',
          categories: ['Q1', 'Q2'],
          series: [{ name: 'Revenue', values: [1, 2] }],
          alt: 'Revenue rose.',
        },
      ],
    },
    {
      id: 'end',
      layout: 'closing',
      objects: [{ id: 'end-title', type: 'text', slot: 'title', text: 'Thanks' }],
    },
  ],
});

type Answer = Record<string, any>;

const workspaceWith = async (input: unknown = quarterly()) => {
  const root = room();
  const workspace = createDocumentWorkspace({ root, actor: { kind: 'agent' } });
  const call = (args: Record<string, unknown>) => workspace.run(args) as Promise<Answer>;
  const created = await call({ action: 'create', documentId: 'talk', spec: input });
  expect(created.ok).toBe(true);
  return { root, call, created };
};
const series = {
  op: 'replace',
  path: '/slides/@numbers/objects/@numbers-chart/series',
  value: [{ name: 'Revenue', values: [3, 4] }],
};
const change = (ops: unknown[], extra: Record<string, unknown> = {}) => ({
  action: 'patch',
  documentId: 'talk',
  baseRevision: 1,
  ops,
  ...extra,
});
const stored = async (call: (a: Record<string, unknown>) => Promise<Answer>) =>
  (await call({ action: 'get', documentId: 'talk', includeSpec: true })).spec;

describe('decks as documents', () => {
  it('answers get with ids, titles and locks, never notes', async () => {
    const { call, created } = await workspaceWith();
    expect(created.outline.map((e: Answer) => e.key)).toEqual([
      'numbers',
      'numbers-title',
      'numbers-chart',
      'end',
      'end-title',
    ]);
    const got = await call({ action: 'get', documentId: 'talk' });
    expect(got.outline[1]).toMatchObject({ locks: ['content'], in: 'numbers' });
    expect(JSON.stringify(got)).not.toContain('PRIVATE');
    const one = await call({ action: 'get', documentId: 'talk', blocks: ['numbers-chart'] });
    expect(one.blocks).toEqual([quarterly().slides[0]?.objects[1]]);
  });

  it('updates a chart after a manual move and keeps the new frame', async () => {
    const { call } = await workspaceWith();
    const moved = deck.moveObject((await stored(call)) as never, 'numbers-chart', {
      frame: { x: 100, y: 200, w: 900, h: 400 },
    });
    const manual = await call({
      action: 'patch',
      documentId: 'talk',
      baseRevision: 1,
      spec: moved.deck,
      confirm: true,
    });
    expect(manual).toMatchObject({ ok: true });
    const updated = await call(change([series], { baseRevision: 2 }));
    expect(updated).toMatchObject({ ok: true, revision: { revision: 3 } });
    expect(updated.revision.changedBlocks).toEqual(['numbers-chart']);
    const after = await stored(call);
    expect(after.slides[0].objects[1].frame).toEqual({ x: 100, y: 200, w: 900, h: 400 });
    expect(after.slides[0].objects[1].series[0].values).toEqual([3, 4]);
    expect(after.slides[1]).toEqual(quarterly().slides[1]);
    // The reply to a small edit stays small.
    expect(JSON.stringify(updated).length).toBeLessThan(800);
  });

  it('refuses a locked change, a stale base, and writes nothing on a dry run', async () => {
    const { root, call } = await workspaceWith();
    const file = () => readFileSync(join(root, 'talk.yaml'), 'utf8');
    const before = file();
    const title = '/slides/@numbers/objects/@numbers-title';
    const locked = await call(change([{ op: 'replace', path: `${title}/text`, value: 'New' }]));
    expect(locked).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    expect(locked.diagnostics[0].message).toContain('content lock');
    const sneaky = await call(
      change([
        { op: 'remove', path: `${title}/locks` },
        { op: 'replace', path: `${title}/text`, value: 'New' },
      ]),
    );
    expect(sneaky.ok).toBe(false);
    const dry = await call(change([series], { dryRun: true }));
    expect(dry).toMatchObject({ ok: true, dryRun: true, changedBlocks: ['numbers-chart'] });
    expect(file()).toBe(before);
    await call(change([series]));
    const stale = await call(change([{ ...series, value: [{ name: 'R', values: [9, 9] }] }]));
    expect(stale).toMatchObject({ ok: false, code: 'DOC_CONFLICT', currentRevision: 2 });
    expect(stale.overlap).toEqual(['numbers-chart']);
  });

  it('replays a repeated request as one revision', async () => {
    const { call } = await workspaceWith();
    const request = change([series], { idempotencyKey: 'chart-1' });
    const first = await call(request);
    const again = await call(request);
    expect(again.revision.revision).toBe(first.revision.revision);
    const history = await call({ action: 'history', documentId: 'talk' });
    expect(history.revisions).toHaveLength(2);
  });

  it('replaces one slide by id and leaves the rest as they were', async () => {
    const { call } = await workspaceWith();
    const slide = {
      layout: 'closing',
      objects: [{ id: 'end-title', type: 'text', slot: 'title', text: 'Questions' }],
    };
    const done = await call(change([{ op: 'replace', path: '/slides/@end', value: slide }]));
    expect(done.revision.changedBlocks).toEqual(['end-title']);
    const after = await stored(call);
    expect(after.slides[1].id).toBe('end');
    expect(after.slides[0]).toEqual(quarterly().slides[0]);
  });

  it('exports a reading copy without notes, only with confirm', async () => {
    const { root, call } = await workspaceWith();
    const request = { action: 'export', documentId: 'talk', out: 'talk.html' };
    expect(await call(request)).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    expect((await call({ ...request, confirm: true })).ok).toBe(true);
    const html = readFileSync(join(root, 'talk.html'), 'utf8');
    expect(html).toContain('Revenue');
    expect(html).not.toContain('PRIVATE NOTE');
  });
});

const cli = async (args: string[]) => {
  let stdout = '';
  let stderr = '';
  const code = await run(args, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
};

describe('command line', () => {
  it('composes a deck from a report file, audits it and patches it', async () => {
    const dir = room();
    writeFileSync(join(dir, 'report.md'), report);
    writeFileSync(
      join(dir, 'in.yaml'),
      'intent: deck-outline\ncontent: { reportFile: report.md, durationMinutes: 20 }\n',
    );
    const out = join(dir, 'deck.yaml');
    const composed = await cli(['compose', join(dir, 'in.yaml'), '--spec-out', out, '--json']);
    expect(composed.stderr).toBe('');
    expect(JSON.parse(composed.stdout)).toMatchObject({ ok: true, kind: 'deck' });
    const audit = await cli(['audit-ui', out, '--json']);
    expect(JSON.parse(audit.stdout)).toMatchObject({ kind: 'deck', seconds: 1200 });
    writeFileSync(
      join(dir, 'ops.json'),
      JSON.stringify([
        { op: 'replace', path: '/slides/@cover/objects/@cover-title/text', value: 'Renamed' },
      ]),
    );
    const patched = await cli(['patch', out, join(dir, 'ops.json')]);
    expect(patched.stderr).toBe('');
    expect(patched.code).toBe(0);
  });

  it('refuses a report file outside the input folder', async () => {
    const dir = room();
    writeFileSync(
      join(dir, 'in.yaml'),
      'intent: deck-outline\ncontent: { reportFile: ../report.md }\n',
    );
    expect((await cli(['compose', join(dir, 'in.yaml')])).code).toBe(1);
  });
});

describe('local MCP tools', () => {
  const tool = async (name: string, args: Record<string, unknown>) => {
    const reply = (await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      { cwd: scratch, home: scratch },
    )) as Answer;
    return reply.result as { isError?: boolean; content: { text: string }[] };
  };

  it('composes, validates, audits and renders a deck', async () => {
    const composed = await tool('compose', {
      intent: 'deck-outline',
      content: { report, durationMinutes: 20 },
      dryRun: true,
    });
    expect(composed.isError).toBeUndefined();
    const { spec } = JSON.parse(composed.content[0]?.text ?? '') as { spec: string };
    for (const name of ['validate', 'audit-ui']) {
      const result = await tool(name, { spec });
      expect(JSON.parse(result.content[0]?.text ?? '')).toMatchObject({ kind: 'deck' });
    }
    const rendered = await tool('render', { spec, out: 'talk.html' });
    expect(rendered.isError).toBeUndefined();
    expect(readFileSync(join(scratch, 'talk.html'), 'utf8')).toContain('data-ak-slide');
  });
});
