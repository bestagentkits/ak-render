/**
 * What a report may hold before it is parsed in full. The CommonMark parser
 * costs more than linear time in two places.
 *
 * Its block reading does, in the quotes and lists it carries, the lines that
 * continue them unmarked and the lines that underline a heading. It is stopped
 * at those limits.
 *
 * Its reading of each passage does, in what opens and closes within it. The
 * passages are found by the block reading alone, and each is counted before any
 * is read.
 */

import { type Passage, passages, type Watch } from './report-passages.js';
import { isBlank } from './report-space.js';

export const REPORT_LIMITS = {
  chars: 100_000,
  /**
   * Quote and list markers in all, counted on every line that writes them, so
   * one bound covers many short quotes, deep nesting and long lists alike.
   */
  containers: 3000,
  /** Quote and list markers on one line. */
  lineDepth: 16,
  /** Unmarked lines after a quote or list item, before a blank line. */
  lazyLines: 200,
  /**
   * Lines of `=` or `-` alone, which make a heading of the line above: what the
   * parser spends grows with the square of them.
   */
  underlines: 1000,
  /** Lines of one passage: the parser spends the square of them. */
  passageLines: 2000,
  /** Runs of `*`, `_` or `~` in one passage. */
  markers: 500,
  /**
   * `[`, `]` and `<` in one passage: each one left open makes the parser read on
   * to find its end.
   */
  brackets: 4000,
  angles: 1000,
  /**
   * Lengths of backtick runs in one passage: a run with none of its length
   * after it makes the parser read on to the end.
   */
  backticks: 64,
  /**
   * Runs of backticks or `_`, `\` and `&` in one passage: what the other limits
   * leave free. Each may split the text around it, and what the parser spends
   * joining that text again grows with the splits times the passage's length.
   */
  splits: 5000,
} as const;

/**
 * A line that starts with more markers than any reading needs. The parser is not
 * stopped within a line, so this is counted before it, wherever the line is.
 */
const CROWDED = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))){65}/u;
/** A rule, however long, nests nothing. */
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/u;
const UNDERLINE = /^[ \t>]*(?:=+|-+)[ \t]*$/u;

/** A run of `_` inside a word opens and closes nothing. */
const RUNS = /\*+|~+|_+/gu;
const WORD = /[\p{L}\p{N}]/u;

function runs(text: string): number {
  let count = 0;
  for (const { 0: run, index } of text.matchAll(RUNS)) {
    const inside =
      run[0] === '_' &&
      WORD.test(text.slice(Math.max(index - 2, 0), index).slice(-1)) &&
      WORD.test(text.slice(index + run.length, index + run.length + 2).slice(0, 1));
    if (!inside) count += 1;
  }
  return count;
}

/** A string the parser is not given, and why. */
export class ReportTooCostly extends Error {}

const tooLong = `needs Markdown of at most ${REPORT_LIMITS.chars} characters; outline one part at a time`;

function refuse(message: string): never {
  throw new ReportTooCostly(message);
}

/**
 * The counts of the block reading. Markers and unmarked lines are counted as
 * the parser comes to them, and stop it; underlines only show once it is done,
 * so they are counted first, on the lines as written.
 */
function blockBudget(): (source: string, firstLine: number) => Watch & { check(): void } {
  let containers = 0;
  let underlines = 0;
  return (source, firstLine) => {
    const written = source.split(/\r\n|\r|\n/u);
    const at = (line: number) => `at line ${firstLine - 1 + line}`;
    let lazy = 0;
    /** The line the last marker was on, and how many it has. */
    let marked = 0;
    let depth = 0;
    return {
      check() {
        for (const [index, line] of written.entries()) {
          if (CROWDED.test(line) && !RULE.test(line)) {
            refuse(`nests quotes or lists too deeply ${at(index + 1)}`);
          }
          if (UNDERLINE.test(line)) underlines += 1;
          if (underlines > REPORT_LIMITS.underlines) {
            refuse(
              `has more than ${REPORT_LIMITS.underlines} heading underlines ${at(index + 1)}; outline one part at a time`,
            );
          }
        }
      },
      marker(line) {
        depth = line === marked ? depth + 1 : 1;
        marked = line;
        if (depth > REPORT_LIMITS.lineDepth) refuse(`nests quotes or lists too deeply ${at(line)}`);
        containers += 1;
        if (containers > REPORT_LIMITS.containers) {
          refuse(
            `has more than ${REPORT_LIMITS.containers} quote and list markers ${at(line)}; outline one part at a time`,
          );
        }
      },
      lazy(line) {
        lazy += 1;
        if (lazy > REPORT_LIMITS.lazyLines) {
          refuse(
            `continues a quote or list item over more than ${REPORT_LIMITS.lazyLines} unmarked lines ${at(line)}; add a blank line`,
          );
        }
      },
      read(line) {
        if (isBlank(written[line - 1] ?? '')) lazy = 0;
      },
    };
  };
}

const ESCAPED = /\\[\s\S]/gu;
/** One column of a delimiter row. */
const COLUMN = /^[ \t]*:?-+:?[ \t]*$/u;

/** The cells of a row, as the parser splits it. */
function cells(row: string): string[] {
  // What is escaped is text of its cell, so it is kept as a letter.
  const columns = row.replace(ESCAPED, 'x').trim().split('|');
  if (columns.length > 1 && columns[0] === '') columns.shift();
  if (columns.length > 1 && isBlank(columns.at(-1) as string)) columns.pop();
  return columns;
}

/**
 * What mends a passage that is over a limit at its line `index`. A table the
 * parser did not take for one is not mended by a blank line inside it.
 */
function remedy(passage: Passage, index: number, number: number, alone: boolean): string {
  if (passage.in === 'tableContent') return 'shorten that cell';
  for (let i = 1; i <= index; i += 1) {
    const row = passage.lines[i] as string;
    const above = passage.lines[i - 1] as string;
    const columns = cells(row);
    if (!row.includes('|') || !above.includes('|') || !columns.every((c) => COLUMN.test(c))) {
      continue;
    }
    const header = number - index + i - 1;
    const wanted = cells(above).length;
    if (columns.length !== wanted) {
      return `the delimiter row at line ${header + 1} has ${columns.length} columns and its table header at line ${header} has ${wanted}; give them as many`;
    }
    return `put a blank line before the table header at line ${header}, at the left margin, and start and end each row with \`|\``;
  }
  return alone
    ? 'split that line into paragraphs with blank lines between them'
    : 'add a blank line before it';
}

/** What is counted in a line of a passage, and what each count is called. */
const COUNTS = [
  ['markers', runs, 'has too many emphasis markers'],
  ['brackets', (text: string) => text.split(/[[\]]/u).length - 1, 'has too many brackets'],
  [
    'splits',
    (text: string) => text.match(/`+|_+|\\|&/gu)?.length ?? 0,
    'has too many backticks, `_`, backslashes and `&`',
  ],
  ['angles', (text: string) => text.split('<').length - 1, 'has too many `<`'],
] as const;

/** Refuse the passage at the first of its lines that takes it over a limit. */
function counted(passage: Passage, firstLine: number): void {
  const totals = COUNTS.map(() => 0);
  const lengths = new Set<number>();
  for (const [index, text] of passage.lines.entries()) {
    const number = firstLine + passage.line - 1 + index;
    const over = (what: string, alone: boolean) =>
      refuse(
        `${what}${passage.in === 'tableContent' ? '' : ' in one passage'} at line ${number}; ${remedy(passage, index, number, alone)}`,
      );
    if (index >= REPORT_LIMITS.passageLines) {
      over(`has more than ${REPORT_LIMITS.passageLines} lines`, false);
    }
    const own = new Set(Array.from(text.matchAll(/`+/gu), ([run]) => run.length));
    for (const length of own) lengths.add(length);
    if (lengths.size > REPORT_LIMITS.backticks) {
      over('has backtick runs of too many lengths', own.size > REPORT_LIMITS.backticks);
    }
    for (const [i, [limit, count, what]] of COUNTS.entries()) {
      const here = count(text);
      totals[i] = (totals[i] as number) + here;
      if ((totals[i] as number) > REPORT_LIMITS[limit]) over(what, here > REPORT_LIMITS[limit]);
    }
  }
}

/**
 * The limits of one report. Every string goes through the returned check before
 * the parser reads it: the report, and any text of it that is read again. The
 * quote and list markers of all of them are totalled together.
 */
export function readingBudget(): (source: string, firstLine?: number) => void {
  const blocks = blockBudget();
  return (source, firstLine = 1) => {
    if (source.length > REPORT_LIMITS.chars) refuse(tooLong);
    const watch = blocks(source, firstLine);
    watch.check();
    for (const passage of passages(source, watch)) counted(passage, firstLine);
  };
}
