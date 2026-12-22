/**
 * The text of raw HTML, which CommonMark and a browser show as it is written.
 * Only the Markdown within a line is read in it, so a leading number, sign or
 * marker stays. Lines that carry one list marker are passages of their own.
 */

import type { Root } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough';
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough';
import { trimSpaceStart } from './report-space.js';

const NO_BLOCKS = {
  disable: {
    null: [
      'blockQuote',
      'codeFenced',
      'codeIndented',
      'definition',
      'headingAtx',
      'htmlFlow',
      'list',
      'setextUnderline',
      'thematicBreak',
    ],
  },
};

/** Paragraphs and what is inside them, and no other block. */
export const inlineMarkdown = (source: string): Root =>
  fromMarkdown(source, {
    extensions: [gfmStrikethrough({ singleTilde: false }), NO_BLOCKS],
    mdastExtensions: [gfmStrikethroughFromMarkdown()],
  });

const BULLET = /^([-*+])(?=[ \t]|$)/u;
const ORDERED = /^\d{1,9}([.)])(?=[ \t]|$)/u;
/** Words, or a task box: a number or a sign keeps the marker before it. */
const WORDS = /^(?:[*_`[]{0,3}\p{L}|\[[ xX]\](?=[ \t]|$))/u;
const AMOUNT = /^\p{Lu}{3}[ \t]*[\d\p{Sc}]/u;

export interface Run {
  text: string;
  /** Lines before it, from 0. */
  line: number;
  /** A bullet marker was taken off it. */
  item: boolean;
}

/** The kind of list marker a line starts with. */
function marker(line: string): string | undefined {
  const bullet = BULLET.exec(line)?.[1];
  if (bullet !== undefined) return bullet;
  const ordered = ORDERED.exec(line)?.[1];
  return ordered === undefined ? undefined : `1${ordered}`;
}

/**
 * The passages of one run of HTML text. It is split only at consecutive lines
 * with the same marker, and a marker is taken off only where words follow.
 */
export function runs(value: string): Run[] {
  const lines = value.split('\n').map(trimSpaceStart);
  const markers = lines.map(marker);
  const listed = (i: number) =>
    markers[i] !== undefined && (markers[i] === markers[i - 1] || markers[i] === markers[i + 1]);
  const out: { lines: string[]; line: number; item: boolean }[] = [];
  lines.forEach((line, i) => {
    if (!listed(i)) {
      const last = out.at(-1);
      if (last === undefined) out.push({ lines: [line], line: i, item: false });
      else last.lines.push(line);
      return;
    }
    const rest = trimSpaceStart(line.slice(1));
    const item = BULLET.test(line) && WORDS.test(rest) && !AMOUNT.test(rest);
    out.push({ lines: [item ? rest : line], line: i, item });
  });
  return out.map(({ lines: text, line, item }) => ({ text: text.join('\n'), line, item }));
}
