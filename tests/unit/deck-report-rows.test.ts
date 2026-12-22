import type { Nodes } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote';
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import { gfmFootnote } from 'micromark-extension-gfm-footnote';
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough';
import { gfmTable } from 'micromark-extension-gfm-table';
import { describe, expect, it } from 'vitest';
import { readLines } from '../../src/deck/agent/report-lines.js';

/** The lines, from 1, the parser reads as part of a table. */
function tableLines(source: string): Set<number> {
  const out = new Set<number>();
  const stack: Nodes[] = [
    fromMarkdown(source, {
      extensions: [gfmTable(), gfmStrikethrough({ singleTilde: false }), gfmFootnote()],
      mdastExtensions: [
        gfmTableFromMarkdown(),
        gfmStrikethroughFromMarkdown(),
        gfmFootnoteFromMarkdown(),
      ],
    }),
  ];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type === 'table' && node.position !== undefined) {
      for (let n = node.position.start.line; n <= node.position.end.line; n += 1) out.add(n);
    } else if ('children' in node) stack.push(...(node.children as Nodes[]));
  }
  return out;
}

function random(seed: number) {
  let state = seed >>> 0 || 1;
  return (below: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % below;
  };
}

const PREFIXES = [
  '',
  '',
  '',
  '',
  '',
  ' ',
  '   ',
  '    ',
  '     ',
  '\t',
  '> ',
  '>',
  '- ',
  '  ',
  '* ',
  '1. ',
  '2. ',
  '[^a]: ',
  '- - ',
  '> - ',
];
const BODIES = [
  'a|b',
  'a|b',
  '|a|b|',
  '-|-',
  '-|-',
  '|-|-|',
  ':-|-:',
  '| - |',
  '|-',
  'x',
  'x|y',
  '|x',
  '',
  '',
  '*',
  '-',
  '+',
  '2. x|y',
  '1) x',
  '```',
  '~~~',
  '# h|i',
  '<div>',
  '</div>',
  '<!--',
  '-->',
  '<pre>',
  '<span>',
  '[a]: u',
  '[a]:',
  '***',
  '===',
  '---',
  'a\\|b',
  'a\\\\|b|c',
  '`|`|b',
  '|',
  '||',
  'é|b',
  '    x',
  'word',
  '> q|r',
  'Intro:',
  '`a`|b',
  '**a**|b',
  '*a*|b',
  '* a|b',
  '1|2',
  '-1|2',
  '+1|2',
  '#1|2',
  '<br>|a',
  '[x]|y',
  '[a]: u|v',
  '[^b]|y',
  '1.|a',
  '-\t|a',
];

/** A larger run: `DECK_ROW_SEEDS=200000`. */
const SEEDS = Number(process.env.DECK_ROW_SEEDS ?? 6000);

/** What may stand right above a table's header. */
const ABOVE = [
  '',
  'Intro sentence:\n',
  'Two lines of\nprose first:\n',
  'Các trường của yêu cầu:\n',
  '```\ncode\n```\n',
  '~~~\n~~~\n',
  '<!-- note -->\n',
  '<!--\nnote\n-->\n',
  'Text\n\n---\n',
  '---\n',
  '***\n',
  '## Heading\n',
  'Heading\n===\n',
  '\n',
  '- item\n\n',
  '- item\nlazy\n\n',
  '> quote\nlazy\n\n',
  '- item\n\n<!-- note -->\n\n',
  '<div>\n</div>\n\n',
];
/** How a row can begin when it has no outer bar. */
const STARTS = [
  'word',
  'Tên',
  '`code`',
  '**bold**',
  '*it*',
  '_it_',
  '~~old~~',
  '[link](u)',
  '[x]',
  '(x)',
  '"q"',
  '42',
  '-1',
  '+1',
  '#1',
  '@x',
  '$5',
  '{id}',
  '!',
  '&amp;',
  '\\*',
  '/path',
  '=a',
];

describe('tables the parser reads', () => {
  it('are counted row by row, whatever stands above them', () => {
    const pick = random(77);
    for (let round = 0; round < 4000; round += 1) {
      const bars = pick(2) === 0;
      const row = (cells: string[]) => (bars ? `| ${cells.join(' | ')} |` : cells.join(' | '));
      const start = () => STARTS[pick(STARTS.length)] as string;
      // Containers: the table may stand in a quote or a list item.
      const [first, rest] = (
        [
          ['', ''],
          ['', ''],
          ['', ''],
          ['> ', '> '],
          ['- ', '  '],
          ['1. ', '   '],
        ] as const
      )[pick(6)] as readonly [string, string];
      const above = first === '' ? (ABOVE[pick(ABOVE.length)] as string) : '';
      const table = [
        row([start(), 'b']),
        bars ? '|---|:--|' : '--- | :--',
        ...Array.from({ length: 1 + pick(4) }, () => row([start(), start()])),
      ];
      const source = `${above}${table.map((line, i) => `${i === 0 ? first : rest}${line}`).join('\n')}`;
      const parsed = tableLines(source);
      const header = above.split('\n').length;
      const kinds = [...readLines(source)].map((line) => line.kind);
      for (let n = header + 2; n < header + table.length; n += 1) {
        expect(parsed.has(n), JSON.stringify(source)).toBe(true);
        expect(kinds[n - 1], JSON.stringify([n, source])).toBe('row');
      }
    }
  });
});

describe('lines the limits take for table rows', () => {
  it('are lines of a table to the parser', { timeout: 3_600_000 }, () => {
    let rows = 0;
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const pick = random(seed * 2654435761);
      // Half start with a table, so that what ends one is tried often.
      const heads = [
        '',
        '',
        'a|b\n-|-\n',
        '|a|b|\n|-|-|\n',
        'x\n\n| a |\n| :- |\n',
        'Intro:\n',
        '<!-- c -->\na|b\n-|-\n',
        '> a|b\n> -|-\n',
        '- a|b\n  -|-\n',
        '- x\n\n  <!-- c -->\n',
      ];
      const head = heads[pick(heads.length)];
      const body = Array.from(
        { length: 1 + pick(9) },
        () => `${PREFIXES[pick(PREFIXES.length)]}${BODIES[pick(BODIES.length)]}`,
      ).join('\n');
      const source = `${head}${body}`;
      const parsed = tableLines(source);
      let number = 0;
      for (const line of readLines(source)) {
        number += 1;
        if (line.kind !== 'row') continue;
        rows += 1;
        expect(parsed.has(number), JSON.stringify([seed, number, source])).toBe(true);
      }
    }
    // The check means something only if rows are still found.
    expect(rows).toBeGreaterThan(SEEDS / 100);
  });

  it('include the rows of an ordinary table', () => {
    const kinds = [...readLines('Intro.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |')];
    expect(kinds.slice(3).map((line) => line.kind)).toEqual(['row', 'row', 'row']);
  });
});
