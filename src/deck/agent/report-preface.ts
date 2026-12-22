/**
 * What is taken out before a report is parsed as CommonMark: the byte order
 * mark, front matter, which CommonMark does not define, and the notes to self
 * written as `[//]: #`, which it shows when they touch a paragraph. Every line
 * keeps its number.
 */

import type { Part, Unclosed } from './report-parts.js';
import { isBlank, trimSpace, trimSpaceEnd } from './report-space.js';

export interface Preface {
  source: string;
  parts: Part[];
  unclosed?: Unclosed;
}

/** `key: value` or `key = value`; a key may be Vietnamese or hold spaces. */
const FIELD = /^[\p{L}_][\p{L}\p{M}\p{N}_ .-]{0,60}[:=]([ \t]|$)/u;
const NOTE_TO_SELF = /^[ \t]{0,3}\[(?:\/\/|comment)\]:[ \t]*(?:#|<>)/iu;

/** The first line that is neither blank nor part of a leading comment. */
function opening(lines: readonly string[]): number | undefined {
  let commented = false;
  for (let at = 0; at < lines.length; at += 1) {
    const line = trimSpace(lines[at] as string);
    if (commented) commented = !line.includes('-->');
    else if (line.startsWith('<!--')) {
      const end = line.indexOf('-->', 4);
      if (end >= 0 && end !== line.length - 3) return undefined;
      commented = end < 0;
    } else if (line !== '') return at;
  }
  return undefined;
}

interface Matter {
  from: number;
  to: number;
  closed: boolean;
}

function frontMatter(lines: readonly string[]): Matter | undefined {
  const from = opening(lines);
  if (from === undefined) return undefined;
  const open = trimSpaceEnd(lines[from] as string);
  if (open !== '---' && open !== '+++') return undefined;
  const closes = open === '---' ? /^(?:---|\.\.\.)[ \t]*$/u : /^\+\+\+[ \t]*$/u;
  let first = from + 1;
  while (first < lines.length && isBlank(lines[first] as string)) first += 1;
  const field = FIELD.test(lines[first] ?? '');
  // A blank line under `---` may make it a rule: then only fields are metadata.
  const spaced = open === '---' && first > from + 1;
  let plain = true;
  for (let to = from + 1; to < lines.length; to += 1) {
    const line = lines[to] as string;
    if (closes.test(line)) {
      return !spaced || (field && plain) ? { from, to, closed: true } : undefined;
    }
    plain &&= isBlank(line) || FIELD.test(line) || /^(?:[ \t]|- )/u.test(line);
  }
  if (!field) return undefined;
  let to = first;
  while (!isBlank(lines[to + 1] ?? '')) to += 1;
  return { from, to, closed: false };
}

/** The closer a note to self still waits for at the end of its first line. */
const awaited = (line: string): string | undefined => {
  const rest = line.replace(NOTE_TO_SELF, '');
  const at = rest.search(/["'(]/u);
  if (at < 0) return undefined;
  const closer = rest[at] === '(' ? ')' : (rest[at] as string);
  return rest.indexOf(closer, at + 1) < 0 ? closer : undefined;
};

export function readPreface(report: string): Preface {
  const lines = report
    .replace(/^\uFEFF+/u, '')
    .replace(/\r\n?/gu, '\n')
    .split('\n');
  const parts: Part[] = [];
  let unclosed: Unclosed | undefined;
  const matter = frontMatter(lines);
  if (matter !== undefined) {
    const { from, to } = matter;
    parts.push({ kind: 'front matter', line: from + 1, endLine: to + 1 });
    if (!matter.closed) unclosed = { kind: 'front matter', line: from + 1, swallowed: [] };
    lines.fill('', 0, to + 1);
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (!NOTE_TO_SELF.test(line)) continue;
    const from = i;
    const closer = awaited(line);
    lines[i] = '';
    while (closer !== undefined && !isBlank(lines[i + 1] ?? '')) {
      i += 1;
      const done = (lines[i] as string).includes(closer);
      lines[i] = '';
      if (done) break;
    }
    parts.push({ kind: 'comment', line: from + 1, ...(i > from ? { endLine: i + 1 } : {}) });
  }
  return { source: lines.join('\n'), parts, ...(unclosed === undefined ? {} : { unclosed }) };
}
