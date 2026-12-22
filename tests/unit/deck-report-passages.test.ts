/**
 * The first pass must find the passages of the full parse, no more and no fewer:
 * the limits are counted on its passages before any of them is read.
 */
import { readdirSync, readFileSync } from 'node:fs';
import type { Nodes } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote';
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import { describe, expect, it } from 'vitest';
import { extensions, passages, type Watch } from '../../src/deck/agent/report-passages.js';

const KINDS: Record<string, string> = {
  paragraph: 'paragraph',
  atxHeading: 'heading',
  setextHeading: 'heading',
  tableCell: 'cell',
};

/** Where the full parse reads text, by what holds it and the lines it spans. */
function parsed(source: string): string[] {
  const out: string[] = [];
  const stack: Nodes[] = [
    fromMarkdown(source, {
      extensions: extensions(),
      mdastExtensions: [
        gfmTableFromMarkdown(),
        gfmStrikethroughFromMarkdown(),
        gfmFootnoteFromMarkdown(),
      ],
    }),
  ];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    const kind = KINDS[node.type === 'heading' ? 'atxHeading' : node.type];
    if (kind !== undefined && 'children' in node && node.children.length > 0) {
      const inner = node.children;
      const from = inner[0]?.position?.start.line as number;
      const to = inner.at(-1)?.position?.end.line as number;
      out.push(`${kind} ${from}-${to}`);
    }
    if ('children' in node) stack.push(...(node.children as Nodes[]));
  }
  return out.sort();
}

const HOLDERS: Record<string, string> = {
  paragraph: 'paragraph',
  atxHeadingText: 'heading',
  setextHeadingText: 'heading',
  tableContent: 'cell',
};

const UNWATCHED: Watch = { marker() {}, lazy() {}, read() {} };

/** The same, as the first pass finds it. */
function found(source: string): string[] {
  return passages(source, UNWATCHED)
    .flatMap((passage) => {
      const kind = HOLDERS[passage.in];
      if (kind === undefined) return [];
      return [`${kind} ${passage.line}-${passage.line + passage.lines.length - 1}`];
    })
    .sort();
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
  '`a|b`|c',
  'a `\\|` b|c',
  '| `x\\|y` | z |',
  '|-|-|-|',
  '[A  b]: <u v> "t|u"',
  '[a\\]b]: u',
  "[é ß]: u 't'",
  '[x`|`]: u',
  '[^Long Label]: x',
  '[^é]: `a|b`',
  '"title"',
  '<u>',
  '*a **b',
  '[l](u "t") ![i](v)',
  '<!-- a | b -->',
  '``` a`b',
  '~~~ x|y',
  '- [ ] task|x',
  '&amp; \\* |',
  'http://a.b <a@b.co>',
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

/** A larger run: `DECK_PASSAGE_SEEDS=500000`. */
const SEEDS = Number(process.env.DECK_PASSAGE_SEEDS ?? 4000);

/** A document of random lines, or a table under something, in a container. */
function document(seed: number): string {
  const pick = random(seed * 2654435761);
  const one = <T>(list: readonly T[]) => list[pick(list.length)] as T;
  const lines = () =>
    Array.from({ length: 1 + pick(10) }, () => `${one(PREFIXES)}${one(BODIES)}`).join('\n');
  if (pick(3) > 0) {
    const head = one(['', '', 'a|b\n-|-\n', '|a|b|\n|-|-|\n', 'Intro:\n', '- x\n\n']);
    return `${head}${lines()}`;
  }
  const bars = pick(2) === 0;
  const row = () => {
    const cells = [one(STARTS), one(STARTS)];
    return bars ? `| ${cells.join(' | ')} |` : cells.join(' | ');
  };
  const [first, rest] = one([
    ['', ''],
    ['> ', '> '],
    ['- ', '  '],
    ['1. ', '   '],
  ] as const);
  const table = [row(), bars ? '|---|:--|' : '--- | :--', row(), row()];
  const written = table.map((line, i) => `${i === 0 ? first : rest}${line}`).join('\n');
  return `${first === '' ? one(ABOVE) : ''}${written}\n${pick(2) === 0 ? lines() : ''}`;
}

const markdownUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return markdownUnder(`${dir}/${entry.name}`);
    return entry.name.endsWith('.md') ? [`${dir}/${entry.name}`] : [];
  });

describe('the passages of the first pass', () => {
  it('are those of the full parse', { timeout: 3_600_000 }, () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const written = document(seed);
      // Every fifth with Windows line endings.
      const source = seed % 5 === 0 ? written.replaceAll('\n', '\r\n') : written;
      expect(found(source), JSON.stringify([seed, source])).toEqual(parsed(source));
    }
  });

  it('are those of the full parse for the documents of this repository', () => {
    for (const file of markdownUnder('docs')) {
      const source = readFileSync(file, 'utf8');
      expect(found(source), file).toEqual(parsed(source));
    }
  }, 600_000);

  // The parser is handed a long line in pieces, wherever the cut falls.
  it('are those of the full parse when lines are long', () => {
    for (let width = 100; width < 280; width += 1) {
      const long = 'w'.repeat(width);
      for (const source of [
        `${long}\r\n> - ${long}\r\n${long}\r\n\r\n| ${long} | b |\r\n|---|---|\r\n| c | ${long} |`,
        `[a]: ${long}\n[^b]: ${long}\n\n- - ${long}\n    ${long}\n${long}\n===`,
      ]) {
        expect(found(source), `${width}`).toEqual(parsed(source));
      }
    }
  });

  it('keep no inline reading', () => {
    const [passage] = passages('**a** [b](c) `d`', UNWATCHED);
    expect(passage?.lines).toEqual(['**a** [b](c) `d`']);
  });
});
