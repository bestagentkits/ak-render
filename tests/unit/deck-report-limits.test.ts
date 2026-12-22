/** What the reading limits count, what they pass over and what they still refuse. */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import { gfmFootnote } from 'micromark-extension-gfm-footnote';
import { gfmTable } from 'micromark-extension-gfm-table';
import { describe, expect, it } from 'vitest';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import { readLines } from '../../src/deck/agent/report-lines.js';

// biome-ignore lint/suspicious/noExplicitAny: results are read loosely.
type Any = any;

const compose = (report: string) => composeDeckOutline({ report, durationMinutes: 5 }) as Any;
const problems = (result: Any): string =>
  result.ok ? '' : result.diagnostics.map((d: Any) => d.message).join('; ');
const times = (n: number, line: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => line(i)).join('\n');
const fence = (language: string, body: string) => `\`\`\`${language}\n${body}\n\`\`\``;
const report = (body: string) =>
  `# Plan\n\n## Work\n\nWe ship in May.\n\n${body}\n\n## Next\n\nHire two.`;

describe('an ordinary technical report', () => {
  it.each([
    [
      'python',
      fence(
        'python',
        times(130, () => 'self._cache_key = make_key(user_id)'),
      ),
    ],
    ['yaml', fence('yaml', `- name: one\n${times(210, () => '  value: 1')}`)],
    [
      'bash',
      fence(
        'bash',
        times(260, () => 'export MAX_RETRY_COUNT=3'),
      ),
    ],
    [
      'emphasis in code',
      fence(
        '',
        times(300, () => '**a** ~~b~~ *c*'),
      ),
    ],
    [
      'a fence in a list item',
      `- run\n\n  ${fence(
        'sh',
        times(260, () => 'a_ _b'),
      ).replaceAll('\n', '\n  ')}`,
    ],
    ['a quoted fence', `> \`\`\`\n${times(600, () => '> **x**')}\n> \`\`\``],
    ['indented code', times(600, () => '    - **x** __y')],
    [
      'a table without outer bars',
      `name | value\n--- | ---\n${times(140, (i) => `retry_max_count_${i} | read_timeout_ms`)}`,
    ],
    ['identifiers in prose', times(150, () => 'Call make_cache_key and read_timeout_ms here.')],
    ['a rule of dashes', '- '.repeat(20).trim()],
    ['a rule of stars', '* '.repeat(20).trim()],
  ])('is read with %s', (_, body) => {
    const result = compose(report(body));
    expect(problems(result)).toBe('');
    expect(JSON.stringify(result.spec)).toContain('Hire two');
  });
});

describe('a long table', () => {
  const intros = {
    'an intro line': 'The request fields:',
    'a Vietnamese line': 'Các trường của yêu cầu:',
    'a fence': '```\nPOST /users\n```',
    'a comment': '<!-- generated -->',
    'a rule': '---',
    'a list and a comment': '- one\n\n<!-- generated -->\n',
  };
  const outer = (rows: number, words: string) =>
    `| Field | Type | Required |\n|---|---|---|\n${times(rows, (i) => `| \`user_id_${i}\` | ${words} | **yes** |`)}`;
  const open = (rows: number, words: string) =>
    `Field | Type | Required\n---|---|---\n${times(rows, (i) => `\`user_id_${i}\` | ${words} | **yes**`)}`;

  it.each(Object.entries(intros))('is read right under %s', (_, intro) => {
    for (const words of ['string', 'chuỗi ký tự']) {
      for (const rows of [300, 700]) {
        for (const table of [outer(rows, words), open(rows, words)]) {
          expect(problems(compose(`## API\n\n${intro}\n${table}`))).toBe('');
        }
      }
    }
  });

  it('is read in a quote', () => {
    const quoted = `> ${outer(700, 'string').replaceAll('\n', '\n> ')}`;
    expect(problems(compose(`## API\n\n${quoted}`))).toBe('');
  });
});

describe('the remedy a refusal gives', () => {
  const body = (line: string, n: number) => times(n, () => line);
  /** The report with a blank line above the line the refusal names. */
  const mended = (report: string, message: string) => {
    const at = Number(/at line (\d+)/u.exec(message)?.[1]);
    const lines = report.split('\n');
    lines.splice(at - 1, 0, '');
    return lines.join('\n');
  };

  it.each([
    ['emphasis', body('**a** b', 400)],
    ['brackets', body('[a] '.repeat(20), 150)],
    ['angles', body('a < b', 1500)],
    ['backtick lengths', times(70, (i) => `a ${'`'.repeat(i + 1)} b`)],
    ['splits', body('a & b', 6000)],
    ['lines', body('a', 2500)],
    ['lines in a comment', `<!--\n${body('[a] [b] [c] [d]', 600)}\n-->`],
  ])('works for %s', (_, text) => {
    const report = `## A\n\n${text}`;
    const message = problems(compose(report));
    if (message === '') return;
    expect(message).toContain('add a blank line before it');
    const after = problems(compose(mended(report, message)));
    const line = (found: string) => Number(/at line (\d+)/u.exec(found)?.[1] ?? 1e9);
    expect(line(after)).toBeGreaterThan(line(message));
  });

  it.each([
    ['emphasis', '**a '.repeat(600)],
    ['splits', 'a & '.repeat(6000)],
    ['brackets', '[]'.repeat(2500)],
  ])('is to split a line that is too much %s by itself', (_, line) => {
    expect(problems(compose(`## A\n\n${line}`))).toContain(
      'at line 3; split that line into paragraphs with blank lines between them',
    );
  });

  it('is to shorten a cell that is too much by itself', () => {
    expect(problems(compose(`## A\n\n| a |\n|---|\n| ${'**a '.repeat(600)} |`))).toContain(
      'at line 5; shorten that cell',
    );
  });

  it('names the header of a table counted as one passage', () => {
    // Raw HTML in a list item leaves in doubt what follows it in the item.
    const table = `| a | b |\n|---|---|\n${body('| **x** | y |', 400)}`;
    const report = `## A\n\n- one\n\n  <!-- c -->\n  ${table.replaceAll('\n', '\n  ')}`;
    const message = problems(compose(report));
    expect(message).toContain(
      'put a blank line before the table header at line 6, at the left margin, and start and end each row with `|`',
    );
    expect(problems(compose(`## A\n\n- one\n\n  <!-- c -->\n\n${table}`))).toBe('');
  });
});

describe('lines in one passage', () => {
  const lines = (n: number) => times(n, () => 'A line of a report.');

  it('are read up to the limit', () => {
    expect(problems(compose(`## A\n\n${lines(2000)}\n\n${lines(2000)}`))).toBe('');
  });

  it('are refused past it, naming the line and the fix', () => {
    expect(problems(compose(`## A\n\n${lines(2001)}`))).toContain(
      'has more than 2000 lines in one passage at line 2003; add a blank line',
    );
  });

  it('allow 5,000 splits of a passage, and no more', () => {
    const marks = (n: number) =>
      `## A\n\n${'a & a & a & a &\n'.repeat(n / 4)}${'& '.repeat(n % 4)}`;
    expect(problems(compose(marks(5000)))).toBe('');
    expect(problems(compose(marks(5001)))).toContain(
      'has too many backticks, `_`, backslashes and `&` in one passage at line 1253; add a blank line',
    );
  });

  it.each([
    ['list items', times(2500, () => '- a')],
    ['table rows', `| a |\n|---|\n${times(2500, () => '| b |')}`],
    ['fenced code', fence('', lines(2500))],
    ['preformatted text', `<pre>\n${lines(2500)}\n</pre>`],
  ])('are not counted across %s', (_, body) => {
    expect(problems(compose(`## A\n\n${body}`))).toBe('');
  });
});

describe('the slow shapes', () => {
  it.each([
    ['separate quotes', '> a\n\n'.repeat(19998), 'quote and list markers at line'],
    ['deeply nested quotes', `${'> '.repeat(16)}a\n\n`.repeat(2800), 'quote and list markers'],
    ['one long quote', '> a\n>\n'.repeat(4000), 'quote and list markers at line 3001'],
    [
      'code spans on one line',
      '(!`'.repeat(33_000),
      'too many backticks, `_`, backslashes and `&`',
    ],
    ['escapes on one line', '\\.!!'.repeat(24_750), 'too many backticks, `_`, backslashes and `&`'],
    [
      'references on one line',
      '&amp;!!!'.repeat(12_000),
      'too many backticks, `_`, backslashes and `&`',
    ],
    [
      'underscores inside words',
      'a_a!'.repeat(24_750),
      'too many backticks, `_`, backslashes and `&`',
    ],
    ['one long passage', '(&\n'.repeat(33_000), 'more than 2000 lines in one passage at line'],
    ['one long quoted passage', '> a\n'.repeat(2001), 'at line 2001; add a blank line'],
    ['short list items', '- a\n'.repeat(4000), 'quote and list markers at line 3001'],
    ['footnotes', '[^a]: b\n\n'.repeat(4000), 'quote and list markers'],
    ['nesting on one line', `${'> '.repeat(17)}a`, 'too deeply at line 1'],
    ['unmarked continuation', `> a\n${'b\n'.repeat(201)}`, 'unmarked lines at line 202'],
    ['emphasis in a passage', '**a '.repeat(600), 'emphasis markers'],
    ['bars that make no table', `a | b\n${'**c** | **d**\n'.repeat(200)}`, 'emphasis markers'],
    ['a leading bar', `x\n${'| **c** **d**\n'.repeat(200)}`, 'emphasis markers'],
    [
      'a fence that is only mentioned',
      `<!--\n\`\`\`\n-->\n${'**a '.repeat(600)}`,
      'emphasis markers',
    ],
    ['a fence ended by its quote', `> \`\`\`\n${'**a '.repeat(600)}`, 'emphasis markers'],
    ['a fence ended by its list', `- \`\`\`\n${'**a '.repeat(600)}`, 'emphasis markers'],
  ])('are still refused: %s', (_, body, message) => {
    expect(problems(compose(body))).toContain(message);
  });
});

describe('what the limits pass over as code', () => {
  const pieces = [
    '',
    'text',
    'a | b',
    '--- | ---',
    '---',
    '===',
    '```',
    '````',
    '``` js',
    '~~~',
    '``` `x',
    '<!--',
    '-->',
    '<div>',
    '</div>',
    '<pre>',
    '</pre>',
    '<x>',
    '# h',
    '***',
    '[^1]: n',
    '[a]: u',
    '    code',
    '  text',
    '**a**',
  ];
  const prefixes = [
    '',
    '',
    '',
    '> ',
    '>',
    '- ',
    '1. ',
    '2. ',
    '  ',
    '    ',
    '   ',
    '\t',
    '> - ',
    '- - ',
  ];

  it('is code to the parser too', () => {
    let state = 1;
    const next = (n: number) => {
      state = (state * 48271) % 2147483647;
      return state % n;
    };
    for (let round = 0; round < 6000; round += 1) {
      const source = times(2 + next(9), () => {
        const prefix = `${prefixes[next(prefixes.length)]}${next(4) === 0 ? prefixes[next(prefixes.length)] : ''}`;
        return `${prefix}${pieces[next(pieces.length)]}`;
      });
      const tree = fromMarkdown(source, {
        extensions: [gfmTable(), gfmFootnote()],
        mdastExtensions: [gfmTableFromMarkdown(), gfmFootnoteFromMarkdown()],
      });
      const code = new Set<number>();
      const stack: Any[] = [tree];
      for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
        if (node.type === 'code') {
          for (let n = node.position.start.line; n <= node.position.end.line; n += 1) code.add(n);
        }
        stack.push(...(node.children ?? []));
      }
      let line = 0;
      for (const { kind } of readLines(source)) {
        line += 1;
        if (kind === 'code')
          expect(code.has(line), `line ${line} of ${JSON.stringify(source)}`).toBe(true);
      }
    }
  }, 120_000);
});

/** Processor time, which a busy machine stretches far less than the clock. */
const cost = (text: string) => {
  const from = process.cpuUsage();
  compose(text);
  return process.cpuUsage(from).user;
};
const fill = (unit: string) => unit.repeat(Math.floor(100_000 / unit.length));

describe('reading time', () => {
  it('stays near that of plain prose, whatever the shape', { timeout: 120_000 }, () => {
    const plain = Math.max(cost(fill('some words of a paragraph\n\n')), 250_000);
    const shapes = [
      '> a\n\n'.repeat(19998),
      `${'> '.repeat(16)}a\n\n`.repeat(2800),
      '> a\n\n'.repeat(3000),
      `${'> '.repeat(16)}a\n\n`.repeat(187),
      '- a\n\n'.repeat(3000),
      fill(`> a\n${'b\n'.repeat(200)}\n`),
    ];
    for (const shape of shapes) expect(cost(shape) / plain).toBeLessThan(8);
  });
});

describe('one gate for everything the parser reads', () => {
  const refusal = (report: string) => {
    const from = process.cpuUsage();
    const result = composeDeckOutline({ report }) as Any;
    return { result, ms: process.cpuUsage(from).user / 1000 };
  };

  it.each([
    ['closing brackets', ']'.repeat(99_000), 'too many brackets in one passage at line 3'],
    ['link ends', ']('.repeat(49_000), 'too many brackets'],
    ['unfinished declarations', 'a<!a'.repeat(24_000), 'too many `<` in one passage'],
    ['markers alone on a line', '+ '.repeat(49_000), 'too deeply at line 3'],
    ['underlined headings', 'a\n=\n'.repeat(20_000), 'heading underlines at line'],
    ['underlines alone', '=\n'.repeat(49_000), 'heading underlines at line'],
  ])('refuses %s quickly', (_, body, said) => {
    const { result, ms } = refusal(`## A\n\n${body}`);
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0].message).toContain(said);
    expect(ms).toBeLessThan(3000);
  });

  // Only the Markdown within a line is read in the text of HTML, where
  // markers nest nothing.
  it.each([
    ['list markers', `<pre>\n${'- '.repeat(5000)}a &\n</pre>`],
    ['many quotes', `<pre>\n${'> a &\n\n'.repeat(12_000)}</pre>`],
    ['deep quotes', `<textarea>\n${`${'> '.repeat(17)}a &\n\n`}</textarea>`],
  ])('reads %s written in HTML quickly', (_, body) => {
    const { result, ms } = refusal(`## A\n\n${body}`);
    expect(result.ok).toBe(true);
    expect(ms).toBeLessThan(3000);
  });

  it('looks for a data URI in linear time', () => {
    const { result, ms } = refusal(`## A\n\ndata:${'a'.repeat(99_000)}`);
    expect(result.ok).toBe(true);
    expect(ms).toBeLessThan(2000);
  });
});

describe('ordinary long documents', () => {
  it('composes a long hard-wrapped list', () => {
    const item =
      '- We shipped the billing export and it is\n  in use by three teams\n  since the start of the month,\n  with two open questions\n  about retention.\n';
    const result = composeDeckOutline({ report: `## A\n\n${item.repeat(70)}` }) as Any;
    expect(result.ok).toBe(true);
  });

  it('composes pages full of links, references and badges', () => {
    const links = Array.from({ length: 700 }, (_, i) => `[doc ${i}](d/${i}.md)`);
    const report = [
      '## Index',
      links.map((link) => `- ${link}`).join('\n'),
      '## Table',
      `| a | b |\n|---|---|\n${links.map((link) => `| ${link} | [x] |`).join('\n')}`,
      '## Prose',
      links.slice(0, 400).join(',\n'),
      '## References',
      links.map((_, i) => `[ref${i}]: https://example.com/${i}`).join('\n'),
    ].join('\n\n');
    expect((composeDeckOutline({ report }) as Any).ok).toBe(true);
  });
});
