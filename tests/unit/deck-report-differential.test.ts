import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote';
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import { gfmFootnote } from 'micromark-extension-gfm-footnote';
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough';
import { gfmTable } from 'micromark-extension-gfm-table';
import { describe, expect, it } from 'vitest';
import { readReport } from '../../src/deck/agent/report-tree.js';

// biome-ignore lint/suspicious/noExplicitAny: the tree is walked loosely.
type Any = any;

/** Examples in the manner of the CommonMark specification, section by section. */
const EXAMPLES = [
  // Tabs, escapes and references
  '\tfoo\tbaz\t\tbim',
  '  - foo\n\n\tbar',
  '\\*not emphasized*\n\\<br/> not a tag\n\\[not a link](/foo)',
  '&nbsp; &amp; &copy; &AElig; &Dcaron;\n&frac34; &HilbertSpace; &DifferentialD;',
  // Thematic breaks and headings
  'Foo\n***\nbar',
  '- foo\n***\n- bar',
  '# foo *bar* \\*baz\\*',
  '### foo \\###\n## foo #\\##',
  'Foo *bar\nbaz*\n====',
  '> Foo\n---',
  '- foo\n---',
  'Foo\n= =\n\nFoo\n--- -',
  '    a simple\n      indented code block',
  // Fences
  '```\n<\n >\n```',
  '``\nfoo\n``',
  '```\naaa\n~~~\n```',
  '> ```\n> aaa\n\nbbb',
  '- ```\n  aaa\n\n  bbb\n  ```\n\nccc',
  '``` aa ```\nfoo',
  // HTML blocks
  '<table><tr><td>\n<pre>\n**Hello**,\n\n_world_.\n</pre>\n</td></tr></table>',
  '<del>\n\n*foo*\n\n</del>',
  '<!-- foo -->*bar*\n*baz*',
  '<?php\n\n  echo ">";\n\n?>\nokay',
  '<div>\n*hello*\n         <foo><a>',
  // Definitions
  '[foo]: /url "title"\n\n[foo]',
  '[foo]:\n\n[foo]',
  '[foo]: <> "t"\n\n[foo]',
  'Foo\n[bar]: /baz\n\n[bar]',
  '[foo]: /url "title" ok',
  // Quotes and lists
  '> # Foo\n> bar\n> baz',
  '> bar\nbaz\n> foo',
  '> - foo\n- bar',
  '1.  A paragraph\n    with two lines.\n\n        indented code\n\n    > A block quote.',
  '- a\n - b\n  - c\n   - d\n    - e',
  '10) foo\n    - bar',
  '- # Foo\n- Bar\n  ---\n  baz',
  // Inlines
  '`foo`bar`',
  '`` foo ` bar ``',
  '*a `*`*',
  'a * foo bar*',
  'foo*bar*',
  '**foo "*bar*" foo**',
  '*foo**bar**baz*',
  '[a](<b)c> "d")',
  '[link [foo [bar]]](/uri)',
  '![foo *bar*][]\n\n[foo *bar*]: train.jpg "train & tracks"',
  '<http://foo.bar.`baz>`',
  'foo <a href="hi\'">bar</a> baz',
  'foo  \nbaz\\\nbim',
  // GFM tables, strikethrough and footnotes
  '| foo | bar |\n| --- | --- |\n| baz | bim |\n\nbar',
  '| abc | def |\n| --- | --- |\n| bar | baz |\nbar',
  '~~Hi~~ Hello, ~there~ world!',
  'Text[^note].\n\n[^note]: The note\n    goes on.',
];

/** Each run of letters and digits the tree shows, with its line. */
function shown(source: string): { word: string; line: number }[] {
  const out: { word: string; line: number }[] = [];
  const tree = fromMarkdown(source, {
    extensions: [gfmTable(), gfmStrikethrough(), gfmFootnote()],
    mdastExtensions: [
      gfmTableFromMarkdown(),
      gfmStrikethroughFromMarkdown(),
      gfmFootnoteFromMarkdown(),
    ],
  });
  const stack: Any[] = [tree];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') {
      for (const word of node.value.match(/[\p{L}\p{N}]+/gu) ?? []) {
        out.push({ word, line: node.position.start.line });
      }
    }
    stack.push(...(node.children ?? []));
  }
  return out;
}

describe('every visible word is carried or listed', () => {
  it.each(EXAMPLES)('%j', (source) => {
    const { blocks, parts } = readReport(source);
    const carried = blocks.map((block) => block.text).join(' ');
    const lost = shown(source).filter(
      ({ word, line }) =>
        !carried.includes(word) &&
        !parts.some((part) => line >= part.line && line <= (part.endLine ?? part.line)),
    );
    expect(lost).toEqual([]);
  });
});
