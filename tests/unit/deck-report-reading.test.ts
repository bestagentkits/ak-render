import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { confinedFile } from '../../src/assets/local-asset-check.js';
import { run } from '../../src/cli.js';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import { handleMcpMessage } from '../../src/mcp-server.js';

// biome-ignore lint/suspicious/noExplicitAny: replies and specs are read loosely.
type Any = any;

const rooms: string[] = [];
afterEach(() => {
  for (const dir of rooms.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const room = () => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-report-'));
  rooms.push(dir);
  return dir;
};

const compose = (report: string, extra: object = {}): Any =>
  composeDeckOutline({ report, ...extra });
const textOf = (result: Any) => JSON.stringify(result.spec);
const omitted = (result: Any): Any =>
  result.diagnostics.find((d: Any) => d.details?.rule === 'deck/omitted');
const bullets = (result: Any): string[] =>
  result.spec.slides
    .filter((slide: Any) => slide.section)
    .flatMap((slide: Any) => slide.objects.flatMap((object: Any) => object.items ?? []));

describe('text a reader never sees', () => {
  it.each([
    ['a note to self', '## A\n\nWe grow.\n\n[//]: # (SECRET layoffs in March)'],
    ['a note right under a paragraph', '## A\n\nWe grow.\n[//]: # (SECRET)'],
    ['a bracketed comment', '## A\n\nWe grow.\n\n[comment]: <> (SECRET)'],
    ['a link definition', '## A\n\nWe grow.\n\n[r]: https://example.test/SECRET "SECRET title"'],
    ['unparseable front matter', '---\ntitle: Q3: results\nowner: SECRET\n---\n\n## A\n\nWe grow.'],
    ['front matter after a comment', '<!-- x -->\n---\nowner: SECRET\n---\n\n## A\n\nWe grow.'],
    ['front matter after blank lines', '\n\n---\nowner: SECRET\n---\n\n## A\n\nWe grow.'],
    ['TOML front matter', '+++\nowner = "SECRET"\n+++\n\n## A\n\nWe grow.'],
    ['a hidden element', '## A\n\nWe grow.\n\n<div hidden>SECRET</div>'],
    ['a hidden span', '## A\n\nWe grow. <span style="display:none">SECRET</span>'],
    ['a hidden block over paragraphs', '## A\n\n<div hidden>\n\nSECRET\n\n</div>\n\nWe grow.'],
    ['a script', '## A\n\nWe grow.\n\n<script>var SECRET=1</script>'],
    ['a style sheet', '## A\n\nWe grow.\n\n<style>\n.SECRET{color:red}\n\n</style>'],
    ['an unclosed hidden element', '## A\n\nWe grow.\n\n<div hidden>\n\nSECRET'],
  ])('leaves out %s and says so', (_name, report) => {
    const result = compose(report);
    expect(result.ok).toBe(true);
    expect(textOf(result)).toContain('We grow.');
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(omitted(result)?.details.parts[0]).toMatchObject({ line: expect.any(Number) });
  });

  it('keeps the text of other HTML and leaves generic types alone', () => {
    const report =
      '## A\n\n<details><summary>More</summary>Costs fell.</details>\n\n<h2>Html heading</h2>\n\nUse Map<string> here.';
    const result = compose(report);
    expect(bullets(result)).toEqual([
      'More',
      'Costs fell.',
      'Html heading',
      'Use Map<string> here.',
    ]);
  });
});

describe('code, tables and headings', () => {
  it('reads an inline run of backticks at a line start as text', () => {
    const result = compose(
      '## A\n\n```npm i``` installs it.\n\nImportant conclusion.\n\n## Next\n\nMore.',
    );
    expect(textOf(result)).toContain('Important conclusion.');
    expect(textOf(result)).toContain('npm i installs it.');
    expect(textOf(result)).toContain('Next');
  });

  it('closes a fence only on the same character at the same length', () => {
    const result = compose('## A\n\n````md\n```\ninner\n```\n````\n\nAfter.');
    expect(textOf(result)).not.toContain('inner');
    expect(textOf(result)).toContain('After.');
  });

  it('says which headings an unclosed fence swallowed', () => {
    const result = compose('## A\n\nWe grow.\n\n```js\n\n## Conclusions\n\n## Risks\n\nx');
    const warning = result.diagnostics.find((d: Any) => d.details?.rule === 'deck/unclosed');
    expect(warning.message).toContain('line 5');
    expect(warning.details.headings).toEqual(['Conclusions', 'Risks']);
  });

  it('ends a table at a heading, and keeps prose after a bordered one', () => {
    const result = compose(
      '## A\n\n| a | b |\n|---|---|\n| 1 | 2 |\nThe p|q ratio doubled.\n\n## B\n\na | b\n--|--\n1 | 2\n## Next | steps\n\nGo.',
    );
    expect(textOf(result)).toContain('The p|q ratio doubled.');
    expect(textOf(result)).toContain('Next | steps');
  });

  it('gives the kind, line and first words of each part left out', () => {
    const result = compose('## A\n\nWe grow.\n\n```\nnpm run everything\n```\n');
    expect(omitted(result).details.parts).toEqual([
      { kind: 'code', line: 5, endLine: 7, words: 'npm run everything' },
    ]);
    expect(omitted(result).message).toContain('code at line 5');
  });
});

describe('where a bullet ends', () => {
  it.each([
    'Doanh thu tại TP. Hồ Chí Minh tăng 12%.',
    'So với Q. Bình Thạnh thì doanh thu giảm.',
    'Báo cáo của TS. Nguyễn Văn A đã công bố.',
    'Theo ThS. Lan, chi phí tăng.',
    'Revenue grew vs. Q2 target by 4%.',
    'Led by Mr. Jones and Dr. Who.',
    'Sales in the U.S. Northeast rose.',
    'Signed by J. R. Smith today.',
    'Ticket No. A12 is closed.',
  ])('keeps "%s" whole', (sentence) => {
    expect(bullets(compose(`## A\n\n${sentence} Then more.`))).toEqual([sentence]);
  });
});

describe('long and hostile input', () => {
  it('clips the reference of a very long heading', () => {
    const result = compose(`## ${'a long heading sentence '.repeat(25)}\n\nx`);
    expect(result.ok).toBe(true);
  });

  it('never throws', () => {
    for (const report of [
      `${'['.repeat(8000)}x${'](u)'.repeat(8000)}`,
      '# x\n'.repeat(200_000),
      '<div hidden>'.repeat(50_000),
      `<a x='`.repeat(100_000),
    ]) {
      expect(() => compose(report)).not.toThrow();
    }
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
const tool = async (name: string, args: Record<string, unknown>) => {
  const dir = room();
  const reply = (await handleMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { cwd: dir, home: dir },
  )) as Any;
  return JSON.stringify(reply);
};

describe('the report file stays beside the input', () => {
  const input = (name: string) =>
    `intent: deck-outline\ncontent: ${JSON.stringify({ reportFile: name })}\n`;

  it.each(['report.md', 'linkdir/secret.md'])('refuses a link that leaves: %s', async (name) => {
    const dir = room();
    mkdirSync(join(dir, 'in'));
    mkdirSync(join(dir, 'outside'));
    writeFileSync(join(dir, 'outside', 'secret.md'), '## A\n\nSECRET');
    symlinkSync(join('..', 'outside', 'secret.md'), join(dir, 'in', 'report.md'));
    symlinkSync(join('..', 'outside'), join(dir, 'in', 'linkdir'), 'dir');
    writeFileSync(join(dir, 'in', 'talk.yaml'), input(name));
    const done = await cli(['compose', join(dir, 'in', 'talk.yaml'), '--json']);
    expect(done.code).toBe(1);
    expect(done.stdout).not.toContain('SECRET');
    expect(JSON.parse(done.stdout).diagnostics[0].path).toBe('content.reportFile');
  });

  it('refuses drive paths, absolute paths and folders, and follows a link that stays', () => {
    const dir = room();
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 'r.md'), 'x');
    symlinkSync(join('sub', 'r.md'), join(dir, 'in.md'));
    for (const name of ['C:\\Users\\a\\secret.txt', 'C:secret', '/etc/hostname', '\\\\host\\x']) {
      expect(confinedFile(dir, name).status).toBe('outside');
    }
    expect(confinedFile(dir, 'sub').status).toBe('missing');
    expect(confinedFile(dir, 'in.md').status).toBe('found');
  });
});

describe('refusals that lead to the deck path', () => {
  it('lists deck-outline beside the page intents', async () => {
    const dir = room();
    writeFileSync(join(dir, 't.yaml'), 'intent: deck_outline\ncontent: {}\n');
    expect((await cli(['compose', join(dir, 't.yaml')])).stderr).toContain('deck-outline');
    expect((await cli(['compose'])).stderr).toContain('deck-outline');
    expect((await cli(['compose', '--help'])).stdout).toContain('deck-outline');
    expect(await tool('compose', { intent: 'nope', content: {} })).toContain('deck-outline');
  });

  it('refuses a setting written beside content', async () => {
    const dir = room();
    writeFileSync(
      join(dir, 't.yaml'),
      'intent: deck-outline\ndurationMinutes: 45\ncontent: { report: "## A\\n\\nx" }\n',
    );
    const done = await cli(['compose', join(dir, 't.yaml'), '--json']);
    expect(done.code).toBe(1);
    expect(JSON.parse(done.stdout).diagnostics[0]).toMatchObject({
      path: 'durationMinutes',
      message: expect.stringContaining('content'),
    });
  });

  it('refuses repair and publish of a deck with the command that works', async () => {
    const dir = room();
    const spec = compose('## A\n\nx').spec;
    writeFileSync(join(dir, 'd.json'), JSON.stringify(spec));
    for (const [args, next] of [
      [['repair', join(dir, 'd.json')], 'ak-render validate'],
      [['publish', join(dir, 'd.json'), '--out', join(dir, 'p.html')], '--out'],
    ] as const) {
      const done = await cli([...args]);
      expect(done.code).toBe(2);
      expect(done.stderr).toContain('deck');
      expect(done.stderr).toContain(next);
      expect(done.stderr + done.stdout).not.toContain('$.blocks');
    }
    for (const name of ['repair', 'publish']) {
      const reply = await tool(name, {
        spec: JSON.stringify(spec),
        ...(name === 'publish' ? { out: 'p.html' } : {}),
      });
      expect(reply).toContain('validate');
      expect(reply).not.toContain('$.blocks');
    }
  });
});
