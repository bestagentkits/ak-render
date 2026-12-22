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

describe('the slow shapes', () => {
  it.each([
    ['separate quotes', '> a\n\n'.repeat(19998), 'quote and list markers at line'],
    ['deeply nested quotes', `${'> '.repeat(16)}a\n\n`.repeat(2800), 'quote and list markers'],
    ['one long quote', '> a\n'.repeat(4000), 'quote and list markers at line 3001'],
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
  });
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
