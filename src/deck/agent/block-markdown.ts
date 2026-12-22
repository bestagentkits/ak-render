/**
 * The blocks of a Markdown report: headings and passages of visible text, in
 * order, each with its line, and a list of what was left out. Follows
 * CommonMark for the constructs a report uses; where in doubt, text is shown.
 */

import { codeSpans } from './code-spans.js';
import { firstWords, type Meter, type Part, scanHidden, type Unclosed } from './hidden-markdown.js';
import { inlineText } from './inline-markdown.js';

export interface TextBlock {
  /** 1 to 6 for a heading, 0 for prose and list items. */
  level: number;
  text: string;
  line: number;
  /** The last line of a passage that runs over several. */
  endLine?: number;
}

export interface ReportBlocks {
  blocks: TextBlock[];
  parts: Part[];
  unclosed?: Unclosed;
}

const HEADING = /^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*))?$/u;
const UNDERLINE = /^[ \t]{0,3}(=+|-+)[ \t]*$/u;
const RULE = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/u;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+(\S.*)$/u;
const QUOTE = /^(?:[ \t]{0,3}>[ \t]?)+/u;
/** `[label]: destination "title"`, with nothing else on the line. */
const DEFINITION =
  /^[ \t]{0,3}\[(?!\^)(?:\\.|[^\]\\]){1,999}\]:[ \t]*(?:<[^<>]*>|[^\s<>]+)?[ \t]*(?:"[^"]*"?|'[^']*'?|\([^()]*\)?)?[ \t]*$/u;
/** The two spellings authors use for a comment to themselves. */
const NOTE_TO_SELF = /^[ \t]{0,3}\[(?:\/\/|comment)\]:[ \t]*(?:#|<>)/iu;
const OPEN_TITLE = /[ \t](["'(])[^"')]*$/u;
const TITLE = /^[ \t]*(?:"[^"]*"|'[^']*'|\([^()]*\))[ \t]*$/u;
/** The row under a table's header: dashes, with at least one column bar. */
const DELIMITER = /^(?=.*\|)[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/u;
const PIPED = /^[ \t]*\|.*\|[ \t]*$/u;
const INDENTED = /^(?: {4}|\t)/u;

/** Elements that break text apart; their tags go and their text stays. */
const BLOCK_TAGS = new Set(
  'address article aside audio blockquote body br caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu meta nav noscript object ol optgroup option p picture pre section source summary svg table tbody td tfoot th thead title tr track ul video button label input select textarea'.split(
    ' ',
  ),
);
const MARKUP = /<(\/?)([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])[^<>]*>|<[!?][^<>]*>/gu;

/** The pieces of a passage between its block tags, code spans left alone. */
function pieces(passage: string): { text: string; tagged: boolean }[] {
  const spanEnd = codeSpans(passage);
  const out: string[] = [];
  let from = 0;
  let skip = 0;
  let tagged = false;
  for (const found of passage.matchAll(/`+|<(?:\/?[A-Za-z]|[!?])/gu)) {
    const at = found.index;
    if (at < skip) continue;
    if (found[0].startsWith('`')) {
      skip = spanEnd(at) ?? at + found[0].length;
      continue;
    }
    MARKUP.lastIndex = at;
    const next = passage.indexOf('>', at);
    if (next < 0) break;
    const tag = MARKUP.exec(passage.slice(0, next + 1));
    if (tag === null || tag.index !== at) continue;
    const name = tag[2]?.toLowerCase();
    // `List<section>` is a type; a tag stands apart or names what it closes.
    const typed = tag[1] === '' && /[\p{L}\p{N}]/u.test(passage[at - 1] ?? '');
    if (name !== undefined && (!BLOCK_TAGS.has(name) || (typed && name !== 'br'))) continue;
    tagged = true;
    out.push(passage.slice(from, at));
    from = next + 1;
    skip = from;
  }
  out.push(passage.slice(from));
  return out.map((text) => ({ text, tagged }));
}

export function reportBlocks(report: string, meter: Meter = { steps: 0 }): ReportBlocks {
  const scanned = scanHidden(report, meter);
  const { lines, parts } = scanned;
  const blocks: TextBlock[] = [];
  let paragraph: string[] = [];
  let start = 0;
  let listed = false;

  const omit = (kind: Part['kind'], from: number, to: number, text: string) => {
    parts.push({
      kind,
      line: from + 1,
      ...(to > from ? { endLine: to + 1 } : {}),
      ...(text === '' ? {} : { words: firstWords(text) }),
    });
  };
  const say = (level: number, text: string, line: number): boolean => {
    const shown = inlineText(text, meter).replace(/\s+/gu, ' ').trim();
    const endLine = line + text.split('\n').length;
    if (shown !== '') {
      blocks.push({ level, text: shown, line: line + 1, ...(level === 0 ? { endLine } : {}) });
    }
    return shown !== '';
  };
  const flush = () => {
    if (paragraph.length === 0) return;
    const passage = paragraph.join('\n');
    let said = false;
    let tagged = false;
    for (const piece of pieces(passage)) {
      tagged ||= piece.tagged;
      said = say(0, piece.text, start) || said;
    }
    if (tagged && !said) omit('html', start, start + paragraph.length - 1, passage);
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const quoted = lines[i] as string;
    const raw = quoted.replace(QUOTE, '');
    meter.steps += 1;
    if (raw.trim() === '') {
      flush();
      continue;
    }
    const heading = HEADING.exec(raw);
    const under = UNDERLINE.exec(raw);
    if (heading !== null) {
      flush();
      listed = false;
      // The closing run of `#`, when a space sets it apart.
      let text = (heading[2] ?? '').trimEnd();
      let end = text.length;
      while (text[end - 1] === '#') end -= 1;
      if (end === 0 || /\s/u.test(text[end - 1] as string)) text = text.slice(0, end);
      say((heading[1] as string).length, text, i);
    } else if (under !== null && paragraph.length > 0) {
      const text = paragraph.join('\n');
      paragraph = [];
      listed = false;
      say((under[1] as string).startsWith('=') ? 1 : 2, text, start);
    } else if (RULE.test(raw)) flush();
    else if (NOTE_TO_SELF.test(raw) || (paragraph.length === 0 && DEFINITION.test(raw))) {
      flush();
      const from = i;
      // A destination may follow on the next line, and a title may run on.
      if (/\]:[ \t]*$/u.test(raw) && (lines[i + 1] ?? '').trim() !== '') i += 1;
      const open = OPEN_TITLE.exec(lines[i] as string)?.[1];
      if (open !== undefined) {
        const close = open === '(' ? ')' : open;
        while ((lines[i + 1] ?? '').trim() !== '') {
          i += 1;
          if ((lines[i] as string).includes(close)) break;
        }
      } else if (TITLE.test(lines[i + 1] ?? '')) i += 1;
      const hidden = NOTE_TO_SELF.test(raw);
      omit(hidden ? 'comment' : 'link definition', from, i, '');
    } else if (
      raw.includes('|') &&
      (PIPED.test(raw) || DELIMITER.test((lines[i + 1] ?? '').replace(QUOTE, '')))
    ) {
      flush();
      const from = i;
      const bordered = raw.trimStart().startsWith('|');
      const row = (next: string) =>
        bordered ? next.trimStart().startsWith('|') : next.includes('|') && !HEADING.test(next);
      while (i + 1 < lines.length && row((lines[i + 1] as string).replace(QUOTE, ''))) i += 1;
      omit('table', from, i, raw);
    } else if (paragraph.length === 0 && !listed && INDENTED.test(quoted)) {
      const from = i;
      let last = i;
      for (let n = i + 1; n < lines.length; n += 1) {
        if (INDENTED.test(lines[n] as string)) last = n;
        else if ((lines[n] as string).trim() !== '') break;
      }
      i = last;
      omit('code', from, last, raw);
    } else {
      const item = LIST_ITEM.exec(raw);
      if (item !== null) {
        flush();
        listed = true;
        start = i;
        paragraph = [item[1] as string];
        continue;
      }
      if (paragraph.length === 0) {
        start = i;
        if (!/^[ \t]/u.test(raw)) listed = false;
      }
      paragraph.push(raw);
    }
  }
  flush();
  return {
    blocks,
    parts: parts.sort((a, b) => a.line - b.line),
    ...(scanned.unclosed === undefined ? {} : { unclosed: scanned.unclosed }),
  };
}
