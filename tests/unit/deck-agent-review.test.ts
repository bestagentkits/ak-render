import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { handleMcpMessage } from '../../src/mcp-server.js';
import { patch } from '../../src/spec/patch.js';

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-deck-review-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const room = () => mkdtempSync(join(scratch, 'w-'));

type Answer = Record<string, any>;

const compose = (report: unknown, more: Record<string, unknown> = {}) =>
  composeDeckOutline({ report, ...more }) as unknown as Answer;

describe('report text on slides', () => {
  const paragraph =
    'Use Map<string> and snake_case_name when a < b and c > d, ~5 USD and 3 * 4 = 12.';

  it('keeps every word and sign in bullets and notes', () => {
    const slide = compose(`## A\n\n${paragraph}`).spec.slides[2];
    expect(slide.notes).toBe(paragraph);
    expect(slide.objects[1].items).toEqual([paragraph]);
  });

  it('does not end a bullet at an abbreviation', () => {
    const slide = compose('## A\n\nCosts fell by approx. 5 percent. Then rose.').spec.slides[2];
    expect(slide.objects[1].items).toEqual(['Costs fell by approx. 5 percent.']);
  });

  it('keeps comments and front matter off the slides', () => {
    const report = [
      '---',
      'title: Q3',
      'owner: someone',
      '---',
      '',
      '# Q3 review',
      '',
      '## Plan',
      '',
      '<!-- internal:',
      '',
      'Do not show this margin -->',
      '',
      'We grow. <!-- a > b margin --> Still `<!-- literal -->` here.',
    ].join('\n');
    const text = JSON.stringify(compose(report).spec);
    for (const hidden of ['internal', 'margin', 'owner', 'someone']) {
      expect(text).not.toContain(hidden);
    }
    expect(text).toContain('<!-- literal -->');
  });

  it('keeps a report that only starts with a rule', () => {
    const text = JSON.stringify(compose('---\n\nWe grow.\n\n---\n\nThen rest.').spec);
    expect(text).toContain('We grow.');
  });

  it('counts what did not reach the deck, per section', () => {
    const long = Array.from({ length: 40 }, (_, i) => `Point ${i} ${'word '.repeat(20)}`);
    const report = `## Long\n\n${long.join('\n\n')}\n\n## Data\n\n| a | b |\n|---|---|\n| SECRETCELL | 2 |\n\n\`\`\`\ncode\n\`\`\`\n`;
    const result = compose(report, { durationMinutes: 2 });
    const warning = result.diagnostics.find((d: Answer) => d.details?.rule === 'deck/omitted');
    expect(warning.severity).toBe('warning');
    const [first, second] = warning.details.sections;
    expect(first.section).toBe('Long');
    expect(first.offSlides).toBeGreaterThan(0);
    expect(first.offNotes).toBeGreaterThan(0);
    expect(second).toMatchObject({ section: 'Data', tables: 1, code: 1 });
    expect(warning.message).toContain('Data');
    expect(JSON.stringify(result.spec)).not.toContain('SECRETCELL');
  });

  it('counts the blocks of a Page Spec it cannot carry', () => {
    const result = compose({
      version: 1,
      meta: { title: 'T' },
      blocks: [
        { type: 'heading', text: 'Numbers' },
        { type: 'text', text: 'Fine.' },
        { type: 'code', code: 'x = 1', language: 'js' },
      ],
    });
    const warning = result.diagnostics.find((d: Answer) => d.details?.rule === 'deck/omitted');
    expect(warning.details.sections[0]).toMatchObject({ section: 'Numbers', code: 1 });
  });

  it('warns about nothing when everything fits', () => {
    expect(compose('## A\n\nOne.').diagnostics).toEqual([]);
  });
});

const unnamed = (locks?: string[]) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides: [
    {
      layout: 'title-content',
      objects: [
        { type: 'text', slot: 'title', text: 'Plan', ...(locks ? { locks } : {}) },
        { type: 'text', slot: 'body', text: 'We grow' },
      ],
    },
  ],
});

const store = async (spec: unknown) => {
  const root = room();
  const workspace = createDocumentWorkspace({ root, actor: { kind: 'agent' } });
  const call = (args: Record<string, unknown>) =>
    workspace.run({ documentId: 'talk', ...args }) as Promise<Answer>;
  expect(await call({ action: 'create', spec })).toMatchObject({ ok: true });
  const current = async () => (await call({ action: 'get', includeSpec: true })).spec;
  const replace = (next: unknown, baseRevision = 1) =>
    call({ action: 'patch', baseRevision, spec: next, confirm: true });
  return { root, call, current, replace };
};
const ids = (spec: Answer) =>
  spec.slides.flatMap((s: Answer) => [s.id, ...s.objects.map((o: Answer) => o.id)]);

describe('replacing a whole deck', () => {
  it.each([[undefined], [['content']]])(
    'keeps every id when the same content comes without them (locks %j)',
    async (locks) => {
      const deck = await store(unnamed(locks));
      const before = ids(await deck.current());
      const done = await deck.replace(unnamed(locks));
      expect(done).toMatchObject({ ok: true });
      expect(done.revision?.changedBlocks ?? []).toEqual([]);
      expect(ids(await deck.current())).toEqual(before);
    },
  );

  it('gives new nodes new ids and keeps the ids of edited ones it can tell', async () => {
    const deck = await store(unnamed());
    const [slide, title, body] = ids(await deck.current());
    const next = unnamed();
    next.slides[0]?.objects.push({ type: 'text', slot: 'body', text: 'Brand new' });
    next.slides.unshift({
      layout: 'closing',
      objects: [{ type: 'text', slot: 'title', text: 'Other' }],
    });
    expect(await deck.replace(next)).toMatchObject({ ok: true });
    const after = await deck.current();
    expect(after.slides[1].id).toBe(slide);
    expect(ids(after).slice(3, 5)).toEqual([title, body]);
    expect(new Set(ids(after)).size).toBe(6);
  });

  it('refuses a change of kind over locks', async () => {
    const deck = await store(unnamed(['content']));
    const page = { version: 1, meta: { title: 't' }, blocks: [{ type: 'heading', text: 'hi' }] };
    const refused = await deck.replace(page);
    expect(refused).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    expect(refused.diagnostics[0].message).toContain('lock');
  });

  it('reports what an accepted change of kind removed', async () => {
    const deck = await store(unnamed());
    const before = ids(await deck.current());
    const page = { version: 1, meta: { title: 't' }, blocks: [{ type: 'heading', text: 'hi' }] };
    const done = await deck.replace(page);
    expect(done.revision.removedBlocks).toEqual(before);
    expect(done.revision.changedBlocks).toEqual(expect.arrayContaining(before));
  });

  it('enforces locks while the deck has errors', () => {
    const broken = unnamed(['content']) as Answer;
    broken.slides[0].bogus = 1;
    const fix = { op: 'remove', path: '/slides/0/bogus' };
    const rewrite = { op: 'replace', path: '/slides/0/objects/0/text', value: 'changed' };
    const refused = patch(broken, [fix, rewrite], { stableIds: true });
    expect(refused).toMatchObject({ ok: false, applied: false });
    expect(refused.diagnostics[0]?.message).toContain('content lock');
    expect(patch(broken, [fix], { stableIds: true })).toMatchObject({ ok: true, applied: true });
    broken.slides[0].bogus2 = 1;
    expect(patch(broken, [fix, rewrite]).applied).toBe(false);
  });
});

const cli = async (args: string[]) => {
  let stdout = '';
  let stderr = '';
  const code = await run(args, {
    stdout: (t) => {
      stdout += t;
    },
    stderr: (t) => {
      stderr += t;
    },
  });
  return { code, stdout, stderr };
};

const home = room();
const tool = async (name: string, args: Record<string, unknown>) => {
  const reply = (await handleMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { cwd: home, home },
  )) as Answer;
  const result = reply.result ?? { isError: true, content: [{ text: reply.error.message }] };
  return { isError: result.isError === true, text: result.content[0].text as string };
};

const deckFile = () => {
  const dir = room();
  const file = join(dir, 'talk.yaml');
  writeFileSync(file, JSON.stringify(unnamed()));
  return { dir, file };
};

describe('discovery', () => {
  it('describes the deck-outline content on both surfaces', async () => {
    const mcp = await tool('describe', { intent: 'deck-outline' });
    expect(mcp.isError).toBe(false);
    expect(Object.keys(JSON.parse(mcp.text).content.properties)).toContain('durationMinutes');
    expect(JSON.parse(mcp.text).content.properties.reportFile).toBeUndefined();
    const listed = await cli(['compose', 'intents', '--json']);
    const entry = JSON.parse(listed.stdout).find((e: Answer) => e.intent === 'deck-outline');
    expect(Object.keys(entry.content.properties)).toEqual(
      expect.arrayContaining(['report', 'reportFile', 'lang']),
    );
    expect((await cli(['describe', 'deck-outline'])).stdout).toContain('durationMinutes');
  });

  it('shows how to point into a deck and mentions decks in the skill', async () => {
    const pointer = '/slides/@<slide id>/objects/@<object id>';
    expect((await cli(['describe', 'deck'])).stdout).toContain(pointer);
    expect((await tool('describe', { type: 'deck' })).text).toContain(pointer);
    // The plugin skills pin a published release, which does not ship decks yet.
    expect(readFileSync('skills/ak-render/SKILL.md', 'utf8')).toContain('deck-outline');
  });

  it('runs the documented commands', async () => {
    const doc = readFileSync('docs/deck-agent.md', 'utf8');
    const dir = room();
    writeFileSync(join(dir, 'report.md'), readFileSync('fixtures/decks/long-report.md'));
    writeFileSync(join(dir, 'talk.input.yaml'), /```yaml\n([\s\S]*?)```/u.exec(doc)?.[1] ?? '');
    const commands = [...doc.matchAll(/```sh\n([\s\S]*?)```/gu)]
      .flatMap((m) => (m[1] as string).split('\n'))
      .filter((line) => line.startsWith('ak-render '));
    expect(commands.length).toBeGreaterThan(5);
    const back = process.cwd();
    process.chdir(dir);
    try {
      for (const line of commands) {
        const words = [...line.matchAll(/'([^']*)'|(\S+)/gu)].map((m) => m[1] ?? m[2] ?? '');
        const done = await cli(words.slice(1));
        expect({ line, code: done.code, stderr: done.code === 0 ? '' : done.stderr }).toEqual({
          line,
          code: 0,
          stderr: '',
        });
      }
    } finally {
      process.chdir(back);
    }
  });
});

describe('options that a deck cannot use', () => {
  it('applies a theme on render and refuses an unknown one', async () => {
    const { dir, file } = deckFile();
    const plain = await cli([file, '--out', join(dir, 'a.html'), '--json']);
    const themed = await cli([
      file,
      '--theme',
      'terminal-mono',
      '--out',
      join(dir, 'b.html'),
      '--json',
    ]);
    expect(themed.code).toBe(0);
    expect(JSON.parse(themed.stdout.slice(themed.stdout.indexOf('{'))).hash).not.toBe(
      JSON.parse(plain.stdout.slice(plain.stdout.indexOf('{'))).hash,
    );
    const unknown = await cli([file, '--theme', 'no-such-theme']);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('ak-render themes');

    const spec = readFileSync(file, 'utf8');
    const mcp = await tool('render', { spec, out: 'themed.html', theme: 'terminal-mono' });
    expect(JSON.parse(mcp.text).theme).toBe('terminal-mono');
    const bad = await tool('render', { spec, out: 'x.html', theme: 'no-such-theme' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('themes');
  });

  it.each([[['--theme-file', 'x.yaml']], [['--spec-out', 'x.yaml']]])(
    'refuses %j on render',
    async (extra) => {
      const done = await cli([deckFile().file, ...extra]);
      expect(done.code).toBe(2);
      expect(done.stderr).toContain(extra[0]);
    },
  );

  it.each([
    [['--preset', 'publication']],
    [['--rubric', 'editorial']],
    [['--timeout', '5']],
    [['--evidence-dir', 'e']],
  ])('refuses %j on audit-ui', async (extra) => {
    const done = await cli(['audit-ui', deckFile().file, ...extra]);
    expect(done.code).toBe(2);
    expect(done.stderr).toContain(extra[0]);
  });

  it('says only the static deck audit ran', async () => {
    const { file } = deckFile();
    expect((await cli(['audit-ui', file])).stdout).toContain('static');
    const mcp = await tool('audit-ui', { spec: readFileSync(file, 'utf8') });
    expect(JSON.parse(mcp.text).scope).toContain('static');
    for (const extra of [{ preset: 'publication' }, { rubric: 'editorial' }, { timeoutMs: 5000 }]) {
      const refused = await tool('audit-ui', { spec: readFileSync(file, 'utf8'), ...extra });
      expect(refused.isError).toBe(true);
    }
  });

  it('refuses a validate option it does not apply', async () => {
    const { file } = deckFile();
    expect((await cli(['validate', file, '--suggest'])).code).toBe(2);
    const refused = await cli(['validate', file, '--suggest', '--json']);
    expect(refused.code).toBe(2);
    expect(JSON.parse(refused.stdout)).toMatchObject({
      ok: false,
      code: 'usage',
      message: expect.stringContaining('--suggest has no effect on a deck'),
    });
    const spec = readFileSync(file, 'utf8');
    expect((await tool('validate', { spec, suggest: true })).isError).toBe(true);
  });

  it.each([{ dryRun: 'true' }, { returnSpec: 'yes' }, { share: true }])(
    'refuses %j on compose before writing',
    async (extra) => {
      const reply = await tool('compose', {
        intent: 'deck-outline',
        content: { report: '## A\n\nOne.' },
        out: 'never.html',
        ...extra,
      });
      expect(reply.isError).toBe(true);
      expect(() => readFileSync(join(home, 'never.html'))).toThrow();
    },
  );
});

describe('report files', () => {
  const composeWith = async (content: string, extra: string[] = ['--json']) => {
    const dir = room();
    writeFileSync(join(dir, 'r.md'), '## A\n\nOne.');
    writeFileSync(join(dir, 'in.yaml'), `intent: deck-outline\ncontent: ${content}\n`);
    return cli(['compose', join(dir, 'in.yaml'), ...extra]);
  };

  it.each([
    ['{ reportFile: r.md, report: "## Mine" }'],
    ['{ reportFile: gone.md }'],
    ['{ reportFile: 7 }'],
    ['{ reportFile: ../r.md }'],
  ])('answers %s with a diagnostic at content.reportFile', async (content) => {
    const done = await composeWith(content);
    expect(done.code).toBe(1);
    const [first] = JSON.parse(done.stdout).diagnostics;
    expect(first.path).toBe('content.reportFile');
    expect(first.message).toContain('ak-render describe deck-outline');
  });

  it('tells an MCP caller to send the text', async () => {
    const reply = await tool('compose', {
      intent: 'deck-outline',
      content: { reportFile: 'r.md' },
      dryRun: true,
    });
    const [first] = JSON.parse(reply.text).diagnostics;
    expect(first.path).toBe('content.reportFile');
    expect(first.message).toContain('content.report');
  });

  it('prints warnings for a person', async () => {
    const done = await composeWith('{ report: "## A\\n\\n```\\ncode\\n```\\n\\nOne." }', []);
    expect(done.code).toBe(0);
    expect(done.stderr).toContain('not carried into the deck');
  });
});
