/**
 * The first pass over a Markdown report: take out what its reader never sees as
 * text (front matter, comments, scripts, styles, hidden HTML) and fenced code,
 * which a talk does not carry. Every line keeps its number. One forward scan,
 * following CommonMark where it defines the construct.
 */

import { codeSpans } from './code-spans.js';

export type PartKind =
  | 'front matter'
  | 'comment'
  | 'script'
  | 'style'
  | 'hidden content'
  | 'code'
  | 'table'
  | 'link definition'
  | 'html'
  | 'title'
  | 'text cut from the notes';

/** Something of the report the deck does not carry. Lines count from 1. */
export interface Part {
  kind: PartKind;
  line: number;
  endLine?: number;
  /** Its first words; never given for what the report hides. */
  words?: string;
}

export interface Unclosed {
  kind: 'comment' | 'code fence' | 'hidden element';
  line: number;
  /** Headings inside what was never closed, and so never reached the deck. */
  swallowed: string[];
}

export interface Scanned {
  /** The report's lines, with everything taken out left blank. */
  lines: string[];
  parts: Part[];
  unclosed?: Unclosed;
}

/** Work done, for tests that hold the cost linear. */
export interface Meter {
  steps: number;
}

const SILENT = new Set(['script', 'style', 'template']);
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));
/** Longer than any tag a person writes; a bound keeps the scan linear. */
const TAG_REACH = 4000;
const TAG =
  /<([A-Za-z][A-Za-z0-9-]*)((?:\s+[^\s"'=<>`/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;
const ATTRIBUTE = /([^\s"'=<>`/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gu;
const HIDING = /display\s*:\s*none|visibility\s*:\s*hidden/iu;
const FENCE = /((?:[ \t]{0,3}>)*)[ \t]*(`{3,}|~{3,})([^\n]*)/y;
const PLAIN = /[^`<\\\n]+/y;
const HEADING = /^(?:[ \t]{0,3}>)*[ \t]{0,3}#{1,6}[ \t]+(.*)$/u;

export function firstWords(text: string): string {
  const words = text.slice(0, 400).split(/\s+/u).filter(Boolean).slice(0, 8).join(' ');
  return [...words].slice(0, 60).join('');
}

const hides = (attributes: string): boolean =>
  [...attributes.matchAll(ATTRIBUTE)].some(([, name, value]) => {
    const key = (name as string).toLowerCase();
    return key === 'hidden' || (key === 'style' && HIDING.test(value ?? ''));
  });

/** The end of leading front matter in `---` or `+++`, whether or not it parses. */
function frontMatter(lines: readonly string[]): { from: number; to: number } | undefined {
  let at = 0;
  let commented = false;
  for (; at < lines.length; at += 1) {
    const line = (lines[at] as string).trim();
    if (commented) commented = !line.includes('-->');
    else if (line.startsWith('<!--')) {
      const end = line.indexOf('-->', 4);
      if (end >= 0 && end !== line.length - 3) return undefined;
      commented = end < 0;
    } else if (line !== '') break;
  }
  const open = lines[at]?.replace(/^\uFEFF/u, '').trimEnd();
  if (open !== '---' && open !== '+++') return undefined;
  const closes = open === '---' ? /^(?:---|\.\.\.)[ \t]*$/u : /^\+\+\+[ \t]*$/u;
  let fields = false;
  for (let i = at + 1; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (closes.test(line)) {
      // A rule, a blank line and prose is a rule; anything else is metadata.
      const rule = open === '---' && (lines[at + 1] ?? '').trim() === '' && !fields;
      return rule ? undefined : { from: at, to: i };
    }
    fields ||= /^[\w.-]+[ \t]*[:=]([ \t]|$)/u.test(line);
  }
  // Never closed: fields right under the marker are still taken for metadata.
  if (!/^[\w.-]+[ \t]*[:=]([ \t]|$)/u.test(lines[at + 1] ?? '')) return undefined;
  let to = at + 1;
  while ((lines[to + 1] ?? '').trim() !== '') to += 1;
  return { from: at, to };
}

export function scanHidden(report: string, meter: Meter = { steps: 0 }): Scanned {
  const raw = report.replace(/\r\n?/gu, '\n').split('\n');
  const parts: Part[] = [];
  const matter = frontMatter(raw);
  if (matter !== undefined) {
    parts.push({ kind: 'front matter', line: matter.from + 1, endLine: matter.to + 1 });
    raw.fill('', 0, matter.to + 1);
  }
  const source = raw.join('\n');
  let lower: string | undefined;
  const spanEnd = codeSpans(source);
  const out: string[] = [];
  let unclosed: Unclosed | undefined;
  let at = 0;
  let line = 1;

  /** Move to `end`, keeping the text passed over or only its line breaks. */
  const pass = (end: number, keep: boolean) => {
    const passed = source.slice(at, end);
    const breaks = passed.replace(/[^\n]+/gu, '');
    out.push(keep ? passed : breaks);
    line += breaks.length;
    meter.steps += end - at;
    at = end;
  };
  /** Leave out what starts here and ends at `end`, or hides all that follows. */
  const hide = (kind: PartKind, end: number | undefined, open: Unclosed['kind']) => {
    const part: Part = { kind, line };
    if (end === undefined) {
      const swallowed = source
        .slice(at)
        .split('\n')
        .flatMap((text) => HEADING.exec(text)?.[1] ?? []);
      unclosed = { kind: open, line, swallowed: swallowed.slice(0, 10).map(firstWords) };
    }
    pass(end ?? source.length, false);
    if (line > part.line) part.endLine = line;
    parts.push(part);
  };

  const fence = (): boolean => {
    FENCE.lastIndex = at;
    const found = FENCE.exec(source);
    if (found === null) return false;
    const [opening, quote, marks, info] = found as unknown as [string, string, string, string];
    if (marks[0] === '`' && info.includes('`')) return false;
    const close = new RegExp(`^(?:[ \\t]{0,3}>)*[ \\t]*${marks[0]}{${marks.length},}[ \\t]*$`, 'u');
    const part: Part = { kind: 'code', line };
    const inside: string[] = [];
    let end = at + opening.length;
    let closed = false;
    while (end < source.length && !closed) {
      let next = source.indexOf('\n', end + 1);
      if (next < 0) next = source.length;
      const text = source.slice(end + 1, next);
      // A fence opened in a quote ends with the quote.
      if (quote !== '' && !/^[ \t]{0,3}>/u.test(text)) {
        closed = true;
        break;
      }
      closed = close.test(text);
      if (!closed) inside.push(text);
      end = next;
    }
    if (!closed && quote === '') {
      const swallowed = inside.flatMap((text) => HEADING.exec(text)?.[1] ?? []);
      unclosed = { kind: 'code fence', line, swallowed: swallowed.slice(0, 10).map(firstWords) };
    }
    part.words = firstWords(inside.slice(0, 5).join(' '));
    pass(end, false);
    part.endLine = line;
    parts.push(part);
    return true;
  };

  /** The end of the element `name` whose opening tag ends at `from`. */
  const elementEnd = (name: string, from: number): number | undefined => {
    lower ??= source.toLowerCase();
    const tags = new RegExp(`<(/?)${name}(?=[\\s/>])`, 'gu');
    tags.lastIndex = from;
    // Script and style hold text, so a tag inside them opens nothing.
    const nests = !SILENT.has(name);
    let depth = 1;
    for (let found = tags.exec(lower); found !== null; found = tags.exec(lower)) {
      meter.steps += 1;
      if (found[1] === '/') depth -= 1;
      else if (nests) depth += 1;
      if (depth === 0) {
        const end = source.indexOf('>', found.index);
        return end < 0 ? source.length : end + 1;
      }
    }
    return undefined;
  };

  const tag = (): void => {
    if (source.startsWith('<!--', at)) {
      const end = source.indexOf('-->', at + 2);
      hide('comment', end < 0 ? undefined : end + 3, 'comment');
      return;
    }
    TAG.lastIndex = 0;
    const found = TAG.exec(source.slice(at, at + TAG_REACH));
    meter.steps += found?.[0].length ?? 1;
    if (found === null) {
      pass(at + 1, true);
      return;
    }
    const [whole, written, attributes, slash] = found as unknown as [
      string,
      string,
      string,
      string,
    ];
    const name = written.toLowerCase();
    if (!SILENT.has(name) && !hides(attributes)) {
      pass(at + whole.length, true);
      return;
    }
    const kind = name === 'script' || name === 'style' ? name : 'hidden content';
    if (VOID.has(name) || slash === '/') {
      hide(kind, at + whole.length, 'hidden element');
      return;
    }
    const end = elementEnd(name, at + whole.length);
    // `List<template>` with nothing to close it is a type, not an element.
    if (end === undefined && attributes === '' && /[\p{L}\p{N}]/u.test(source[at - 1] ?? '')) {
      pass(at + whole.length, true);
      return;
    }
    hide(kind, end, 'hidden element');
  };

  while (at < source.length) {
    meter.steps += 1;
    if ((at === 0 || source[at - 1] === '\n') && fence()) continue;
    PLAIN.lastIndex = at;
    if (PLAIN.test(source)) pass(PLAIN.lastIndex, true);
    else if (source[at] === '\\') {
      pass(at + (source[at + 1] === '\n' || at + 1 >= source.length ? 1 : 2), true);
    } else if (source[at] === '`') {
      let end = at + 1;
      while (source[end] === '`') end += 1;
      pass(spanEnd(at) ?? end, true);
    } else if (source[at] === '<') tag();
    else pass(at + 1, true);
  }
  return {
    lines: out.join('').split('\n'),
    parts,
    ...(unclosed === undefined ? {} : { unclosed }),
  };
}
