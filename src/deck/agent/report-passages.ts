/**
 * The passages of a Markdown string as the parser itself finds them: its block
 * tokenizer is run with its own extensions, and the text it would then read for
 * emphasis, links, code spans and the like is left unread. That reading is what
 * costs, and it changes no block, so the passages are those of the full parse.
 */

import { parse, preprocess } from 'micromark';
import { gfmFootnote } from 'micromark-extension-gfm-footnote';
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough';
import { gfmTable } from 'micromark-extension-gfm-table';
import { subtokenize } from 'micromark-util-subtokenize';
import type { Event, Token, TokenizeContext } from 'micromark-util-types';

/** What the parser reads besides CommonMark. */
export const extensions = () => [
  gfmTable(),
  gfmStrikethrough({ singleTilde: false }),
  gfmFootnote(),
];

export interface Passage {
  /**
   * What holds it: a paragraph, heading text, `tableContent` for a cell, or a
   * part of a definition or fence line, which is read for escapes alone.
   */
  in: string;
  /** The line it starts on, from 1. */
  line: number;
  /** Its lines, without the markers of the quotes and lists around them. */
  lines: string[];
}

/** Told of the quotes and lists as the parser comes to them. */
export interface Watch {
  /** A quote, list item or footnote marker on this line. */
  marker(line: number): void;
  /** A line the parser carries into a quote or item that did not mark it. */
  lazy(line: number): void;
  /** Every line, once read, carried or not. */
  read(line: number): void;
}

const MARKS = new Set(['blockQuotePrefix', 'listItemPrefix', 'gfmFootnoteDefinition']);
/** Characters handed to the parser between two looks at what it has found. */
const PIECE = /[^\n]{0,128}\n?/gu;
/** How far back events may move when containers are closed around them. */
const MOVED = 128;

/**
 * The events of the blocks of `source`, read a piece at a time, so that a watch
 * can stop the reading of what would take too long before it does.
 */
function blocks(source: string, watch: Watch): Event[] {
  const parser = parse({ extensions: extensions() });
  const tokenizer = parser.document();
  const prepare = preprocess();
  const seen = new WeakSet<Token>();
  let scanned = 0;
  let line = 1;
  const look = (events: readonly Event[], reached: number) => {
    for (let i = Math.max(scanned - MOVED, 0); i < events.length; i += 1) {
      const [kind, token] = events[i] as Event;
      if (kind !== 'enter' || !MARKS.has(token.type) || seen.has(token)) continue;
      seen.add(token);
      watch.marker(token.start.line);
    }
    scanned = events.length;
    for (; line < reached; line += 1) {
      if (parser.lazy[line]) watch.lazy(line);
      watch.read(line);
    }
  };
  for (const [piece] of source.matchAll(PIECE)) {
    tokenizer.write(prepare(piece, undefined, false));
    look(tokenizer.events, tokenizer.now().line);
  }
  const events = tokenizer.write(prepare('', undefined, true));
  look(events, tokenizer.now().line + 1);
  return events;
}

/**
 * Read the blocks within the events, leaving text and strings unread, and tell
 * of each passage of them.
 */
function expand(
  events: Event[],
  passage?: (first: Token, context: TokenizeContext, holder: string) => void,
): void {
  let done = false;
  while (!done) {
    let around = '';
    for (const [kind, token, context] of events) {
      if (kind !== 'enter') continue;
      if (token.contentType === 'text' || token.contentType === 'string') {
        // The first chunk of a passage stands for all that are linked to it.
        if (!token.previous) passage?.(token, context, around);
        // Left unread.
        token.contentType = undefined;
      }
      around = token.type;
    }
    done = subtokenize(events);
  }
}

/** The lines, from 0, that the parser reads as code in a fence or an indent. */
export function codeLines(source: string, watch: Watch): Set<number> {
  const events = blocks(source, watch);
  expand(events);
  const code = new Set<number>();
  for (const [kind, { type, start, end }] of events) {
    if (kind !== 'enter' || (type !== 'codeFenced' && type !== 'codeIndented')) continue;
    // A block the text ends inside of may stop at the start of the next line.
    const last = end.column === 1 ? end.line - 1 : end.line;
    for (let line = start.line; line <= last; line += 1) code.add(line - 1);
  }
  return code;
}

export function passages(source: string, watch: Watch): Passage[] {
  const events = blocks(source, watch);
  const found: { first: Token; context: TokenizeContext; holder: string }[] = [];
  expand(events, (first, context, holder) => found.push({ first, context, holder }));
  return found.map(({ first, context, holder }) => {
    const lines: string[] = [];
    for (let chunk: Token | undefined = first; chunk; chunk = chunk.next) {
      lines.push(context.sliceSerialize(chunk).replace(/\r?\n?$/u, ''));
    }
    return { in: holder, line: first.start.line, lines };
  });
}
