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
import { gfmFootnote } from 'micromark-extension-gfm-footnote';
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough';
import { gfmTable } from 'micromark-extension-gfm-table';
import {
  BLOCK,
  type HtmlToken,
  hides,
  htmlTokens,
  INLINE,
  MEDIA,
  SILENT,
  VOID,
} from './report-html.js';
import { inlineMarkdown, runs } from './report-inline.js';
import { REPORT_LIMITS, readingBudget } from './report-limits.js';
import {
  firstWords,
  type Label,
  type Part,
  type PartKind,
  type ReportBlocks,
  type TextBlock,
  type Unclosed,
} from './report-parts.js';
import { readPreface } from './report-preface.js';
import { isBlank, trimRuns, trimSpace, trimSpaceEnd, trimSpaceStart } from './report-space.js';

const commonMark = (source: string): Root =>
  fromMarkdown(source, {
    extensions: [gfmTable(), gfmStrikethrough({ singleTilde: false }), gfmFootnote()],
    mdastExtensions: [
      gfmTableFromMarkdown(),
      gfmStrikethroughFromMarkdown(),
      gfmFootnoteFromMarkdown(),
    ],
  });

/** The only way to the parser: the report's limits are checked first. */
type Parse = (source: string, firstLine?: number, inline?: boolean) => Root;

function limitedParser(): Parse {
  const check = readingBudget();
  return (source, firstLine, inline = false) => {
    check(source, firstLine, inline);
    return inline ? inlineMarkdown(source) : commonMark(source);
  };
}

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
function paired(list: readonly Piece[]): Map<HtmlToken, Tag> {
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

/** A passage found between two HTML tags, and the line it starts on, from 0. */
interface Segment {
  text: string;
  line: number;
  mark?: Mark;
}

interface Reread {
  segments: Segment[];
  /** Images and struck text, which reach no slide as text. */
  omitted: { kind: 'image' | 'struck text'; line: number; words: string }[];
}

/** A run of text between two HTML tags, the Markdown within its lines read. */
function between(value: string, parse: Parse, firstLine: number): Reread {
  const out: Reread = { segments: [], omitted: [] };
  for (const run of runs(value)) {
    const stack: Nodes[] = [parse(run.text, firstLine + run.line, true)];
    let open: Segment | undefined;
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      const line = run.line + lineOf(node) - 1;
      if (node.type === 'paragraph') {
        // A box is one only as written, not quoted as code.
        const boxed = run.item && TASK.test(run.text);
        open = { text: '', line, ...(boxed ? { mark: 'task' } : {}) };
        out.segments.push(open);
      }
      if (node.type === 'image' || node.type === 'imageReference') {
        out.omitted.push({ kind: 'image', line, words: node.alt ?? '' });
      } else if (node.type === 'delete') {
        const from = node.position?.start.offset ?? 0;
        const written = run.text.slice(from, node.position?.end.offset ?? from);
        out.omitted.push({ kind: 'struck text', line, words: trimRuns(written, '~') });
      } else if (node.type === 'break') {
        if (open !== undefined) open.text += ' ';
      } else if ('value' in node) {
        const from = node.position?.start.offset ?? 0;
        // Three backticks in HTML name a fence; they are not quoting a span.
        const fence = node.type === 'inlineCode' && run.text.startsWith('```', from);
        const value = fence ? run.text.slice(from, node.position?.end.offset) : node.value;
        if (open !== undefined) open.text += value;
      } else if ('children' in node) {
        for (let i = node.children.length - 1; i >= 0; i -= 1)
          stack.push(node.children[i] as Nodes);
      }
    }
  }
  return out;
}

/**
 * An embedded file written as text, which no slide may carry. Every part has a
 * bounded length, so that looking for one takes linear time.
 */
const DATA_URI = /data:[^\s,;"'<>]{0,80}(?:;[^\s,;"'<>]{0,80}){0,4},[A-Za-z0-9+/=%_-]{16,}/giu;

/** Elements whose text is struck through. */
const STRUCK = new Set(['del', 's', 'strike']);
/** Tags that open or close a table cell. */
const CELLS = new Set(['td', 'th', 'tr', 'table']);

function reader(source: string, parse: Parse) {
  const blocks: TextBlock[] = [];
  const parts: Part[] = [];
  let unclosed: Unclosed | undefined;
  let hidden: Hidden | undefined;
  /** The label of a tag that stood alone, for the next passage of its quote. */
  let carried: { label: Label; to: number } | undefined;
  let lower: string | undefined;
  const closers = new Map<string, number>();
  /** Whether a closing tag of this name comes anywhere after `offset`. */
  const closedLater = (name: string, offset: number) => {
    let last = closers.get(name);
    if (last === undefined) {
      lower ??= source.toLowerCase();
      // `</s` also starts `</span>`: the name must end there.
      last = lower.lastIndexOf(`</${name}`);
      while (last >= 0 && /[a-z0-9-]/u.test(lower[last + name.length + 2] ?? '')) {
        last = lower.lastIndexOf(`</${name}`, last - 1);
      }
      closers.set(name, last);
    }
    return last > offset;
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
    const listed = parts.length;
    let text = '';
    /** The line the text gathered so far starts on. */
    let from = line;
    let said = false;
    let tagged = false;
    /** Set by a tag that cannot be read: the rest of this block is left out. */
    let dropped = false;
    /** Inside a table cell of raw HTML, whose lines are not split. */
    let cell = false;
    const visible = hidden === undefined;
    const gather = (value: string, at: number) => {
      if (isBlank(text)) {
        const blank = value.slice(0, value.length - trimSpaceStart(value).length);
        from = at + blank.split('\n').length - 1;
      }
      text += value;
    };
    const show = (passage: string, at: number, as: Mark | undefined) => {
      const whole = passage
        .replace(DATA_URI, (uri) => {
          omit(uri.startsWith('data:image/') ? 'image' : 'html', at);
          return ' ';
        })
        .replace(/\s+/gu, ' ')
        .trim();
      let { label, text: shown } = labelled(whole, as);
      const offset = node.position?.start.offset ?? 0;
      if (shown === '') {
        if (label !== undefined && marked !== undefined) carried = { label, to: marked.to };
        return;
      }
      if (carried !== undefined) {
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
      if (!raw) return show(gathered, line, marked?.mark);
      const value = trimSpace(gathered);
      // A cell is one passage, so its lines are never split.
      const { segments, omitted } = between(cell ? value.replace(/\n/gu, ' ') : value, parse, from);
      for (const { kind, line: at, words } of omitted) omit(kind, from + at, from + at, words);
      for (const segment of segments) show(segment.text, from + segment.line, segment.mark);
    };
    const tag = (found: Extract<HtmlToken, { kind: 'tag' }>, at: number) => {
      const { name, attributes, closing } = found;
      const hiding = hides(attributes);
      const silent = hiding || SILENT.has(name) || MEDIA.has(name);
      const known = silent || BLOCK.has(name) || INLINE.has(name);
      // `List<template>` with nothing to close it is a type, not an element.
      const typed =
        known &&
        !closing &&
        attributes === '' &&
        name !== 'br' &&
        WORD.test(text.at(-1) ?? '') &&
        !closed.has(found) &&
        !closedLater(name, after);
      if (typed || !known) {
        gather(found.raw, at);
        return;
      }
      tagged = true;
      if (STRUCK.has(name) && !hiding) {
        if (closing) return;
        const until = closed.get(found);
        // One that its block does not close hides nothing: in a sentence it is
        // a name, such as `<s>`, and in an HTML block it is markup.
        if (until === undefined) {
          if (!raw) gather(found.raw, at);
          return;
        }
        omit('struck text', at);
        hidden = { name, depth: 1, part: parts.at(-1) as Part, until };
        return;
      }
      if (BLOCK.has(name)) say();
      if (CELLS.has(name)) cell = !closing && (name === 'td' || name === 'th');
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
      else if (piece.token.kind === 'text') gather(piece.token.value, piece.line);
      else if (piece.token.kind === 'broken') {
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
    if (marks === undefined || !isBlank(source.slice(to).replace(/\n/gu, ''))) return;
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
    for (const node of nodes) {
      contain(() => passage(0, pieces(node.children, source), at, false));
    }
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
    if (rows.length === 0) return;
    const text = rows.map(written).join('\n\n');
    let at = 0;
    for (const node of parse(text, lineOf(rows[0] as TableRow)).children) {
      const row = rows[at];
      at += 1;
      if (node.type !== 'paragraph' || row === undefined) continue;
      const line = lineOf(row);
      const list = pieces(node.children, text).map((piece) => ({ ...piece, line }));
      passage(0, list, row, false);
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
      visit(parse(source));
      if (hidden !== undefined) {
        const last = trimSpaceEnd(source).split('\n').length;
        hidden.part.endLine = last;
        unclosed ??= {
          kind: 'hidden element',
          line: hidden.part.line,
          swallowed: [],
          element: hidden.name,
          lines: Math.max(last - hidden.part.line, 0),
        };
      }
      return { blocks, parts, ...(unclosed === undefined ? {} : { unclosed }) };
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
    parts: [...preface.parts, ...read.parts].sort((a, b) => a.line - b.line),
    ...(unclosed === undefined ? {} : { unclosed }),
  };
}

/** The visible text of a passage of Markdown, on one line. */
export const visibleText = (source: string): string =>
  readReport(source)
    .blocks.flatMap((block) => (block.untitled ? [] : [block.text]))
    .join(' ');
