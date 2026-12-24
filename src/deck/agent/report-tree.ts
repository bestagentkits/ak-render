/**
 * The headings and passages a reader of a Markdown report sees, in order, and a
 * list of what was left out. CommonMark with GFM tables, strikethrough and
 * footnotes is read by micromark; this only maps its tree to deck content.
 */

import type { Nodes, PhrasingContent, Root, Table, TableRow } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote';
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import {
  BLOCK,
  type HtmlToken,
  hides,
  htmlTokens,
  INLINE,
  loneTick,
  MEDIA,
  SILENT,
  VOID,
} from './report-html.js';
import { type LineAt, REPORT_LIMITS, readingBudget } from './report-limits.js';
import {
  firstWords,
  type Label,
  type Part,
  type PartKind,
  type ReportBlocks,
  type TextBlock,
  type Unclosed,
} from './report-parts.js';
import { extensions } from './report-passages.js';
import { readPreface } from './report-preface.js';
import { isBlank, trimRuns, trimSpace, trimSpaceEnd, trimSpaceStart } from './report-space.js';
import { laterClosers, STRUCK } from './report-struck.js';
import { decodeText, HTML_SPACE } from './report-text.js';

const commonMark = (source: string): Root =>
  fromMarkdown(source, {
    extensions: extensions(),
    mdastExtensions: [
      gfmTableFromMarkdown(),
      gfmStrikethroughFromMarkdown(),
      gfmFootnoteFromMarkdown(),
    ],
  });

/** The only way to the parser: the report's limits are checked first. */
type Parse = (source: string, lineAt?: LineAt) => Root;

function limitedParser(): Parse {
  const check = readingBudget();
  return (source, lineAt) => {
    check(source, lineAt);
    return commonMark(source);
  };
}

/** Lines under a table read in one go. */
const LOT = 1000;

/** A line with nothing Markdown reads as more than its own characters. */
const PLAIN = /^\p{L}[\p{L}\p{M}\p{N} ,.;:!?'"()%/+=@#$-]*$/u;

const TASK = /^\[([ xX])\](?:\s+|$)/u;
const ALERT = /^\[!(note|tip|important|warning|caution)\](?:\s+|$)/iu;

/** What a passage is, when it is the first of a list item or of a quote. */
type Mark = 'task' | 'alert';
interface Marked {
  mark: Mark;
  /** Where the list item or quote ends. */
  to: number;
}

/**
 * The paragraph of a list item or quote that starts with a box or a tag, as
 * its source writes it: not in code, a link or behind a backslash. A tag holds
 * to the end of its quote, for when nothing else is on its line.
 */
function marking(node: Nodes, source: string, marks: Map<Nodes, Marked>): void {
  if (node.type !== 'listItem' && node.type !== 'blockquote') return;
  const first = node.children[0];
  if (first?.type !== 'paragraph' || first.children[0]?.type !== 'text') return;
  const mark = node.type === 'listItem' ? 'task' : 'alert';
  const from = first.children[0].position?.start.offset ?? 0;
  if (!(mark === 'task' ? TASK : ALERT).test(source.slice(from, from + 20))) return;
  marks.set(first, { mark, to: node.position?.end.offset ?? 0 });
}

/** A task box or alert tag as a label and the text it is on. */
function labelled(text: string, mark: Mark | undefined): { label?: Label; text: string } {
  const found = mark === undefined ? null : (mark === 'task' ? TASK : ALERT).exec(text);
  if (found === null) return { text };
  const written = (found[1] as string).toLowerCase();
  let label = written as Label;
  if (mark === 'task') label = written === 'x' ? 'done' : 'open';
  return { label, text: text.slice(found[0].length) };
}

/** A piece of one passage, in reading order. */
type Piece =
  | { kind: 'words'; value: string; line: number }
  | { kind: 'struck'; line: number; words: string }
  | { kind: 'image'; alt: string; line: number }
  | { kind: 'html'; token: HtmlToken; line: number };

interface Hidden {
  name: string;
  depth: number;
  part: Part;
  /** The closing tag that ends a struck element, found before it was hidden. */
  until?: HtmlToken;
}

type Tag = Extract<HtmlToken, { kind: 'tag' }>;

/**
 * The opening tags of a passage that something in it closes, each with its
 * closer. A tag named in backticks, or inside an element whose text is never
 * shown, is neither.
 */
function paired(
  list: readonly ({ kind: 'html'; token: HtmlToken } | { kind: 'words' | 'struck' | 'image' })[],
): Map<HtmlToken, Tag> {
  const open = new Map<string, Tag[]>();
  const found = new Map<HtmlToken, Tag>();
  let unseen: { name: string; depth: number } | undefined;
  for (const piece of list) {
    if (piece.kind !== 'html' || piece.token.kind !== 'tag' || piece.token.quoted) continue;
    const { token } = piece;
    const { name, closing } = token;
    if (unseen !== undefined) {
      if (name !== unseen.name) continue;
      unseen.depth += closing ? -1 : SILENT.has(name) ? 0 : 1;
      if (unseen.depth === 0) unseen = undefined;
      if (unseen !== undefined) continue;
    } else if (!closing && !VOID.has(name) && !token.empty) {
      if (SILENT.has(name) || MEDIA.has(name) || hides(token.attributes)) {
        unseen = { name, depth: 1 };
      }
    }
    const stack = open.get(name) ?? [];
    open.set(name, stack);
    if (!closing) stack.push(token);
    else {
      const opener = stack.pop();
      if (opener !== undefined) found.set(opener, token);
    }
  }
  return found;
}

const lineOf = (node: Nodes) => node.position?.start.line ?? 1;
const WORD = /[\p{L}\p{N}]/u;
const ALT = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/u;

type Parent = Extract<PhrasingContent, { children: unknown }>;

/** The names written with two underscores on each side in code. */
const DUNDERS = new Set(
  'abs add all annotations await bool bytes call class contains del delitem dict dir dirname doc enter eq exit file filename format ge getattr getitem gt hash init init_subclass iter le len lt main module mro mul name ne new next post_init proto repr setattr setitem slots str sub version'.split(
    ' ',
  ),
);

/**
 * Markers stay as written inside a word, around a file pattern such as
 * `src/**\/*.ts` and around a name such as `__init__`. Anything else the parser
 * read as emphasis loses them.
 */
function literalMarkers(node: Parent, source: string) {
  const from = node.position?.start.offset ?? 0;
  const to = node.position?.end.offset ?? 0;
  const first = node.children[0]?.position?.start.offset ?? from;
  const last = node.children.at(-1)?.position?.end.offset ?? to;
  const open = source.slice(from, first);
  const close = source.slice(last, to);
  const inside = source.slice(first, last);
  const before = source[from - 1] ?? '';
  const after = source[to] ?? '';
  const intraword =
    (WORD.test(before) && WORD.test(inside[0] ?? '')) ||
    (WORD.test(after) && WORD.test(inside.at(-1) ?? ''));
  const glob =
    inside.startsWith('/*') ||
    inside.endsWith('*/') ||
    (before === '/' && inside.startsWith('/')) ||
    (after === '/' && inside.endsWith('/')) ||
    // `*.ts,*.js`
    (open === '*' && inside.startsWith('.') && after === '.' && WORD.test(source[to + 1] ?? ''));
  const dunder = open === '__' && DUNDERS.has(inside);
  return intraword || glob || dunder ? { open, close } : undefined;
}

/** The pieces of a passage. Emphasis and links are read through, with a stack. */
function pieces(children: readonly PhrasingContent[], source: string): Piece[] {
  const out: Piece[] = [];
  const stack: ({ node: PhrasingContent } | { piece: Piece })[] = [];
  const push = (nodes: readonly PhrasingContent[]) => {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      stack.push({ node: nodes[i] as PhrasingContent });
    }
  };
  push(children);
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if ('piece' in next) {
      out.push(next.piece);
      continue;
    }
    const { node } = next;
    const line = lineOf(node);
    const words = (value: string): Piece => ({ kind: 'words', value, line });
    if (node.type === 'text' || node.type === 'inlineCode') out.push(words(node.value));
    else if (node.type === 'break') out.push(words(' '));
    else if (node.type === 'image' || node.type === 'imageReference') {
      out.push({ kind: 'image', alt: node.alt ?? '', line });
    } else if (node.type === 'delete') {
      const from = node.position?.start.offset ?? 0;
      const written = source.slice(from, node.position?.end.offset ?? from);
      out.push({ kind: 'struck', line, words: trimRuns(written, '~') });
    } else if (node.type === 'html') {
      for (const token of htmlTokens(node.value)) out.push({ kind: 'html', token, line });
    } else if ('children' in node) {
      const link = node.type === 'link' || node.type === 'linkReference';
      const literal = link ? undefined : literalMarkers(node, source);
      if (literal !== undefined) stack.push({ piece: words(literal.close) });
      push(node.children);
      if (literal !== undefined) out.push(words(literal.open));
    }
    // A footnote marker is not text of the report.
  }
  return out;
}

/**
 * An embedded file written as text, which no slide may carry. Every part has a
 * bounded length, so that looking for one takes linear time.
 */
const DATA_URI = /data:[^\s,;"'<>]{0,80}(?:;[^\s,;"'<>]{0,80}){0,4},[A-Za-z0-9+/=%_-]{16,}/giu;

function reader(source: string, parse: Parse) {
  const blocks: TextBlock[] = [];
  const parts: Part[] = [];
  let unclosed: Unclosed | undefined;
  let hidden: Hidden | undefined;
  /** The label of a tag that stood alone, for the next passage of its quote. */
  let carried: { label: Label; to: number } | undefined;
  /** Passages being read only to list their words, which no slide gets. */
  let listing = false;
  const mayBeStruck: { line: number; endLine: number }[] = [];
  let struckCloser: ReturnType<typeof laterClosers> = () => undefined;
  const lines = source.split('\n');
  const end = trimSpaceEnd(source).length;
  let closers: Map<string, number> | undefined;
  /** Whether a closing tag of this name comes anywhere after `offset`. */
  const closedLater = (name: string, offset: number) => {
    if (closers === undefined) {
      closers = new Map();
      // Read once: names are whatever the report writes.
      for (const found of source.toLowerCase().matchAll(/<\/([a-z][a-z0-9-]*)/gu)) {
        closers.set(found[1] as string, found.index);
      }
    }
    return (closers.get(name) ?? -1) > offset;
  };

  /** Whether a tag is all that its line of the report says. */
  const alone = (raw: string, at: number) => {
    const line = lines[at - 1] ?? '';
    return line.length <= raw.length + 40 && line.replace(/^[ \t>]+/u, '').startsWith(raw)
      ? isBlank(line.slice(line.indexOf(raw) + raw.length))
      : false;
  };

  const omit = (kind: PartKind, line: number, endLine = line, words = '') => {
    parts.push({
      kind,
      line,
      ...(endLine > line ? { endLine } : {}),
      ...(words === '' ? {} : { words: firstWords(words) }),
    });
  };

  /** Count the tags of the element that hides, and nothing else. */
  const within = (open: Hidden, token: HtmlToken, line: number) => {
    if (open.until !== undefined) {
      if (token !== open.until) return;
    } else {
      if (token.kind !== 'tag' || token.name !== open.name) return;
      if (token.quoted) return;
      if (token.closing) open.depth -= 1;
      else if (!SILENT.has(token.name)) open.depth += 1;
      if (open.depth > 0) return;
    }
    if (line > open.part.line) open.part.endLine = line;
    hidden = undefined;
  };

  /**
   * What is opened inside a table cell or a footnote ends with it, as it does
   * on the page.
   */
  const contain = (run: () => void) => {
    const [outer, before] = [hidden, unclosed];
    run();
    if (outer === undefined) hidden = undefined;
    unclosed = before;
  };

  /** One passage or heading: its text, split where HTML breaks it apart. */
  const passage = (
    level: number,
    list: readonly Piece[],
    node: Nodes,
    raw: boolean,
    marked?: Marked,
  ) => {
    const line = lineOf(node);
    const endLine = node.position?.end.line ?? line;
    const after = node.position?.end.offset ?? 0;
    const closed = paired(list);
    /**
     * Read once for the passage, however many of its tags ask: where the last
     * closer of each name that no opener takes stands, and whether an inline
     * element holds a lone backtick.
     */
    let spare: Map<string, number> | undefined;
    let lone: boolean | undefined;
    const spareClosers = () => {
      const taken = new Set<HtmlToken>(closed.values());
      const last = new Map<string, number>();
      for (const piece of list) {
        if (piece.kind !== 'html') continue;
        const { token } = piece;
        if (token.kind !== 'tag' || !token.closing || token.quoted || taken.has(token)) continue;
        last.set(token.name, Math.max(last.get(token.name) ?? -1, token.at));
      }
      return last;
    };
    /**
     * Whether a tag read as quoted may be a real one after all: a closer in
     * this block has no other opener, or a lone backtick in an inline element
     * may have moved the pairs of those around it.
     */
    const maybeReal = (found: Extract<HtmlToken, { kind: 'tag' }>) => {
      spare ??= spareClosers();
      if ((spare.get(found.name) ?? -1) > found.at) return true;
      lone ??= loneTick(source.slice(node.position?.start.offset ?? 0, after));
      return lone;
    };
    const listed = parts.length;
    let text = '';
    /** The line the text gathered so far starts on. */
    let from = line;
    let said = false;
    let tagged = false;
    /** Set by a tag that cannot be read: the rest of this block is left out. */
    let dropped = false;
    /** Inside preformatted text, whose lines stay apart. */
    let pre = false;
    /** The last character gathered. */
    let tail = '';
    const visible = hidden === undefined;
    /** Something other than space has been gathered. */
    let started = false;
    const gather = (value: string, at: number) => {
      if (!started) {
        const rest = trimSpaceStart(value);
        started = rest !== '';
        from = at + value.slice(0, value.length - rest.length).split('\n').length - 1;
      }
      tail = value.slice(-1) || tail;
      text += value;
    };
    const show = (passage: string, at: number, as: Mark | undefined) => {
      const whole = passage
        .replace(DATA_URI, (uri) => {
          omit(uri.startsWith('data:image/') ? 'image' : 'html', at);
          return ' ';
        })
        .replace(raw ? HTML_SPACE : /\s+/gu, ' ')
        .trim();
      let { label, text: shown } = labelled(whole, as);
      const offset = node.position?.start.offset ?? 0;
      if (shown === '') {
        if (label !== undefined && marked !== undefined) carried = { label, to: marked.to };
        return;
      }
      // A passage that is only listed neither takes the label nor sets one.
      if (!listing && carried !== undefined) {
        if (offset < carried.to) label ??= carried.label;
        carried = undefined;
      }
      said = true;
      blocks.push({
        level,
        text: shown,
        line,
        ...(level === 0 ? { endLine } : {}),
        ...(label === undefined ? {} : { label }),
      });
    };
    const say = () => {
      const gathered = text;
      text = '';
      tail = '';
      started = false;
      if (!pre) return show(gathered, raw ? from : line, marked?.mark);
      for (const [i, row] of trimSpaceStart(gathered).split('\n').entries()) {
        show(row, from + i, undefined);
      }
    };
    /**
     * A struck element hides up to its closer in the same block. Without one it
     * hides nothing: a name in a sentence, such as `<s>`, stays as written, and
     * anything that may strike what follows is told to the author.
     */
    const strike = (found: Extract<HtmlToken, { kind: 'tag' }>, at: number) => {
      const until = closed.get(found);
      if (until !== undefined) {
        omit('struck text', at);
        hidden = { name: found.name, depth: 1, part: parts.at(-1) as Part, until };
        return;
      }
      if (found.quoted && !listing && maybeReal(found)) {
        mayBeStruck.push({ line: at, endLine: Math.max(endLine, at) });
      }
      const later = raw ? undefined : struckCloser(found.name, after);
      const meant = !found.quoted && (raw || later !== undefined || alone(found.raw, at));
      if (!meant) gather(found.raw, at);
      else if (!listing) {
        const last = struckCloser(found.name, after)?.line ?? endLine;
        mayBeStruck.push({ line: at, endLine: Math.max(last, at) });
      }
    };
    const tag = (found: Extract<HtmlToken, { kind: 'tag' }>, at: number) => {
      const { name, attributes, closing } = found;
      const hiding = hides(attributes);
      if (STRUCK.has(name) && !hiding) {
        tagged = true;
        if (!closing) strike(found, at);
        // In backticks it is a mention, and stays like the opener.
        else if (found.quoted) gather(found.raw, at);
        return;
      }
      const silent = hiding || SILENT.has(name) || MEDIA.has(name);
      const known = silent || BLOCK.has(name) || INLINE.has(name);
      // `List<template>` with nothing to close it is a type, not an element.
      const typed =
        known &&
        !closing &&
        attributes === '' &&
        name !== 'br' &&
        WORD.test(tail) &&
        !closed.has(found) &&
        !closedLater(name, after);
      if (typed || !known) {
        gather(found.raw, at);
        return;
      }
      tagged = true;
      if (BLOCK.has(name)) say();
      if (name === 'pre') pre = !closing;
      if (closing) return;
      if (name === 'br') gather(' ', at);
      if (!silent) return;
      let kind: PartKind = 'hidden content';
      if (name === 'script' || name === 'style') kind = name;
      else if (MEDIA.has(name) && !hiding) kind = 'image';
      const alt = name === 'img' && !hiding ? ALT.exec(attributes) : null;
      omit(kind, at, at, alt?.[1] ?? alt?.[2] ?? '');
      if (!VOID.has(name) && !found.empty) {
        hidden = { name, depth: 1, part: parts.at(-1) as Part };
      }
    };
    /** A tag that cannot be read takes its content with it. */
    const broken = (token: Extract<HtmlToken, { kind: 'broken' }>, at: number) => {
      const { name, rest } = token;
      const closes = !VOID.has(name) && closedLater(name, node.position?.start.offset ?? 0);
      omit('html', at, closes ? at : endLine);
      if (closes || (!VOID.has(name) && /hidden|display/iu.test(rest))) {
        hidden = { name, depth: 1, part: parts.at(-1) as Part };
      } else dropped = true;
    };
    for (const piece of list) {
      if (hidden !== undefined) {
        if (piece.kind === 'html') within(hidden, piece.token, piece.line);
      } else if (dropped) break;
      else if (piece.kind === 'words') gather(piece.value, piece.line);
      else if (piece.kind === 'image') omit('image', piece.line, piece.line, piece.alt);
      else if (piece.kind === 'struck') omit('struck text', piece.line, piece.line, piece.words);
      else if (piece.token.kind === 'text') {
        gather(raw ? decodeText(piece.token.value) : piece.token.value, piece.line);
      } else if (piece.token.kind === 'broken') {
        say();
        broken(piece.token, piece.line);
      } else if (piece.token.kind === 'tag') tag(piece.token, piece.line);
      else if (piece.token.kind === 'comment') {
        const { closed } = piece.token;
        omit('comment', piece.line, closed ? piece.line : endLine);
        if (!closed) unclosed = { kind: 'comment', line: piece.line, swallowed: [] };
      }
    }
    say();
    // A struck element never outlives the block that holds it.
    if (hidden?.until !== undefined) hidden = undefined;
    if (tagged && !said && parts.length === listed && hidden === undefined) {
      omit('html', line, endLine);
    }
    // What follows a heading that shows nothing is not the section before it.
    if (level > 0 && !said && visible) blocks.push({ level, text: '', line, untitled: true });
  };

  /** A block of HTML as pieces, each on its own line of the report. */
  const htmlPieces = (value: string, start: number): Piece[] => {
    let line = start;
    let seen = 0;
    return htmlTokens(value).map((token) => {
      for (; seen < token.at; seen += 1) if (value[seen] === '\n') line += 1;
      return { kind: 'html', token, line };
    });
  };

  /** A code fence the report ends inside, which swallows what follows it. */
  const unclosedFence = (value: string, node: Nodes) => {
    const from = node.position?.start.offset ?? 0;
    const to = node.position?.end.offset ?? 0;
    const marks = /^(`{3,}|~{3,})/u.exec(source.slice(from, from + 100))?.[1];
    if (marks === undefined || to < end) return;
    const last = trimSpace(source.slice(source.lastIndexOf('\n', to - 1) + 1, to));
    const closed =
      lineOf(node) !== node.position?.end.line &&
      last.length >= marks.length &&
      last === (marks[0] as string).repeat(last.length);
    if (closed) return;
    const headings = value
      .split('\n')
      .flatMap((text) => /^[ \t]{0,3}#{1,6}[ \t]+(\S[^\n]*)$/u.exec(text)?.[1] ?? []);
    unclosed = {
      kind: 'code fence',
      line: lineOf(node),
      swallowed: headings.slice(0, 10).map(firstWords),
    };
  };

  /** The visible text of passages that are listed as left out, not carried. */
  const aside = (nodes: readonly { children: PhrasingContent[] }[], at: Nodes): string[] => {
    const before = blocks.length;
    listing = true;
    for (const node of nodes) {
      contain(() => passage(0, pieces(node.children, source), at, false));
    }
    listing = false;
    return blocks.splice(before).map((block) => block.text);
  };

  const written = (node: Nodes) =>
    source.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0).trimStart();

  /**
   * GFM reads any line under a table as a row. Under a table drawn with outer
   * bars, a line without them is a sentence of the report, and is carried.
   */
  const proseAfter = (table: Table): TableRow[] => {
    if (!written(table).startsWith('|')) return [];
    const from = table.children.findIndex((row) => !written(row).startsWith('|'));
    return from < 0 ? [] : table.children.slice(from);
  };

  /** Those lines, read together: each is a paragraph of its own. */
  const sentences = (rows: readonly TableRow[]) => {
    // A line of words and punctuation reads as itself, and costs no parse.
    const marked = rows.filter((row) => !PLAIN.test(written(row)));
    const read = new Map<TableRow, Piece[]>();
    // In lots, so that no one reading is of a great many paragraphs.
    for (let from = 0; from < marked.length; from += LOT) {
      const lot = marked.slice(from, from + LOT);
      const text = lot.map(written).join('\n\n');
      // Each row is one line, and every second line of the text read.
      const named = (line: number) => lineOf(lot[Math.floor((line - 1) / 2)] as TableRow);
      let at = 0;
      for (const node of parse(text, named).children) {
        const row = lot[at];
        at += 1;
        if (node.type !== 'paragraph' || row === undefined) continue;
        read.set(row, pieces(node.children, text));
      }
    }
    for (const row of rows) {
      const line = lineOf(row);
      const own = written(row);
      const list: Piece[] | undefined = PLAIN.test(own)
        ? [{ kind: 'words', value: own.trimEnd(), line }]
        : read.get(row)?.map((piece) => ({ ...piece, line }));
      if (list !== undefined) passage(0, list, row, false);
    }
  };

  const visit = (root: Root) => {
    const stack: Nodes[] = [root];
    const marks = new Map<Nodes, Marked>();
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      const line = lineOf(node);
      const endLine = node.position?.end.line ?? line;
      marking(node, source, marks);
      if (node.type === 'paragraph') {
        passage(0, pieces(node.children, source), node, false, marks.get(node));
      } else if (node.type === 'heading') {
        passage(node.depth, pieces(node.children, source), node, false);
      } else if (node.type === 'html') passage(0, htmlPieces(node.value, line), node, true);
      else if (node.type === 'table') {
        const prose = proseAfter(node);
        const rows = node.children.slice(0, node.children.length - prose.length);
        // Read through the same filter, so the first words hold nothing hidden.
        const cells = aside(
          // Cells past the header's columns are not part of the table.
          rows.flatMap((row) => row.children.slice(0, rows[0]?.children.length)),
          node,
        );
        const last = rows.at(-1)?.position?.end.line ?? endLine;
        if (hidden === undefined) omit('table', line, last, cells.slice(0, 8).join(' | '));
        sentences(prose);
      } else if (node.type === 'footnoteDefinition') {
        let said: string[] = [];
        contain(() => {
          said = aside(
            node.children.filter((child) => child.type === 'paragraph'),
            node,
          );
        });
        if (hidden === undefined) omit('footnote', line, endLine, said.join(' '));
      } else if ('children' in node) {
        for (let i = node.children.length - 1; i >= 0; i -= 1) {
          stack.push(node.children[i] as Nodes);
        }
      } else if (hidden === undefined && node.type === 'code') {
        omit('code', line, endLine, node.value.split('\n').slice(0, 5).join(' '));
        unclosedFence(node.value, node);
      } else if (hidden === undefined && node.type === 'definition') {
        omit('link definition', line, endLine);
      }
    }
  };

  return {
    read(): ReportBlocks {
      const root = parse(source);
      struckCloser = laterClosers(
        root,
        (tags) =>
          new Set(paired(tags.map(({ token }) => ({ kind: 'html' as const, token }))).values()),
      );
      visit(root);
      if (hidden !== undefined) {
        const last = source.slice(0, end).split('\n').length;
        hidden.part.endLine = last;
        unclosed ??= {
          kind: 'hidden element',
          line: hidden.part.line,
          swallowed: [],
          element: hidden.name,
          lines: Math.max(last - hidden.part.line, 0),
        };
      }
      return { blocks, parts, mayBeStruck, ...(unclosed === undefined ? {} : { unclosed }) };
    },
  };
}

/** Throws `ReportTooCostly` for a report beyond the reading limits. */
export function readReport(report: string): ReportBlocks {
  const parse = limitedParser();
  // Before anything reads it, the preface included.
  if (report.length > REPORT_LIMITS.chars) parse(report);
  const preface = readPreface(report);
  const read = reader(preface.source, parse).read();
  const unclosed = read.unclosed ?? preface.unclosed;
  return {
    blocks: read.blocks,
    mayBeStruck: read.mayBeStruck,
    parts: [...preface.parts, ...read.parts].sort((a, b) => a.line - b.line),
    ...(unclosed === undefined ? {} : { unclosed }),
  };
}

/** The visible text of a passage of Markdown, on one line. */
export const visibleText = (source: string): string =>
  readReport(source)
    .blocks.flatMap((block) => (block.untitled ? [] : [block.text]))
    .join(' ');
