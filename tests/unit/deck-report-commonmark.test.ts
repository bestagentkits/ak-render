import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { firstSentence } from '../../src/deck/agent/first-sentence.js';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import { handleMcpMessage } from '../../src/mcp-server.js';

// biome-ignore lint/suspicious/noExplicitAny: replies and specs are read loosely.
type Any = any;

const rooms: string[] = [];
afterEach(() => {
  for (const dir of rooms.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const compose = (report: string, extra: object = {}): Any =>
  composeDeckOutline({ report, listOmitted: true, ...extra });
const slides = (result: Any): Any[] => result.spec.slides.filter((slide: Any) => slide.section);
const sections = (result: Any): string[] => [...new Set(slides(result).map((s) => s.section))];
const bullets = (result: Any): string[] =>
  slides(result).flatMap((slide) => slide.objects.flatMap((object: Any) => object.items ?? []));
const parts = (result: Any): Any[] =>
  result.diagnostics.find((d: Any) => d.details?.rule === 'deck/omitted')?.details.parts ?? [];
const kinds = (result: Any): string[] => parts(result).map((part) => part.kind);
const unclosed = (result: Any): Any =>
  result.diagnostics.find((d: Any) => d.details?.rule === 'deck/unclosed');

describe('code blocks', () => {
  it.each(['- ```bash', '1. ```', '> - ~~~', '- - ```'])(
    'reads a fence that opens after %j',
    (opening) => {
      const marks = opening.slice(opening.search(/[`~]/u), opening.search(/[`~]/u) + 3);
      const pad = opening.startsWith('> ') ? '>   ' : ' '.repeat(opening.indexOf(marks));
      const blank = opening.startsWith('> ') ? '>' : '';
      const result = compose(
        `## A\n\n${opening}\n${pad}npm i\n${blank}\n${pad}npm test\n${pad}${marks}\n\nImportant conclusion.\n\n## Risks\n\nWe may run out of cash.\n\n\`\`\`\nx\n\`\`\`\n\nTail.`,
      );
      expect(sections(result)).toEqual(['A', 'Risks']);
      expect(bullets(result)).toEqual([
        'Important conclusion.',
        'We may run out of cash.',
        'Tail.',
      ]);
      expect(kinds(result)).toContain('code');
      expect(unclosed(result)).toBeUndefined();
    },
  );

  it.each(['    <!--', '    ```'])('ignores markers in indented code: %j', (line) => {
    const result = compose(
      `## A\n\nUse this:\n\n${line}\n\nImportant conclusion.\n\n## Risks\n\nCash.`,
    );
    expect(bullets(result)).toEqual(['Use this:', 'Important conclusion.', 'Cash.']);
    expect(unclosed(result)).toBeUndefined();
  });
});

describe('text that only looks like a definition', () => {
  it.each([
    ['[CEO]: "Revenue fell 30 percent."', 'Revenue fell 30 percent'],
    ['[Giám đốc]: "Doanh thu giảm 30%."', 'Doanh thu giảm 30%'],
    ['[Update]:\nWe are closing the Hanoi office.', 'We are closing the Hanoi office'],
    ['[Note]: see (below\nWe are closing the Hanoi office.', 'We are closing the Hanoi office'],
    ['[CFO]: "We will close the Hanoi office.', 'We will close the Hanoi office'],
  ])('keeps %j', (line, said) => {
    const result = compose(`## A\n\n${line}\n## Risks\n\nCash.\n\nOther.`);
    expect(bullets(result).join(' ')).toContain(said);
    expect(sections(result)).toEqual(['A', 'Risks']);
  });
});

describe('a rule under a list or quote', () => {
  it.each(['- one point\n- two point', '> A quoted line'])('is not a heading: %j', (above) => {
    const result = compose(`## A\n\n${above}\n---\n\nAfter the rule.`);
    expect(sections(result)).toEqual(['A']);
    expect(bullets(result)).toContain('After the rule.');
  });
});

describe('pictures and players', () => {
  it.each([
    ['![](revenue-chart.png)', 3, ''],
    ['![Chart of revenue](r.png)', 3, 'Chart of revenue'],
    ['<img src="x.png">', 3, ''],
    ['<img src="x.png" alt="Map of sites">', 3, 'Map of sites'],
    ['<iframe src="https://example.test/v"></iframe>', 3, ''],
    ['<video controls>\n<source src="a.mp4">\n</video>', 3, ''],
    ['<svg width="1"><rect/></svg>', 3, ''],
    ['Sales <svg><rect/></svg> rose.', 3, ''],
  ])('lists %j as an image', (media, line, alt) => {
    const result = compose(`## Revenue\n\n${media}\n\n## B\n\nText.`);
    const image = parts(result).find((part) => part.kind === 'image');
    expect(image).toMatchObject({ line, ...(alt === '' ? {} : { words: alt }) });
    expect(bullets(result).join(' ')).not.toMatch(/rect|Chart|Map of/u);
  });
});

describe('a byte order mark', () => {
  it('does not hide a title, a section or a fence', () => {
    const titled = compose('\uFEFF# My Report\n\n## A\n\nWe grow.');
    expect(titled.spec.meta.title).toBe('My Report');
    expect(bullets(titled)).toEqual(['We grow.']);
    expect(sections(compose('\uFEFF## A\r\n\r\nWe grow.\r\n\r\n## B\r\n\r\nMore.'))).toEqual([
      'A',
      'B',
    ]);
    expect(bullets(compose('\uFEFF```\ncode\n```\n\n## A\n\nWe grow.'))).toEqual(['We grow.']);
  });
});

describe('hidden elements', () => {
  it.each([
    '<div hidden>\n<!-- </div> -->\nSECRET5\n</div>',
    '<div hidden>\nuse `</div>` SECRET6\n</div>',
    'Text <span hidden><!-- </span> -->SECRET7</span> here.',
    'Text <span hidden>`</span>` SECRET8</span> here.',
    '<div hidden><p title="</div>">SECRET9</p></div>',
  ])('are not ended by a closer that is not one: %j', (hidden) => {
    const result = compose(`## A\n\nWe grow.\n\n${hidden}`);
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(bullets(result)).toContain('We grow.');
  });
});

describe('markup a reader never sees', () => {
  it('reads references, footnotes, entities and hard breaks', () => {
    const result = compose(
      '## A\n\nSee [the report][r1] and ![logo][r2].[^1]\n\nFirst line\\\nsecond &mdash; line &rarr; end &copy;\n\n[r1]: https://example.test/a\n[r2]: logo.png\n[^1]: Audited figures.',
    );
    expect(bullets(result)).toEqual(['See the report and .', 'First line second — line → end ©']);
    expect(parts(result).find((part) => part.kind === 'footnote')).toMatchObject({
      words: 'Audited figures.',
    });
  });
});

describe('front matter in any language', () => {
  it.each([
    '---\ntiêu đề: BIMAT\n\n## Tổng quan\n\nDoanh thu tăng.',
    '---\n\ntiêu đề: BIMAT\n---\n\n## Tổng quan\n\nDoanh thu tăng.',
    '---\nngười soạn thảo: BIMAT\n---\n\n## Tổng quan\n\nDoanh thu tăng.',
    '---\n\nauthor name: BIMAT\n\n## Tổng quan\n\nDoanh thu tăng.',
  ])('is left out and said: %j', (report) => {
    const result = compose(report);
    expect(JSON.stringify(result)).not.toContain('BIMAT');
    expect(bullets(result)).toEqual(['Doanh thu tăng.']);
    expect(kinds(result)).toContain('front matter');
  });
});

/** Every section holds a table, a code block, a comment and twelve long bullets. */
const big = (count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      `## Section ${i} about regional revenue\n\n| a | b |\n|---|---|\n| ${i} | 2 |\n\n\`\`\`\ncode ${i}\n\`\`\`\n\n<!-- note -->\n\n${'- A long point about the revenue of this region and what moved it.\n'.repeat(12)}`,
  ).join('\n');

const mcp = async (content: object) => {
  const dir = mkdtempSync(join(tmpdir(), 'deck-commonmark-'));
  rooms.push(dir);
  const reply = (await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'compose', arguments: { intent: 'deck-outline', content, out: 'd.html' } },
    },
    { cwd: dir, home: dir },
  )) as Any;
  return reply.result.content[0].text as string;
};

describe('the reply stays small', () => {
  const tokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 4);

  it.each([8, 30, 80])('for %i sections', async (count) => {
    const content = { report: big(count), durationMinutes: 180 };
    const result = composeDeckOutline(content) as Any;
    expect(result.ok).toBe(true);
    const warning = result.diagnostics[0];
    expect(tokens(JSON.stringify(result.diagnostics, null, 2))).toBeLessThan(600);
    expect(warning.details.counts).toMatchObject({ code: count, table: count, comment: count });
    expect(warning.details.parts.length).toBeLessThanOrEqual(10);
    expect(warning.details.moreParts).toBeGreaterThan(0);
    expect(warning.message).toContain('listOmitted');
    expect(tokens(await mcp(content))).toBeLessThan(800);
  });

  it('lists everything on request, the same over MCP', async () => {
    const content = { report: big(30), durationMinutes: 180, listOmitted: true };
    const warning = (composeDeckOutline(content) as Any).diagnostics[0];
    expect(warning.details.parts.length).toBeGreaterThanOrEqual(90);
    expect(warning.details.sections).toHaveLength(30);
    expect(JSON.parse(await mcp(content)).diagnostics[0].details.parts.length).toBe(
      warning.details.parts.length,
    );
  });

  it('names the option in the text output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'deck-commonmark-'));
    rooms.push(dir);
    writeFileSync(join(dir, 'r.md'), big(8));
    writeFileSync(join(dir, 't.yaml'), 'intent: deck-outline\ncontent: { reportFile: r.md }\n');
    let output = '';
    const io = {
      stdout: (text: string) => {
        output += text;
      },
      stderr: (text: string) => {
        output += text;
      },
    };
    expect(await run(['compose', join(dir, 't.yaml'), '--out', join(dir, 'd.html')], io)).toBe(0);
    expect(output).toContain('listOmitted: true');
  });
});

const SIZE = 100_000;
const fill = (unit: string, head = '', tail = '') =>
  `${head}${unit.repeat(Math.floor((SIZE - head.length - tail.length) / unit.length))}${tail}`;
const blocks = (block: string) => fill(`${block}\n\n`);
/** Processor time, which a busy machine stretches far less than the clock. */
const cost = (report: string) => {
  const from = process.cpuUsage();
  composeDeckOutline({ report });
  return process.cpuUsage(from).user;
};

describe('reading time', () => {
  it.each([
    ['unclosed tags', fill('<div ', '', '>')],
    ['declarations', fill('<!x ', '', '>')],
    ['a definition and spaces', fill(' ', '[a]: b', 'x')],
    ['typed tags', fill('x<script> ')],
    ['distinct tag names', Array.from({ length: 9000 }, (_, i) => `a<x${i}>`).join(' ')],
    ['a note with many openers', fill('#(', '[//]: # ')],
    ['prose under a bordered table', fill('x\n', '|a|\n|-|\n')],
    ['html with markers', fill('<p>a*</p>\n', '<div>\n')],
    ['unfinished values', fill('<a x="', '<div>\n')],
    ['one value hopped over', fill("<a x='", '<div>\n<a y="', '" b c d')],
    ['list items and tables', fill('|1|2|\n', `${'- a\n'.repeat(3000)}\n|a|b|\n|-|-|\n`)],
    ['emphasis', blocks(`${'**a '.repeat(250)}${'b* '.repeat(249)}`)],
    ['lazy lines', blocks(`> a\n${'b\n'.repeat(199)}b`)],
    ['brackets', blocks('['.repeat(16_000))],
  ])(
    'costs about twice as much for twice the %s',
    (_name, report) => {
      // The floor keeps a tiny first figure from making the ratio noise.
      const half = Math.max(cost(report.slice(0, report.length / 2)), 300_000);
      expect(cost(report) / half).toBeLessThan(3.5);
    },
    120_000,
  );

  it('ends a sentence of many periods quickly', () => {
    const from = performance.now();
    firstSentence(`${'.'.repeat(SIZE)}a`);
    expect(performance.now() - from).toBeLessThan(5000);
  });

  it.each([
    ['too long', 'a '.repeat(60_000), 'at most 100000 characters'],
    ['too deeply nested', `${'- '.repeat(3000)}a`, 'nests quotes or lists too deeply at line 1'],
    ['too many items', '- a\n'.repeat(3001), 'quote and list markers at line 3001'],
    ['too many lazy lines', `> a\n${'b\n'.repeat(201)}`, 'unmarked lines at line 202'],
    ['too many markers', '**a '.repeat(600), 'emphasis markers'],
  ])('refuses a report that is %s', (_name, report, said) => {
    const result = composeDeckOutline({ report }) as Any;
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0].path).toBe('content.report');
    expect(result.diagnostics[0].message).toContain(said);
  });
});

describe('Markdown inside an HTML block', () => {
  const under = (html: string) => compose(`## A\n\n${html}`);
  const said = (result: Any) => bullets(result).join(' / ');

  it('keeps each line, item and heading apart', () => {
    const list = under(
      '<div>\n**Done:** shipped the API\n- **Next:** billing\n- **Risk:** hiring\n</div>',
    );
    expect(bullets(list)).toEqual(['Done: shipped the API', 'Next: billing', 'Risk: hiring']);
    const heading = under('<div align="center">\n# Acme Report\nQuarter [three](u)\n</div>');
    expect(said(heading)).toContain('# Acme Report Quarter three');
    const table = under('<div>\n\\*\n\n</div>\n\n<div>\n|a_|b|\n|-|-|\n|one|two|\n</div>');
    expect(said(table)).not.toContain('onetwo');
  });

  it.each([
    '<p>\nSee ![the Q3 chart](q3.png) below.\n</p>',
    '<div>\n![the Q3 chart](q3.png)\n</div>',
    '<details>\n<summary>s</summary>\nx\n- [![the Q3 chart](q3.png)](u)\n</details>',
  ])('lists an image found in %j', (html) => {
    const result = under(html);
    const image = parts(result).find((part) => part.kind === 'image');
    expect(image).toMatchObject({ words: 'the Q3 chart' });
    expect(image.line).toBe(3 + html.split('\n').findIndex((line) => line.includes('![')));
  });
});

describe('emphasis', () => {
  it.each([
    ['We migrate to **.NET 8** now', 'We migrate to .NET 8 now'],
    ['keep **.env** private', 'keep .env private'],
    ['call **/api/users** now', 'call /api/users now'],
    ['__Warning__ ship it', 'Warning ship it'],
    [
      'S\u1eeda t\u1ec7p **.gitignore** tr\u01b0\u1edbc',
      'S\u1eeda t\u1ec7p .gitignore tr\u01b0\u1edbc',
    ],
    ['__C\u1ea3nh b\u00e1o__ \u0111\u00e2y', 'C\u1ea3nh b\u00e1o \u0111\u00e2y'],
    ['the *.env*. file', 'the .env. file'],
  ])('loses its markers in %j', (written, shown) => {
    expect(bullets(compose(`## A\n\n- ${written}`))).toEqual([shown]);
  });

  it.each([
    'match **/*.ts and **/*.js',
    'under src/**/* and lib/**/*',
    'globs **/*.ts** here',
    'run *.ts,*.js now',
    'the __init__ and __main__ files',
    'a snake__case__name stays',
  ])('keeps %j as written', (written) => {
    expect(bullets(compose(`## A\n\n- ${written}`))).toEqual([written]);
  });
});

describe('long tags', () => {
  const data = `data:image/png;base64,${'A'.repeat(5000)}`;
  const spec = (result: Any) => JSON.stringify(result.spec);

  it.each([
    ['in a paragraph', `text <img alt="c" src="${data}">`],
    ['alone', `<img alt="c" src="${data}">`],
    ['in a block', `<div>\n<img alt="c" src="${data}">\n</div>`],
    ['never closed', `<img alt="c" src="${data}`],
    ['never closed in a block', `<div>\n<img alt="c" src="${data}\n</div>`],
    ['as bare text', `the file ${data} is here`],
  ])('never shows a data URI %s', (_, body) => {
    const result = compose(`## A\n\nShip it.\n\n${body}`);
    expect(result.ok).toBe(true);
    expect(spec(result)).not.toContain('AAAAAAAAAAAAAAAA');
    expect(parts(result).length).toBeGreaterThan(0);
  });

  it.each([
    [`<div hidden data-n="${'x'.repeat(6000)}">\n\nSECRET-PLAN\n\n</div>`],
    [`<span hidden data-n="${'x'.repeat(6000)}">SECRET-PLAN</span>`],
    ['<div hidden a=b"c>\n\nSECRET-PLAN\n\n</div>'],
    ['<div hidden a="b>\nSECRET-PLAN'],
  ])('hides what a long or unreadable hidden tag hides', (body) => {
    const result = compose(`## A\n\nShip it.\n\n${body}\n\n## B\n\nEnd.`);
    expect(result.ok).toBe(true);
    expect(spec(result)).not.toContain('SECRET-PLAN');
    expect(spec(result)).not.toContain('xxxxxxxx');
  });

  it('lists what follows a tag it cannot read, and shows none of it', () => {
    const result = compose('## A\n\nShip it.\n\n<div class="a>\nLOST words\n</div>\n\nKept after.');
    expect(spec(result)).not.toContain('LOST');
    expect(spec(result)).toContain('Kept after');
    expect(kinds(result)).toContain('html');
  });
});
