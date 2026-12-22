/**
 * What a report may hold before it is parsed. The CommonMark parser costs more
 * than linear time in the quotes and lists it has to carry, in lines that
 * continue them unmarked and in the emphasis runs of one passage. Those are
 * totalled here, over the lines the parser will read as prose: code is cheap
 * and never carried, so it counts toward none of them.
 */

import { delimits, type Line, readLines } from './report-lines.js';

export const REPORT_LIMITS = {
  chars: 100_000,
  /**
   * Quote and list markers in all, counted on every line that writes them, so
   * one bound covers many short quotes, deep nesting and long lists alike.
   */
  containers: 3000,
  /** Quote and list markers on one line. */
  lineDepth: 16,
  /** Unmarked lines continuing a quote or list item, before a blank line. */
  lazyLines: 200,
  /**
   * Lines of one passage outside HTML blocks: what the parser spends on a
   * passage grows with the square of them.
   */
  passageLines: 2000,
  /** Runs of `*`, `_` or `~` in one passage or table cell. */
  markers: 500,
  /**
   * Lines of `=` or `-` alone, which make a heading of the line above: what the
   * parser spends grows with the square of them.
   */
  underlines: 1000,
  /**
   * `[` and `]` in one passage or table cell, and `<` outside HTML blocks:
   * each one left open makes the parser read on to find its end.
   */
  brackets: 4000,
  angles: 1000,
  /**
   * Lengths of backtick runs in one passage: a run with none of its length
   * after it makes the parser read on to the end.
   */
  backticks: 64,
  /**
   * Runs of backticks or `_`, `\` and `&` in one passage or table cell: what the
   * other limits leave free. Each may split the
   * text around it, and what the parser spends joining that text again grows
   * with the splits times the length of the passage.
   */
  splits: 5000,
} as const;

/** A run of `_` inside a word opens and closes nothing. */
const RUNS = /\*+|~+|_+/gu;
const WORD = /[\p{L}\p{N}]/u;
const CELL = /(?<!\\)\|/u;
const SPLITS = /`+|_+|\\|&/gu;
const UNDERLINE = /^ {0,3}(?:=+|-+) *$/u;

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
const bracketsIn = (text: string): number => text.split(/[[\]]/u).length - 1;
const anglesIn = (text: string): number => text.split('<').length - 1;
const splitsIn = (text: string): number => text.match(SPLITS)?.length ?? 0;
const tooSplit = 'has too many backticks, `_`, backslashes and `&`';

/** A string the parser is not given, and why. */
export class ReportTooCostly extends Error {}

const tooLong = `needs Markdown of at most ${REPORT_LIMITS.chars} characters; outline one part at a time`;

function refuse(message: string): never {
  throw new ReportTooCostly(message);
}

const newLengths = (text: string): number =>
  new Set(Array.from(text.matchAll(/`+/gu), ([run]) => run.length)).size;

/** Whether one line is over a passage limit all by itself. */
const overAlone = (line: Line): boolean =>
  runs(line.text) > REPORT_LIMITS.markers ||
  bracketsIn(line.text) > REPORT_LIMITS.brackets ||
  (!line.raw &&
    (anglesIn(line.text) > REPORT_LIMITS.angles || splitsIn(line.text) > REPORT_LIMITS.splits)) ||
  newLengths(line.text) > REPORT_LIMITS.backticks;

/**
 * What mends a passage at the line it is refused at. A table counted as one
 * passage is not mended by a blank line inside it, which would end it.
 */
function remedy(line: Line, header: number | undefined): string {
  if (header !== undefined && line.text.includes('|')) {
    return `put a blank line before the table header at line ${header}, at the left margin, and start and end each row with \`|\``;
  }
  return overAlone(line)
    ? 'split that line into paragraphs with blank lines between them'
    : 'add a blank line before it';
}

/** Add the lengths of the backtick runs of `text` to those of its passage. */
function ticked(text: string, lengths: Set<number>, at: string, mend: () => string): void {
  for (const [run] of text.matchAll(/`+/gu)) lengths.add(run.length);
  if (lengths.size > REPORT_LIMITS.backticks) {
    refuse(`has backtick runs of too many lengths in one passage ${at}; ${mend()}`);
  }
}

/**
 * The limits of one report. Every string goes through the returned check before
 * the parser reads it: the report, and any text of it that is read again. The
 * quote and list markers of all of them are totalled together.
 */
export function readingBudget(): (source: string, firstLine?: number) => void {
  let containers = 0;
  let underlines = 0;
  return (source, firstLine = 1) => {
    if (source.length > REPORT_LIMITS.chars) refuse(tooLong);
    let lazy = 0;
    let contained = false;
    let markers = 0;
    let brackets = 0;
    let angles = 0;
    let lines = 0;
    let splits = 0;
    /** The line a table of this passage may be headed by. */
    let header: number | undefined;
    const lengths = new Set<number>();
    let number = firstLine - 1;
    for (const line of readLines(source) as Iterable<Line>) {
      number += 1;
      const at = `at line ${number}`;
      const restart = () => {
        markers = 0;
        brackets = 0;
        angles = 0;
        lines = 0;
        splits = 0;
        header = undefined;
        lengths.clear();
      };
      // A line of markers alone writes them too.
      containers += line.markers;
      if (line.markers > REPORT_LIMITS.lineDepth) refuse(`nests quotes or lists too deeply ${at}`);
      if (containers > REPORT_LIMITS.containers) {
        refuse(
          `has more than ${REPORT_LIMITS.containers} quote and list markers ${at}; outline one part at a time`,
        );
      }
      if (line.kind !== 'code' && UNDERLINE.test(line.text)) underlines += 1;
      if (underlines > REPORT_LIMITS.underlines) {
        refuse(
          `has more than ${REPORT_LIMITS.underlines} heading underlines ${at}; outline one part at a time`,
        );
      }
      if (line.kind === 'blank' || line.kind === 'code' || line.kind === 'break') {
        lazy = 0;
        contained = false;
        restart();
        continue;
      }
      // A line indented to its list item's text is part of it, not a lazy line.
      if (line.markers > 0) contained = true;
      else if (contained && !line.inside) lazy += 1;
      if (lazy > REPORT_LIMITS.lazyLines) {
        refuse(
          `continues a quote or list item over more than ${REPORT_LIMITS.lazyLines} unmarked lines ${at}; add a blank line`,
        );
      }
      if (line.kind === 'row') {
        restart();
        const mend = () => 'shorten that cell';
        for (const cell of line.text.split(CELL)) {
          ticked(cell, new Set(), at, mend);
          if (runs(cell) > REPORT_LIMITS.markers) {
            refuse(`has too many emphasis markers ${at}; ${mend()}`);
          }
          if (bracketsIn(cell) > REPORT_LIMITS.brackets) {
            refuse(`has too many brackets ${at}; ${mend()}`);
          }
          if (anglesIn(cell) > REPORT_LIMITS.angles) refuse(`has too many \`<\` ${at}; ${mend()}`);
          if (splitsIn(cell) > REPORT_LIMITS.splits) refuse(`${tooSplit} ${at}; ${mend()}`);
        }
        continue;
      }
      // A list item, quote or heading starts its own text.
      if (line.starts) restart();
      markers += runs(line.text);
      brackets += bracketsIn(line.text);
      // The lines of an HTML block are copied, not read, so they cost little.
      if (!line.raw) {
        angles += anglesIn(line.text);
        lines += 1;
        splits += splitsIn(line.text);
      }
      if (header === undefined && lines > 1 && line.text.includes('|') && delimits(line.text)) {
        header = number - 1;
      }
      const mend = () => remedy(line, header);
      ticked(line.text, lengths, at, mend);
      const over = (what: string) => refuse(`${what} in one passage ${at}; ${mend()}`);
      if (lines > REPORT_LIMITS.passageLines) {
        over(`has more than ${REPORT_LIMITS.passageLines} lines`);
      }
      if (markers > REPORT_LIMITS.markers) over('has too many emphasis markers');
      if (brackets > REPORT_LIMITS.brackets) over('has too many brackets');
      if (splits > REPORT_LIMITS.splits) over(tooSplit);
      if (angles > REPORT_LIMITS.angles) over('has too many `<`');
    }
  };
}
